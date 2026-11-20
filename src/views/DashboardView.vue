<script setup>
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import { mascotCleaning } from '../utils/mascot-activity.mjs'
import { scanPercent } from '../utils/scan-percent.mjs'
import { locatePath } from '../utils/file-actions.mjs'
import { groupCleanupExclusions } from '../utils/cleanup-exclusion-groups.mjs'
import { skippedCleanupMessage } from '../utils/cleanup-skipped.mjs'
import LocalExplainButton from '../components/LocalExplainButton.vue'
import FeatureGraphic from '../components/FeatureGraphic.vue'

const props = defineProps({
  drives: { type: Array, required: true },
  drive: { type: String, default: 'C:' },
  groups: { type: Array, default: () => [] },
  scanReady: { type: Boolean, default: false },
  recordsManaged: Boolean,
  recordSyncing: Boolean,
  stale: { type: Boolean, default: false },
  partial: { type: Boolean, default: false },
  ruleError: { type: String, default: null },
  scanToken: { type: String, default: null },
  indexedCleanup: { type: Object, default: null },
  scanAt: { type: Number, default: 0 },
})

const emit = defineEmits([
  'update:drive',
  'scan-done',
  'quick-cleanup-done',
  'scan-invalid',
  'busy-change'
])

const isElectronRuntime = /Electron/i.test(navigator.userAgent)
const scanning = ref(false)
const progress = ref(0)
const phase = ref('')
const errorMessage = ref('')
const activeScanId = ref(null)
const cancelling = ref(false)
const cleaning = ref(false)
const cleanupProgress = ref({ completed: 0, total: 0, name: '' })
const cleanupOutcome = ref(null)
const audit = ref(null)
const auditBusy = ref(false)
let previewTimer = null
let stopScanProgress = null
let stopIndexProgress = null
let stopCleanupProgress = null
let stopFileChanges = null, scanRevision = 0, scanReadyTimer = null
let stopAuditChanged, auditUnmounted = false

const phases = [
  '正在检查系统缓存',
  '正在识别应用占用',
  '正在统计文件夹',
  '正在核对安全规则',
  '正在整理清理结果'
]

const RULE_CACHE_REASON = '规则明确的缓存，删了只是下次打开慢一点。'
const KEEP_REASON = '系统或程序运行必需，建议保留。'
const LIMITS = { primary: 8, optional: 6, keep: 4 }
// Per-file cost of the two delete modes, used only for the estimate shown in
// the confirm sheet. They are deliberately rough: the goal is a magnitude, not
// a stopwatch.
const DELETE_MS = { recycle: 30, direct: 1.5 }

const currentScanReady = computed(() => props.scanReady && !props.stale)
const selectedDrive = computed(() => props.drives.find((entry) => entry.letter === props.drive))
const busy = computed(() => scanning.value || cleaning.value || auditBusy.value || itemDeleting.value)
const scanPercentNow = computed(() => Math.round(progress.value))

// Rows are always built from the freshest source available. A verified scan
// wins over the audit preview because it carries per-item ids; the audit is
// what the page shows on a cold start, before anything was scanned.
const indexedGroups = computed(() => (props.indexedCleanup?.summary?.groups || [])
  .filter(group => Number(group.bytes) > 0 || Number(group.count) > 0))

const source = computed(() => {
  if (audit.value && (!currentScanReady.value || Date.parse(audit.value.scannedAt) >= Number(props.scanAt || 0))) return 'audit'
  if (currentScanReady.value && props.indexedCleanup?.token && indexedGroups.value.length) return 'indexed'
  if (currentScanReady.value && (props.groups || []).length) return 'scan'
  if (audit.value) return 'audit'
  return null
})

function bytesOf(item) {
  return Number(item.bytes) || Number(item.sizeGb || 0) * 1024 ** 3 || 0
}

const scanRows = computed(() => {
  const primary = []
  const optional = []
  const keep = []
  for (const group of props.groups || []) {
    const items = group.items || []
    const fallback = group.summary || (group.key === 'safe' ? RULE_CACHE_REASON : '')
    for (const item of items) {
      const row = {
        key: `${group.key}:${item.id ?? item.path ?? item.name}`,
        id: item.id,
        name: item.name,
        path: item.path,
        bytes: bytesOf(item),
        count: 1,
        kind: group.key === 'forbidden' ? 'keep' : (group.key === 'safe' ? 'safe' : 'caution'),
        reason: item.plainSummary || item.summary || item.result || item.what || fallback
      }
      if (group.key === 'safe') primary.push(row)
      else if (group.key === 'forbidden') keep.push({ ...row, reason: item.plainSummary || item.result || KEEP_REASON })
      else optional.push(row)
    }
  }
  return { primary, optional, keep }
})

const auditRows = computed(() => {
  const primary = []
  const optional = []
  for (const group of audit.value?.groups || []) {
    const target = group.key === 'safe' ? primary : optional
    for (const item of group.items || []) {
      target.push({
        key: `audit:${item.id ?? item.path ?? item.name}`,
        id: item.id,
        name: item.name,
        path: item.path,
        bytes: bytesOf(item),
        count: 1,
        kind: group.key === 'safe' ? 'safe' : 'caution',
        fileCount: item.fileCount,
        reason: (item.summary || item.result || item.what || (group.key === 'safe' ? RULE_CACHE_REASON : '需你确认：确认不再需要再清理。'))
          + (item.busy ? ` 其中 ${Number(item.busy).toLocaleString('zh-CN')} 个正在被使用，已跳过。` : '')
          + (item.partial ? ' 部分内容未能读取，仅列出已确认的文件。' : '')
      })
    }
  }
  return { primary, optional }
})

// A single item deleted from the inline detail list stays hidden until the
// next refresh; the page does not re-fetch the whole plan for one file.
const removedKeys = ref(new Set())
const kept = (rows) => rows.filter((row) => !removedKeys.value.has(row.key))

const primaryRows = computed(() => {
  if (source.value === 'indexed') {
    return kept(indexedGroups.value.filter(group => group.risk === 'safe').map(group => ({
      key: group.key,
      groupKey: group.key,
      name: group.label,
      path: group.root || '',
      bytes: Number(group.bytes) || 0,
      count: Number(group.count) || 0,
      kind: 'safe',
      reason: `${Number(group.count) || 0} 个文件 · ${RULE_CACHE_REASON}`
    })))
  }
  if (source.value === 'scan') return kept(scanRows.value.primary)
  return kept(auditRows.value.primary)
})

const optionalRows = computed(() => {
  if (source.value === 'indexed') {
    return kept(indexedGroups.value.filter(group => group.risk === 'caution').map(group => ({
      key: group.key,
      groupKey: group.key,
      name: group.label,
      path: group.root || '',
      bytes: Number(group.bytes) || 0,
      count: Number(group.count) || 0,
      kind: 'caution',
      reason: `${Number(group.count) || 0} 个文件 · 用到时才重新生成，确认不再需要再清理。`
    })))
  }
  if (source.value === 'scan') return kept(scanRows.value.optional)
  return kept(auditRows.value.optional)
})

const keepRows = computed(() => (source.value === 'scan' ? kept(scanRows.value.keep) : []))

const excluded = ref(new Set())
const picked = ref(new Set())
const expanded = ref({ primary: false, optional: false, keep: false })
const itemsOpen = ref({ primary: false, optional: false, keep: false })
const detailItems = ref({})
const reasonOpen = ref(new Set())
const itemDeleting = ref(false)

watch(source, (next, previous) => {
  excluded.value = new Set()
  picked.value = new Set()
  expanded.value = { primary: false, optional: false, keep: false }
  itemsOpen.value = { primary: false, optional: false, keep: false }
  detailItems.value = {}
  reasonOpen.value = new Set()
  removedKeys.value = new Set()
  // A finished cleanup clears the scan data in the parent, so the source turns
  // empty right after a run: keep the result note for that transition.
  if (next && next !== previous) cleanupOutcome.value = null
})

function primaryChecked(row) { return !excluded.value.has(row.key) }
function optionalChecked(row) { return picked.value.has(row.key) }

function togglePrimary(row) {
  const next = new Set(excluded.value)
  if (next.has(row.key)) next.delete(row.key)
  else next.add(row.key)
  excluded.value = next
}

function toggleOptional(row) {
  const next = new Set(picked.value)
  if (next.has(row.key)) next.delete(row.key)
  else next.add(row.key)
  picked.value = next
}

const selectedPrimary = computed(() => primaryRows.value.filter(primaryChecked))
const selectedOptional = computed(() => optionalRows.value.filter(optionalChecked))
const selectedRows = computed(() => [...selectedPrimary.value, ...selectedOptional.value])
const selectedCount = computed(() => selectedRows.value.reduce((sum, row) => sum + (Number(row.count) || 1), 0))
// A row is a rule, not a file; the confirmation shows files so the time estimate
// has to be built from the file counts behind those rows.
const selectedFileCount = computed(() => selectedRows.value.reduce((sum, row) => sum + Math.max(1, Number(row.fileCount || row.count) || 1), 0))
const selectedBytes = computed(() => selectedRows.value.reduce((sum, row) => sum + (Number(row.bytes) || 0), 0))

function shownRows(rows, key) {
  return expanded.value[key] ? rows : rows.slice(0, LIMITS[key])
}

const shownPrimary = computed(() => shownRows(primaryRows.value, 'primary'))
const shownOptional = computed(() => shownRows(optionalRows.value, 'optional'))
const shownKeep = computed(() => shownRows(keepRows.value, 'keep'))
const hiddenCount = (rows, key) => Math.max(0, rows.length - LIMITS[key])

function toggleExpanded(key) {
  expanded.value = { ...expanded.value, [key]: !expanded.value[key] }
}

function rowsOf(key) {
  if (key === 'primary') return primaryRows.value
  if (key === 'optional') return optionalRows.value
  return keepRows.value
}

function sectionBytes(key) {
  return rowsOf(key).reduce((sum, row) => sum + (Number(row.bytes) || 0), 0)
}

// The reason column keeps short text on one line and lets mid-length text use
// a second line. Anything longer is clamped and can be opened per row.
const REASON_LIMIT = 46
function reasonLong(row) { return String(row.reason || '').length > REASON_LIMIT }
function toggleReason(row) {
  const next = new Set(reasonOpen.value)
  if (next.has(row.key)) next.delete(row.key)
  else next.add(row.key)
  reasonOpen.value = next
}

// Inline expansion shows one group's concrete files in place. The indexed plan
// carries the per-file pages; a scan or audit list is already per file.
async function toggleItems(key) {
  const next = !itemsOpen.value[key]
  itemsOpen.value = { ...itemsOpen.value, [key]: next }
  if (next && source.value === 'indexed') {
    await Promise.all(rowsOf(key).map(row => loadDetail(row.groupKey)))
  }
}

async function loadDetail(groupKey) {
  const token = props.indexedCleanup?.token
  const api = window.trashVoidAPI
  if (!groupKey || !token || !api?.indexedCleanupPage || detailItems.value[groupKey]?.items) return
  detailItems.value = { ...detailItems.value, [groupKey]: { loading: true, items: null, error: '' } }
  try {
    const page = await api.indexedCleanupPage(token, groupKey, 0, { groups: [groupKey], included: [], excluded: [] }, false)
    const items = (page?.items || []).map(item => ({
      key: item.id || item.path,
      id: item.id,
      name: item.name,
      path: item.path,
      bytes: Number(item.bytes) || 0,
      reason: item.reason || item.summary || ''
    }))
    detailItems.value = { ...detailItems.value, [groupKey]: { loading: false, items, error: '' } }
  } catch (error) {
    detailItems.value = { ...detailItems.value, [groupKey]: { loading: false, items: [], error: error?.message || '明细没有读取成功。' } }
  }
}

function detailBlocks(key) {
  const rows = rowsOf(key)
  if (source.value === 'indexed') {
    return rows.map((row) => {
      const entry = detailItems.value[row.groupKey] || {}
      return {
        key: row.key,
        label: row.name,
        bytes: row.bytes,
        loading: Boolean(entry.loading),
        error: entry.error || '',
        items: (entry.items || []).filter(item => !removedKeys.value.has(item.key))
      }
    })
  }
  return [{ key: `flat:${key}`, label: '', bytes: 0, loading: false, error: '', items: rows }]
}

function canDelete(item) {
  if (busy.value) return false
  if (source.value === 'indexed') return Boolean(item.path && window.trashVoidAPI?.cleanupIndexedItem)
  if (source.value === 'scan') return Boolean(item.id)
  if (source.value === 'audit') return Boolean(item.id && window.trashVoidAPI?.auditCleanup)
  return false
}

async function deleteOne(item) {
  const api = window.trashVoidAPI
  if (!api || busy.value || itemDeleting.value) return
  const origin = source.value, auditToken = audit.value?.token
  const label = item.name || item.path || '这一个文件'
  try {
    await ElMessageBox.confirm(`确定删除「${label}」？${origin === 'audit' ? '这一项内已审查的文件' : '这一个文件'}会放进回收站。`, origin === 'audit' ? '删除这一项' : '删除这一个文件', { confirmButtonText: '删除', cancelButtonText: '取消', type: 'warning' })
  } catch { return }
  itemDeleting.value = true
  errorMessage.value = ''
  try {
    if (origin !== source.value || (origin === 'audit' && auditToken !== audit.value?.token)) throw Error('审查清单已更新，请查看最新内容后再确认。')
    if (source.value === 'indexed') {
      await api.cleanupIndexedItem(props.indexedCleanup.token, item.path)
    } else if (source.value === 'scan') {
      await api.cleanup(props.scanToken, [item.id], item.kind === 'caution')
    } else if (source.value === 'audit') {
      await runAuditCleanup([item.id], 'recycle')
      return
    } else {
      return
    }
    removedKeys.value = new Set([...removedKeys.value, item.key])
    cleanupOutcome.value = { bytes: Number(item.bytes) || 0, count: 1, failed: 0, results: [], deleteMode: 'recycle', single: true }
  } catch (error) {
    errorMessage.value = error?.message || '这一项没有删除成功。'
  } finally {
    itemDeleting.value = false
  }
}

const foundCount = computed(() => [...primaryRows.value, ...optionalRows.value, ...keepRows.value]
  .reduce((sum, row) => sum + (Number(row.count) || 1), 0))
const foundBytes = computed(() => [...primaryRows.value, ...optionalRows.value]
  .reduce((sum, row) => sum + (Number(row.bytes) || 0), 0))

function formatBytes(bytes) {
  const value = Number(bytes) || 0
  if (value >= 1024 ** 3) return `${(value / 1024 ** 3).toFixed(2)} GB`
  if (value >= 1024 ** 2) return `${(value / 1024 ** 2).toFixed(1)} MB`
  if (value >= 1024) return `${(value / 1024).toFixed(1)} KB`
  return `${value} B`
}

function formatStamp(value) {
  if (!value) return null
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return null
  const pad = (number) => String(number).padStart(2, '0')
  return `${date.getMonth() + 1}月${date.getDate()}日 ${pad(date.getHours())}:${pad(date.getMinutes())}`
}

const scannedAt = computed(() => {
  if (source.value === 'scan' || source.value === 'indexed') return props.scanAt || 0
  const stamp = audit.value?.scannedAt
  return stamp ? Date.parse(stamp) : 0
})

const summaryLine = computed(() => {
  const stamp = formatStamp(scannedAt.value)
  const when = stamp
    ? `${source.value === 'audit' ? '上次审查' : '上次扫描'} ${stamp}`
    : '还没有审查记录'
  return `${when} · 找到 ${foundCount.value} 项 · 可清理 ${formatBytes(foundBytes.value)}`
})

const cleanupPercent = computed(() => {
  if (cleanupProgress.value.total <= 0) return 0
  return Math.min(100, Math.round((cleanupProgress.value.completed / cleanupProgress.value.total) * 100))
})

const primaryLabel = computed(() => {
  if (cleaning.value) return cleanupPercent.value > 0 ? `正在清理 ${cleanupPercent.value}%` : '正在清理…'
  if (scanning.value) return '正在扫描…'
  if (props.recordSyncing && !currentScanReady.value) return '正在准备清理内容'
  if (auditBusy.value) return '正在审查…'
  if (itemDeleting.value) return '正在删除…'
  return '确认清理'
})

const refreshLabel = computed(() => auditBusy.value ? '正在审查…' : scanning.value ? '正在扫描…' : '重新审查')

// Windows-only files (system components, elevated caches) can be skipped by
// TrashVoid itself. Only offer the system settings entry after such a run.
const systemCleanupAvailable = computed(() => (cleanupOutcome.value?.skipped || []).length > 0)

const statusNote = computed(() => {
  if (errorMessage.value) return { tone: 'error', text: errorMessage.value }
  if (cleanupOutcome.value) {
    const mode = cleanupOutcome.value.deleteMode === 'direct' ? 'direct' : 'recycle'
    const failed = cleanupOutcome.value.failed || 0
    const reasons = (cleanupOutcome.value.errors || []).filter(Boolean).map(reason => {
      const line = String(reason).replace(/\s+/g, ' ').trim()
      return line.length > 160 ? line.slice(0, 160) + '…' : line
    })
    const why = failed > 0 && reasons.length ? ` 有 ${failed} 项没处理：${reasons.join('；')}。` : ''
    const skipText = skippedCleanupMessage(cleanupOutcome.value.skipped)
    const skipSuffix = skipText ? ` ${skipText}` : ''
    if (cleanupOutcome.value.count > 0) {
      const skipped = failed > 0 && !why ? `，另有 ${failed} 项已安全跳过` : ''
      const size = formatBytes(cleanupOutcome.value.bytes)
      return {
        tone: 'done',
        text: mode === 'direct'
          ? `已永久删除 ${size}（${cleanupOutcome.value.count} 项）${skipped}。${why}${skipSuffix}`
          : `已放入回收站 ${size}（${cleanupOutcome.value.count} 项）${skipped}。${why}${skipSuffix}`
      }
    }
    return {
      tone: 'note',
      text: (failed > 0
        ? (why ? `${why.trim()} 原文件均已保留。` : `${failed} 项正在使用或未通过安全复核，原文件均已保留。`)
        : (mode === 'direct' ? '这次没有删除任何文件。' : '这次没有移动任何文件。')) + skipSuffix
    }
  }
  if (props.ruleError) return { tone: 'error', text: '安全规则需要重新加载，未经规则确认的内容不会出现在可清理内容里。' }
  if (props.stale) return { tone: 'note', text: '磁盘内容已经变化，下面是可以重新审查的内容。' }
  if (source.value === 'audit' && audit.value?.stale) return { tone: 'note', text: '文件已经变化，清单更新后即可清理，也可以点「重新审查」立即更新。' }
  if (source.value === 'audit' && audit.value?.partial) return { tone: 'note', text: '部分内容尚未检查完成，当前只列出已确认的文件。' }
  if (props.partial && currentScanReady.value) return { tone: 'note', text: '部分受保护文件夹没能统计完成，这次只处理已确认的内容。' }
  return null
})

// ---- confirm sheet: recycle vs permanent delete -------------------------
const deleteMode = ref('recycle')
const confirmOpen = ref(false)
const cautionSelected = computed(() => selectedRows.value.some(row => row.kind === 'caution'))

function estimateText(mode) {
  const ms = selectedFileCount.value * (DELETE_MS[mode] || DELETE_MS.recycle)
  if (ms < 1000) return '不到 1 秒'
  const seconds = Math.round(ms / 1000)
  if (seconds <= 60) return `约 ${seconds} 秒`
  return `约 ${Math.round(seconds / 60)} 分钟`
}

function openConfirm() {
  if (busy.value || !selectedRows.value.length) return
  // Cautious items are recycle-only, so switching away from direct keeps the
  // sheet honest when the selection changes between two runs.
  if (cautionSelected.value) deleteMode.value = 'recycle'
  errorMessage.value = ''
  confirmOpen.value = true
}

function confirmCleanup() { openConfirm() }

async function runConfirmedCleanup() {
  if (busy.value) return
  const picks = selectedRows.value
  if (!picks.length) { confirmOpen.value = false; return }
  const mode = cautionSelected.value ? 'recycle' : deleteMode.value
  confirmOpen.value = false
  const allowCaution = picks.some(row => row.kind === 'caution')
  if (source.value === 'indexed' && props.indexedCleanup?.token) {
    await startIndexedCleanup(picks, allowCaution, mode)
    return
  }
  const ids = [...new Set(picks.map(row => row.id).filter(Boolean))]
  if (source.value === 'scan') {
    await startQuickCleanup(ids, allowCaution, mode)
    return
  }
  if (ids.length) await runAuditCleanup(ids, mode)
}

async function runAuditCleanup(ids, deleteModeValue = 'recycle') {
  const api = window.trashVoidAPI
  const targetIds = (ids || []).filter(Boolean)
  if (!api?.auditCleanup || !targetIds.length) return false
  auditBusy.value = true
  cleaning.value = true
  cleanupProgress.value = { completed: 0, total: targetIds.length, name: '' }
  listenCleanupProgress()
  errorMessage.value = ''
  try {
    const result = await api.auditCleanup(targetIds, deleteModeValue, audit.value?.token)
    audit.value = await api.lastQuickAudit?.(props.drive) || null
    const skipped = Array.isArray(result?.skipped) ? result.skipped : []
    if (result?.count || skipped.length) {
      cleanupOutcome.value = {
        count: result?.count || 0,
        bytes: result?.bytes || 0,
        failed: result?.failed || 0,
        errors: Array.isArray(result?.errors) ? result.errors : [],
        skipped,
        results: [],
        deleteMode: result?.deleteMode === 'direct' ? 'direct' : 'recycle'
      }
      emit('quick-cleanup-done', cleanupOutcome.value)
    } else {
      cleanupOutcome.value = {
        count: 0,
        bytes: 0,
        failed: result?.failed || 0,
        errors: Array.isArray(result?.errors) ? result.errors : [],
        skipped,
        results: [],
        deleteMode: result?.deleteMode === 'direct' ? 'direct' : 'recycle'
      }
    }
    return true
  } catch (error) {
    errorMessage.value = error?.message || '这次没有清理成功，请重新审查。'
    return true
  } finally { unlistenCleanupProgress(); cleaning.value = false; auditBusy.value = false }
}

async function loadAudit(refresh = false) {
  const api = window.trashVoidAPI
  if (!api?.runQuickAudit || auditBusy.value) return
  auditBusy.value = true
  const drive = props.drive
  try {
    const result = refresh ? await api.runQuickAudit(drive) : (await api.lastQuickAudit?.(drive) || await api.runQuickAudit(drive))
    if (!auditUnmounted && drive === props.drive) audit.value = result
  } catch (error) {
    if (!auditUnmounted && drive === props.drive) errorMessage.value = error?.message || '这次审查没有完成，请稍后再试。'
  } finally {
    auditBusy.value = false
    if (!auditUnmounted && drive !== props.drive) loadAudit(false)
  }
}
function refreshSavedAudit() { if (!busy.value && !confirmOpen.value) loadAudit(false) }

// The page has no scan button any more, so "重新审查" refreshes the audit. On a
// runtime without the audit API (browser preview, fixtures) the verified scan
// stays the fallback and still feeds the parent through scan-done.
async function refreshAudit() {
  if (busy.value) return
  errorMessage.value = ''
  cleanupOutcome.value = null
  if (window.trashVoidAPI?.runQuickAudit) { await loadAudit(true); return }
  startScan()
}

async function openStorageSettings() {
  if (!window.trashVoidAPI?.openStorageSettings) {
    ElMessage.info('桌面版会直接打开 Windows 的存储设置，浏览器预览中请手动打开。')
    return
  }
  try {
    const result = await window.trashVoidAPI.openStorageSettings()
    if (result && result.opened === false) ElMessage.error('没能打开 Windows 的存储设置，请从系统设置里手动打开。')
  } catch {
    ElMessage.error('没能打开 Windows 的存储设置，请从系统设置里手动打开。')
  }
}

// ---- ignore list, moved here from the cleanup dialog --------------------
const ignoreOpen = ref(false)
const exclusions = ref([])
const exclusionPage = ref(1)
const exclusionsBusy = ref(false)
const ignorePath = ref('')
const ignoreNotice = ref('')
const ignoreAvailable = computed(() => Boolean(window.trashVoidAPI?.listCleanupExclusions))
const displayedExclusions = computed(() => groupCleanupExclusions(exclusions.value))
const exclusionPageCount = computed(() => Math.max(1, Math.ceil(displayedExclusions.value.length / 50)))
const currentExclusionPage = computed(() => Math.min(exclusionPage.value, exclusionPageCount.value))
const visibleExclusions = computed(() => displayedExclusions.value.slice(
  (currentExclusionPage.value - 1) * 50,
  currentExclusionPage.value * 50
))

async function manageIgnored() {
  if (busy.value) return
  ignoreOpen.value = true
  ignoreNotice.value = ''
  await loadExclusions()
}

function rowMatchesPrefix(row, target) {
  const value = String(row?.path || '').replace(/[\/]+/g, '/').toLowerCase()
  const prefix = target.replace(/[\/]+/g, '/').toLowerCase()
  return value === prefix || value.startsWith(prefix.endsWith('/') ? prefix : prefix + '/')
}

async function ignoreRow(row) {
  const api = window.trashVoidAPI
  const target = String(row?.path || '').trim()
  if (!api?.addCleanupExclusion || !target) return
  try {
    const items = await api.addCleanupExclusion(target)
    if (Array.isArray(items)) exclusions.value = items
    // The full audit takes several seconds; hide the row immediately so the
    // click does not look ignored, then re-audit in the background.
    if (audit.value?.groups) {
      audit.value = {
        ...audit.value,
        groups: audit.value.groups.map(group => ({
          ...group,
          items: (group.items || []).filter(item => !rowMatchesPrefix(item, target))
        }))
      }
    }
    ElMessage.success('已加入忽略清单，以后的审查不会再列出它。')
    refreshAudit()
  } catch (error) {
    errorMessage.value = error?.message || '这个位置没能加入忽略清单。'
  }
}

async function addIgnored() {
  const api = window.trashVoidAPI
  const target = ignorePath.value.trim()
  if (!api?.addCleanupExclusion || !target) return
  exclusionsBusy.value = true
  ignoreNotice.value = ''
  try {
    const items = await api.addCleanupExclusion(target)
    if (Array.isArray(items)) exclusions.value = items
    else await loadExclusions()
    ignorePath.value = ''
    ignoreNotice.value = '已加入忽略清单，之后不会再被推荐。'
    refreshAudit()
  } catch (error) {
    ignoreNotice.value = error?.message || '这个位置没能加入忽略清单。'
  } finally { exclusionsBusy.value = false }
}

async function loadExclusions() {
  const api = window.trashVoidAPI
  if (!api?.listCleanupExclusions) return
  exclusionsBusy.value = true
  try {
    exclusions.value = await api.listCleanupExclusions() || []
  } catch {
    exclusions.value = []
  } finally { exclusionsBusy.value = false }
}

async function restoreIgnored(item) {
  const api = window.trashVoidAPI
  if (!api?.removeCleanupExclusion) return
  exclusionsBusy.value = true
  ignoreNotice.value = ''
  try {
    await api.removeCleanupExclusion(item.groupId ? { groupId: item.groupId } : item.path)
    await loadExclusions()
    refreshAudit()
  } catch (error) {
    ignoreNotice.value = error?.message || '没能从忽略清单里移除。'
  } finally { exclusionsBusy.value = false }
}

function listenCleanupProgress() {
  stopCleanupProgress?.()
  stopCleanupProgress = window.trashVoidAPI?.onCleanupProgress?.((nextProgress) => {
    if (!cleaning.value) return
    cleanupProgress.value = {
      completed: Number(nextProgress?.completed) || 0,
      total: Number(nextProgress?.total) || selectedCount.value,
      name: String(nextProgress?.name || '')
    }
  })
}

function unlistenCleanupProgress() {
  stopCleanupProgress?.()
  stopCleanupProgress = null
}

async function startQuickCleanup(itemIds, allowCaution = false, deleteModeValue = 'recycle') {
  errorMessage.value = ''
  cleanupOutcome.value = null
  if (!itemIds.length) return
  if (isElectronRuntime && (!window.trashVoidAPI?.cleanup || !props.scanToken)) {
    errorMessage.value = '上次扫描结果已失效，请重新审查后再清理。'
    emit('scan-invalid')
    return
  }

  cleaning.value = true
  cleanupProgress.value = { completed: 0, total: itemIds.length, name: '' }
  listenCleanupProgress()
  try {
    let result
    if (window.trashVoidAPI?.cleanup && props.scanToken) {
      result = await window.trashVoidAPI.cleanup(props.scanToken, itemIds, allowCaution, deleteModeValue)
    } else {
      await new Promise((resolve) => setTimeout(resolve, 650))
      const rows = selectedRows.value.filter(row => itemIds.includes(row.id))
      result = {
        status: 'done',
        bytes: rows.reduce((sum, row) => sum + row.bytes, 0),
        count: rows.reduce((sum, row) => sum + (Number(row.count) || 1), 0),
        failed: 0,
        deleteMode: deleteModeValue,
        results: rows.map((row) => ({ id: row.id, name: row.name, path: row.path, status: deleteModeValue === 'direct' ? 'deleted' : 'trashed', count: 1, bytes: row.bytes }))
      }
    }

    if (result.status === 'expired') {
      errorMessage.value = '这份扫描结果已经过期，请重新审查后再清理。'
      emit('scan-invalid')
      return
    }
    if (result.status === 'error' && !result.results?.length) {
      errorMessage.value = result.message || '清理没有完成，请稍后再试。'
      return
    }

    cleanupProgress.value = { completed: itemIds.length, total: itemIds.length, name: '' }
    cleanupOutcome.value = {
      bytes: Number(result.bytes) || 0,
      count: Number(result.count) || 0,
      failed: Number(result.failed) || 0,
      skipped: Array.isArray(result.skipped) ? result.skipped : [],
      results: Array.isArray(result.results) ? result.results : [],
      restoreToken: result.restoreToken || null,
      restoreCount: Number(result.restoreCount) || 0,
      deleteMode: result.deleteMode === 'direct' ? 'direct' : deleteModeValue
    }
    emit('quick-cleanup-done', cleanupOutcome.value)
  } catch {
    errorMessage.value = deleteModeValue === 'direct'
      ? '永久删除没有完成，请检查文件权限后再试。'
      : '清理没有完成，请检查回收站权限后再试。'
  } finally {
    unlistenCleanupProgress()
    cleaning.value = false
  }
}

async function startIndexedCleanup(rows, allowCaution = false, deleteModeValue = 'recycle') {
  const indexed = props.indexedCleanup
  const groups = [...new Set(rows.map(row => row.groupKey).filter(Boolean))]
  if (!indexed?.token || !groups.length) {
    errorMessage.value = '没有可清理的内容，请重新审查后再试。'
    return
  }
  if (isElectronRuntime && !window.trashVoidAPI?.cleanupIndexed) {
    errorMessage.value = '上次扫描结果已失效，请重新审查后再清理。'
    emit('scan-invalid')
    return
  }
  errorMessage.value = ''
  cleanupOutcome.value = null
  cleaning.value = true
  const total = rows.reduce((sum, row) => sum + (Number(row.count) || 1), 0)
  cleanupProgress.value = { completed: 0, total, name: '' }
  listenCleanupProgress()
  try {
    const result = await window.trashVoidAPI.cleanupIndexed(indexed.token, { groups, included: [], excluded: [] }, allowCaution, deleteModeValue)
    if (result?.status === 'expired') {
      errorMessage.value = '这份扫描结果已经过期，请重新审查后再清理。'
      emit('scan-invalid')
      return
    }
    cleanupProgress.value = { completed: total, total, name: '' }
    cleanupOutcome.value = {
      bytes: Number(result.bytes) || 0,
      count: Number(result.count) || 0,
      failed: Number(result.failed) || 0,
      skipped: Array.isArray(result.skipped) ? result.skipped : [],
      results: Array.isArray(result.results) ? result.results : [],
      restoreToken: result.restoreToken || null,
      restoreCount: Number(result.restoreCount) || 0,
      deleteMode: result.deleteMode === 'direct' ? 'direct' : deleteModeValue
    }
    emit('quick-cleanup-done', cleanupOutcome.value)
  } catch (failure) {
    errorMessage.value = failure?.message || '清理没有完成，请稍后重试。'
  } finally {
    unlistenCleanupProgress()
    cleaning.value = false
  }
}

function startScan({ reuseIndex = false } = {}) {
  if (scanning.value) return
  const scannedDrive = props.drive
  errorMessage.value = ''
  cleanupOutcome.value = null
  if (!selectedDrive.value) {
    errorMessage.value = '没有读取到可扫描的磁盘，请重新打开 TrashVoid。'
    return
  }
  if (isElectronRuntime && !window.trashVoidAPI?.scanDrive) {
    errorMessage.value = '桌面扫描接口没有加载成功，请重新打开 TrashVoid。'
    return
  }

  const revision = ++scanRevision
  clearTimeout(scanReadyTimer); scanReadyTimer = null
  scanning.value = true
  cancelling.value = false
  progress.value = 0
  phase.value = phases[0]

  if (window.trashVoidAPI?.scanDrive) {
    activeScanId.value = globalThis.crypto?.randomUUID?.() || `scan-${Date.now()}`
    window.trashVoidAPI.scanDrive(props.drive, activeScanId.value, !reuseIndex)
      .then((result) => {
        if (revision !== scanRevision || cancelling.value || scannedDrive !== props.drive) return
        progress.value = 100
        phase.value = phases[phases.length - 1]
        scanReadyTimer = setTimeout(() => {
          scanReadyTimer = null
          if (revision === scanRevision && !cancelling.value && scannedDrive === props.drive) emit('scan-done', result)
        }, 260)
      })
      .catch(() => {
        if (revision === scanRevision && !cancelling.value) errorMessage.value = '扫描没有完成，请检查磁盘权限后重试。'
      })
      .finally(() => {
        if (revision === scanRevision) { activeScanId.value = null; scanning.value = false }
      })
    return
  }

  previewTimer = setInterval(() => {
    progress.value = Math.min(100, progress.value + 4)
    phase.value = phases[Math.min(phases.length - 1, Math.floor(progress.value / 22))]
    if (progress.value >= 100) {
      clearInterval(previewTimer)
      previewTimer = null
      scanning.value = false
      emit('scan-done')
    }
  }, 70)
}

defineExpose({ startScan })

function cancelScan() {
  scanRevision++
  clearTimeout(scanReadyTimer); scanReadyTimer = null
  if (previewTimer) clearInterval(previewTimer)
  previewTimer = null
  cancelling.value = true
  if (activeScanId.value) window.trashVoidAPI?.cancelScan?.(activeScanId.value)
  activeScanId.value = null
  scanning.value = false
  progress.value = 0
  phase.value = ''
}

watch(busy, (value) => { mascotCleaning.value = Boolean(value) }, { immediate: true })
watch(() => cleaning.value || scanning.value, value => emit('busy-change', value), { immediate: true })

onMounted(() => {
  window.addEventListener('focus', refreshSavedAudit)
  stopAuditChanged = window.trashVoidAPI?.onAuditChanged?.(result => {
    if (cleaning.value || result?.drive !== props.drive) return
    if (result.error) { errorMessage.value = `自动审查未完成：${result.error}`; return }
    if (errorMessage.value.startsWith('自动审查未完成：')) errorMessage.value = ''
    if (confirmOpen.value) { confirmOpen.value = false; errorMessage.value = '审查清单已更新，请查看最新内容后再确认。' }
    audit.value = result
  })
  stopFileChanges = window.trashVoidAPI?.onFilesChanged?.(() => {
    if (scanning.value || scanReadyTimer) { cancelScan(); errorMessage.value = '文件已经变化，请重新审查。' }
  })
  loadAudit(false)
  stopScanProgress = window.trashVoidAPI?.onScanProgress?.((scanProgress) => {
    if (!scanning.value || scanProgress?.scanId !== activeScanId.value) return
    progress.value = Math.max(progress.value, Number(scanProgress.progress) || 0)
    if (scanProgress.phase) phase.value = scanProgress.phase
  })
  stopIndexProgress = window.trashVoidAPI?.onUnifiedScanProgress?.((value) => {
    if (!scanning.value) return
    const exact = scanPercent(value)
    if (exact == null) return
    progress.value = Math.max(progress.value, Math.min(70, 6 + Math.round(exact * 0.64)))
  })
})

onBeforeUnmount(() => {
  auditUnmounted = true
  stopAuditChanged?.()
  window.removeEventListener('focus', refreshSavedAudit)
  scanRevision++; clearTimeout(scanReadyTimer); stopFileChanges?.()
  if (previewTimer) clearInterval(previewTimer)
  stopScanProgress?.()
  stopIndexProgress?.()
  unlistenCleanupProgress()
  mascotCleaning.value = false
})

watch(() => props.drive, () => {
  cleanupOutcome.value = null
  errorMessage.value = ''
  audit.value = null
  loadAudit(false)
})
</script>

<template>
  <main class="dashboard-page workspace-page">
    <header class="dashboard-heading workspace-heading">
      <h1>日常清理</h1>
    </header>

    <p class="daily-summary" aria-live="polite">{{ summaryLine }}</p>
    <p class="daily-storage-note">默认移入回收站，清空回收站后才会释放磁盘空间。</p>

    <div v-if="scanning" class="daily-progress" role="progressbar" :aria-valuenow="scanPercentNow">
      <span :style="{ width: `${scanPercentNow}%` }"></span>
    </div>
    <p v-if="scanning" class="daily-status">
      {{ phase || phases[0] }} {{ scanPercentNow }}% · 只读取文件信息，不会删除内容
      <button class="quiet-action" type="button" @click="cancelScan">取消扫描</button>
    </p>

    <div class="daily-workbench">
    <FeatureGraphic class="daily-visual" mode="clean" :value="formatBytes(selectedBytes)" :detail="`${selectedCount} 项已选 · 先确认，再清理`" :busy="busy" />
    <div class="daily-list-pane">
      <header class="daily-list-toolbar"><h2>清理清单</h2>
        <button v-if="!primaryRows.length" class="refresh-action" type="button" :disabled="busy" @click="refreshAudit">{{ refreshLabel }}</button>
        <button v-else class="refresh-action" type="button" :disabled="busy" @click="refreshAudit">{{ refreshLabel }}</button>
      </header>
    <section class="daily-groups" :class="{ dense: primaryRows.length + optionalRows.length + keepRows.length > 5 }" tabindex="0" aria-label="可滚动清理清单">
      <section v-if="primaryRows.length" class="daily-group" aria-labelledby="daily-primary-title">
        <header class="daily-group-head">
          <h2 id="daily-primary-title">首要清理</h2>
          <span class="daily-group-meta">{{ primaryRows.length }} 类 · {{ formatBytes(sectionBytes('primary')) }}</span>
        </header>
        <div class="daily-rows">
          <label v-for="row in shownPrimary" :key="row.key" class="daily-row" :class="{ picked: primaryChecked(row) }">
            <input class="daily-check" type="checkbox" :checked="primaryChecked(row)" :disabled="busy" @change="togglePrimary(row)" />
            <span class="daily-name" :title="row.path || row.name">{{ row.name }}</span>
            <span class="daily-size">{{ formatBytes(row.bytes) }}</span>
            <span class="daily-reason-cell"><button class="daily-reason-toggle" type="button" :aria-expanded="reasonOpen.has(row.key)" @click.prevent.stop="toggleReason(row)">{{ row.kind === 'caution' ? '需确认 · 用途与建议' : row.kind === 'keep' ? '建议保留 · 用途与建议' : '用途与建议' }}</button><span v-if="reasonOpen.has(row.key)" class="daily-reason open">{{ row.reason }}</span></span>
            <button v-if="row.path" class="daily-locate" type="button" :disabled="busy" @click.prevent.stop="locatePath(row.path)">位置</button>
            <button v-if="row.path" class="daily-locate" type="button" :disabled="busy" @click.prevent.stop="ignoreRow(row)">忽略</button>
          </label>
        </div>
                <button v-if="hiddenCount(primaryRows, 'primary')" class="daily-more" type="button" @click="toggleExpanded('primary')">
          {{ expanded.primary ? '收起' : `还有 ${hiddenCount(primaryRows, 'primary')} 类` }}
        </button>
      </section>

      <section v-if="optionalRows.length" class="daily-group" aria-labelledby="daily-optional-title">
        <header class="daily-group-head">
          <h2 id="daily-optional-title">可选</h2>
          <span class="daily-group-meta">{{ optionalRows.length }} 类 · {{ formatBytes(sectionBytes('optional')) }}</span>
        </header>
        <div class="daily-rows">
          <label v-for="row in shownOptional" :key="row.key" class="daily-row" :class="{ picked: optionalChecked(row) }">
            <input class="daily-check" type="checkbox" :checked="optionalChecked(row)" :disabled="busy" @change="toggleOptional(row)" />
            <span class="daily-name" :title="row.path || row.name">{{ row.name }}</span>
            <span class="daily-size">{{ formatBytes(row.bytes) }}</span>
            <span class="daily-reason-cell"><button class="daily-reason-toggle" type="button" :aria-expanded="reasonOpen.has(row.key)" @click.prevent.stop="toggleReason(row)">{{ row.kind === 'caution' ? '需确认 · 用途与建议' : row.kind === 'keep' ? '建议保留 · 用途与建议' : '用途与建议' }}</button><span v-if="reasonOpen.has(row.key)" class="daily-reason open">{{ row.reason }}</span></span>
            <button v-if="row.path" class="daily-locate" type="button" :disabled="busy" @click.prevent.stop="locatePath(row.path)">位置</button>
            <button v-if="row.path" class="daily-locate" type="button" :disabled="busy" @click.prevent.stop="ignoreRow(row)">忽略</button>
          </label>
        </div>
                <button v-if="hiddenCount(optionalRows, 'optional')" class="daily-more" type="button" @click="toggleExpanded('optional')">
          {{ expanded.optional ? '收起' : `还有 ${hiddenCount(optionalRows, 'optional')} 类` }}
        </button>
      </section>

      <section v-if="keepRows.length" class="daily-group daily-group-keep" aria-labelledby="daily-keep-title">
        <header class="daily-group-head">
          <h2 id="daily-keep-title">保留</h2>
          <span class="daily-group-meta">{{ keepRows.length }} 类 · {{ formatBytes(sectionBytes('keep')) }}</span>
        </header>
        <div class="daily-rows">
          <div v-for="row in shownKeep" :key="row.key" class="daily-row keep">
            <span class="daily-keep" aria-hidden="true"></span>
            <span class="daily-name" :title="row.path || row.name">{{ row.name }}</span>
            <span class="daily-size">{{ formatBytes(row.bytes) }}</span>
            <span class="daily-reason-cell"><button class="daily-reason-toggle" type="button" :aria-expanded="reasonOpen.has(row.key)" @click.prevent.stop="toggleReason(row)">{{ row.kind === 'caution' ? '需确认 · 用途与建议' : row.kind === 'keep' ? '建议保留 · 用途与建议' : '用途与建议' }}</button><span v-if="reasonOpen.has(row.key)" class="daily-reason open">{{ row.reason }}</span></span>
            <button v-if="row.path" class="daily-locate" type="button" :disabled="busy" @click.prevent.stop="locatePath(row.path)">位置</button>
            <button v-if="row.path" class="daily-locate" type="button" :disabled="busy" @click.prevent.stop="ignoreRow(row)">忽略</button>
          </div>
        </div>
                <button v-if="hiddenCount(keepRows, 'keep')" class="daily-more" type="button" @click="toggleExpanded('keep')">
          {{ expanded.keep ? '收起' : `还有 ${hiddenCount(keepRows, 'keep')} 类` }}
        </button>
      </section>

      <p v-if="!source" class="daily-empty">还没有可清理的内容，点「重新审查」看看。</p>
    </section>

    </div>
    </div>
    <p v-if="statusNote" class="daily-note" :class="statusNote.tone">
      {{ statusNote.text }}
    </p>
    <p v-if="systemCleanupAvailable" class="daily-note system-cleanup-note">
      系统组件占用的文件只能由 Windows 自己清理。
      <button class="windows-cleanup-action" type="button" @click="openStorageSettings">用 Windows 自带的清理处理</button>
    </p>

    <footer class="daily-bar">
      <p v-if="cleaning" class="daily-selection daily-progress-text">
        正在清理 <b>{{ cleanupProgress.completed }}</b> / <b>{{ cleanupProgress.total || selectedCount }}</b> 个文件
        <span v-if="cleanupProgress.name" class="daily-progress-name">{{ cleanupProgress.name }}</span>
      </p>
      <p v-else class="daily-selection">
        已选 <b>{{ selectedCount }}</b> 项 · 共 <b>{{ formatBytes(selectedBytes) }}</b>
      </p>
      <span v-if="cleaning" class="daily-progress-track" role="progressbar" :aria-valuenow="cleanupPercent" aria-valuemin="0" aria-valuemax="100">
        <i :style="{ width: cleanupPercent + '%' }"></i>
      </span>
      <div class="daily-bar-actions">
        <button v-if="ignoreAvailable" class="quiet-action ignore-action" type="button" :disabled="busy" @click="manageIgnored">
          管理忽略项
        </button>
        <button data-guide="scan" class="primary-clean" type="button" :disabled="busy || !selectedCount || (source === 'audit' && audit?.stale)" @click="confirmCleanup">
          {{ primaryLabel }}
        </button>
      </div>
    </footer>

    <el-dialog v-model="confirmOpen" title="确认清理" width="min(460px, 92vw)" append-to-body>
      <p class="confirm-lead">将清理 {{ selectedCount }} 项，文件大小共 {{ formatBytes(selectedBytes) }}。</p>
      <label class="mode-option" :class="{ active: deleteMode === 'recycle' }">
        <input v-model="deleteMode" type="radio" value="recycle" :disabled="cleaning" />
        <span class="mode-copy">
          <b>放进回收站</b>
          <small>删错了还能从回收站还原。预计{{ estimateText('recycle') }}</small>
        </span>
      </label>
      <label class="mode-option" :class="{ active: deleteMode === 'direct', disabled: cautionSelected }">
        <input v-model="deleteMode" type="radio" value="direct" :disabled="cleaning || cautionSelected" />
        <span class="mode-copy">
          <b>直接删除</b>
          <small>不进回收站，删了找不回来。预计{{ estimateText('direct') }}</small>
        </span>
      </label>
      <p v-if="cautionSelected" class="mode-warning">选中的项目里有需确认的内容，这些只能放进回收站。</p>
      <template #footer>
        <el-button :disabled="cleaning" @click="confirmOpen = false">取消</el-button>
        <el-button type="primary" :loading="cleaning" :class="{ 'permanent-clean': !cautionSelected && deleteMode === 'direct' }" @click="runConfirmedCleanup">
          {{ !cautionSelected && deleteMode === 'direct' ? '永久删除' : '确认清理' }}
        </el-button>
      </template>
    </el-dialog>

    <el-dialog v-model="ignoreOpen" title="忽略清单" width="min(760px, 94vw)" append-to-body>
      <p v-if="ignoreNotice" class="ignore-notice">{{ ignoreNotice }}</p>
      <p v-if="!exclusions.length">还没有忽略任何项目。</p>
      <div v-for="item in visibleExclusions" :key="item.groupId || item.path" class="exclusion-row">
        <div class="exclusion-main">
          <strong class="exclusion-name">{{ item.groupName || item.path }}</strong>
          <p v-if="item.groupName" class="exclusion-path">{{ item.path }}</p>
          <p class="exclusion-note">{{ item.groupName ? `这是${item.groupName}，删了也只是下次用到时重新生成；你选择不再推荐它。` : '这个位置你选择不再推荐；恢复后会重新出现在列表里。' }}</p>
        </div>
        <div class="exclusion-actions">
          <el-button size="small" :disabled="exclusionsBusy" @click="locatePath(item.path)">位置</el-button>
          <el-button size="small" :disabled="exclusionsBusy" @click="restoreIgnored(item)">恢复显示</el-button>
        </div>
      </div>
      <el-pagination v-if="displayedExclusions.length > 50" :current-page="currentExclusionPage" :page-size="50"
        :pager-count="5" :total="displayedExclusions.length" small layout="total, prev, pager, next"
        aria-label="忽略清单分页" @current-change="exclusionPage = $event" />
    </el-dialog>
  </main>
</template>

<style scoped>
.daily-storage-note { margin: 0 0 12px; font-size: 12px; color: var(--muted); }
.dashboard-page {
  background: var(--bg);
  container-type: inline-size;
  padding-bottom: 0;
}

.dashboard-heading {
  gap: 16px;
  margin-bottom: 6px;
}

/* The review action is the one accent-coloured control on the page and sits on
   the 首要清理 line, right-aligned. */
.refresh-action {
  flex: 0 0 auto;
  min-height: 28px;
  margin: 0;
  padding: 0 12px;
  border: 1px solid var(--accent);
  border-radius: 6px;
  background: var(--accent);
  color: #fff;
  font: inherit;
  font-size: 12px;
  font-weight: 600;
  line-height: 26px;
  white-space: nowrap;
  cursor: pointer;
}

.refresh-action:hover:not(:disabled) {
  border-color: var(--accent-hover);
  background: var(--accent-hover);
}

.refresh-action:disabled {
  opacity: 0.7;
  cursor: default;
}

.daily-refresh-row {
  display: flex;
  justify-content: flex-end;
}

.quiet-action {
  margin: 0;
  padding: 6px 10px;
  border: 1px solid var(--line);
  border-radius: 6px;
  background: #fff;
  color: var(--text);
  font: inherit;
  font-size: 12px;
  cursor: pointer;
}

.quiet-action:hover:not(:disabled) {
  border-color: var(--accent);
  color: var(--accent);
}

.quiet-action:disabled {
  color: var(--muted);
  cursor: default;
}

.ignore-link {
  padding: 0;
  border: 0;
  background: none;
  color: var(--muted);
  font: inherit;
  font-size: 12px;
  text-decoration: underline;
  text-underline-offset: 3px;
  cursor: pointer;
}

.ignore-link:hover:not(:disabled) {
  color: var(--accent);
}

.daily-summary {
  margin: 0 0 var(--page-block-gap);
  color: var(--muted);
  font-size: 12px;
  line-height: 1.6;
}

.daily-progress {
  height: 4px;
  margin: 0 0 6px;
  overflow: hidden;
  border-radius: 999px;
  background: #e7eef6;
}

.daily-progress span {
  display: block;
  height: 100%;
  border-radius: inherit;
  background: var(--accent);
  transition: width 0.2s ease;
}

.daily-status {
  margin: 0 0 calc(var(--page-group-gap) / 2);
  color: var(--muted);
  font-size: 11px;
}

.daily-groups {
  display: flex;
  flex: 1;
  flex-direction: column;
  gap: var(--page-group-gap);
  min-width: 0;
  padding-bottom: var(--page-block-gap);
}

.daily-group {
  min-width: 0;
}

.daily-group-head {
  display: flex;
  align-items: center;
  gap: 10px;
  padding-bottom: var(--row-pad);
  border-bottom: 1px solid var(--line);
}

.daily-group-head h2 {
  margin: 0;
  color: var(--text);
  font-size: 13px;
  font-weight: 600;
}

.daily-group-meta {
  flex: 1;
  min-width: 0;
  color: var(--muted);
  font-size: 11px;
  font-variant-numeric: tabular-nums;
}

.daily-expand {
  padding: 2px 4px;
  line-height: 1;
  border: 0;
  background: none;
  color: var(--accent);
  font: inherit;
  font-size: 11px;
  cursor: pointer;
}

.daily-expand:hover {
  text-decoration: underline;
  text-underline-offset: 3px;
}

.daily-rows {
  display: flex;
  flex-direction: column;
}

.daily-row {
  display: grid;
  grid-template-columns: 16px minmax(0, 1.25fr) 84px minmax(0, 1.55fr) auto auto;
  gap: 10px;
  align-items: center;
  padding: var(--row-pad) 2px;
  border-bottom: 1px solid #f0f2f6;
  cursor: pointer;
}

.daily-row.keep {
  cursor: default;
}

.daily-row:hover {
  background: #fafbfd;
}

.daily-check {
  width: 14px;
  height: 14px;
  margin: 0;
  accent-color: var(--accent);
  cursor: pointer;
}

.daily-keep {
  width: 12px;
  height: 1px;
  margin-left: 1px;
  background: var(--muted);
  opacity: 0.35;
}

.daily-name {
  padding-top: 1px;
  overflow: hidden;
  color: var(--text);
  font-size: 13px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.daily-row:not(.picked) .daily-name {
  color: var(--muted);
}

.daily-size {
  padding-top: 1px;
  color: var(--muted);
  font-size: 12px;
  text-align: right;
  white-space: nowrap;
  font-variant-numeric: tabular-nums;
}

/* Flexible reason column: one line when short, two when it needs them, and a
   per-row switch when the text is longer than that. */
.daily-reason {
  display: -webkit-box;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
  overflow: hidden;
  color: var(--muted);
  font-size: 12px;
  line-height: 1.55;
  overflow-wrap: anywhere;
}

.daily-reason.open {
  display: block;
  -webkit-line-clamp: unset;
}

.daily-reason-toggle {
  color: var(--accent);
  font-size: 12px;
  line-height: 1;
  white-space: nowrap;
  cursor: pointer;
}

.daily-details-more {
  margin: 4px 0 0;
}

.details-link {
  padding: 0;
  border: 0;
  background: transparent;
  color: var(--accent);
  font: inherit;
  font-size: 12px;
  text-decoration: underline;
  cursor: pointer;
}

.details-link:hover:not(:disabled) {
  color: var(--accent-hover);
}

.details-link:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

.daily-details {
  margin: var(--row-pad) 0 0 26px;
  padding: 0 0 var(--row-pad);
  border-left: 2px solid var(--line);
}

.daily-detail-group {
  display: flex;
  gap: 10px;
  margin: 0;
  padding: 6px 10px 4px;
  color: var(--muted);
  font-size: 11px;
}

.daily-detail-group span:first-child {
  flex: 1;
  min-width: 0;
  color: var(--text);
  font-weight: 600;
}

.daily-detail-state {
  margin: 0;
  padding: 6px 10px;
  color: var(--muted);
  font-size: 11px;
}

.daily-detail-state.error {
  color: var(--red);
}

.daily-detail-row {
  display: grid;
  grid-template-columns: minmax(0, 1.6fr) auto 80px minmax(0, 1.4fr);
  gap: 10px;
  align-items: center;
  padding: var(--row-pad) 10px;
  border-top: 1px solid #f4f6f9;
}

.daily-detail-name {
  overflow: hidden;
  color: var(--text);
  font-size: 12px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.daily-detail-size {
  color: var(--muted);
  font-size: 11px;
  text-align: left;
  white-space: nowrap;
  font-variant-numeric: tabular-nums;
}

.daily-detail-reason {
  overflow: hidden;
  color: var(--muted);
  font-size: 11px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.daily-locate {
  padding: 1px 6px;
  border: 1px solid var(--line);
  border-radius: 4px;
  background: #fff;
  color: var(--accent);
  font: inherit;
  font-size: 11px;
  line-height: 1.5;
  white-space: nowrap;
  cursor: pointer;
}

.daily-locate:hover:not(:disabled) {
  border-color: var(--accent);
}

.daily-locate:disabled {
  border-color: var(--line);
  color: var(--muted);
  cursor: default;
}

.daily-detail-actions button {
  padding: 2px 4px;
  border: 0;
  background: none;
  color: var(--accent);
  font: inherit;
  font-size: 11px;
  cursor: pointer;
}

.daily-detail-actions button.danger {
  color: var(--red);
}

.daily-detail-actions button:disabled {
  color: var(--muted);
  cursor: default;
}

.daily-more {
  margin: var(--row-pad) 0 0;
  padding: 0;
  border: 0;
  background: none;
  color: #3978f6;
  font: inherit;
  font-size: 11px;
  cursor: pointer;
}

.daily-empty {
  margin: 24px 0;
  color: var(--muted);
  font-size: 12px;
}

.daily-note {
  margin: 0 0 10px;
  font-size: 11px;
  line-height: 1.6;
}

.daily-note.error { color: #d64f60; }
.daily-note.note { color: #a97620; }
.daily-note.done { color: #2f7a4d; }

.system-cleanup-note {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  align-items: center;
  color: var(--muted);
}

.windows-cleanup-action {
  min-height: 28px;
  padding: 0 10px;
  border: 1px solid var(--accent);
  border-radius: 6px;
  background: #fff;
  color: var(--accent);
  font: inherit;
  font-size: 12px;
  line-height: 26px;
  white-space: nowrap;
  cursor: pointer;
}

.windows-cleanup-action:hover {
  background: var(--accent-soft);
}

.daily-progress-text {
  display: flex;
  align-items: baseline;
  gap: 8px;
  flex-wrap: wrap;
}

.daily-progress-name {
  overflow: hidden;
  max-width: 46ch;
  color: var(--muted);
  font-size: 12px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.daily-progress-track {
  flex: 0 0 180px;
  height: 6px;
  border-radius: 3px;
  overflow: hidden;
  background: #e8edf4;
}

.daily-progress-track i {
  display: block;
  height: 100%;
  background: var(--accent);
  transition: width 0.2s linear;
}

.ignore-action {
  border: 1px solid var(--line);
  background: #fff;
  color: var(--text);
}

.ignore-add {
  display: flex;
  gap: 8px;
  margin-bottom: 8px;
}

.ignore-notice {
  margin: 0 0 8px;
  color: var(--muted);
  font-size: 12px;
}

.daily-bar {
  position: sticky;
  bottom: 0;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  margin: 0 calc(-1 * var(--page-gutter));
  padding: 12px var(--page-gutter);
  border-top: 1px solid var(--line);
  background: rgba(255, 255, 255, 0.95);
  backdrop-filter: blur(6px);
}

.daily-selection {
  margin: 0;
  color: var(--text);
  font-size: 13px;
}

.daily-selection b {
  font-weight: 600;
  font-variant-numeric: tabular-nums;
}

.daily-bar-actions {
  display: flex;
  align-items: center;
  gap: 10px;
}

.primary-clean {
  min-width: 128px;
  min-height: 40px;
  padding: 0 22px;
  border: 0;
  border-radius: 5px;
  background: var(--accent);
  color: #fff;
  font: inherit;
  font-size: 13px;
  font-weight: 600;
  cursor: pointer;
}

.primary-clean:hover:not(:disabled) {
  background: var(--accent-hover);
}

.primary-clean:disabled {
  cursor: default;
  opacity: 0.75;
}

.confirm-lead {
  margin: 0 0 12px;
  color: var(--text);
  font-size: 13px;
}

.mode-option {
  display: flex;
  gap: 10px;
  align-items: flex-start;
  padding: 10px 12px;
  margin-bottom: 8px;
  border: 1px solid var(--line);
  border-radius: 6px;
  cursor: pointer;
}

.mode-option.active {
  border-color: var(--accent);
  background: var(--accent-soft);
}

.mode-option.disabled {
  cursor: default;
  opacity: 0.6;
}

.mode-option input {
  margin: 3px 0 0;
  accent-color: var(--accent);
}

.mode-copy {
  display: flex;
  flex-direction: column;
  gap: 3px;
  min-width: 0;
}

.mode-copy b {
  font-size: 13px;
  font-weight: 600;
}

.mode-copy small {
  color: var(--muted);
  font-size: 11px;
  line-height: 1.5;
}

.mode-warning {
  margin: 4px 0 0;
  color: var(--amber);
  font-size: 11px;
  line-height: 1.5;
}

.exclusion-row {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  gap: 12px;
  align-items: center;
  padding: 10px 0;
  border-top: 1px solid var(--line);
  font-size: 13px;
}

.exclusion-main { min-width: 0; display: grid; gap: 3px; }
.exclusion-name { font-size: 13px; font-weight: 600; color: var(--text); overflow-wrap: anywhere; }
.exclusion-path { margin: 0; font-size: 12px; color: var(--muted); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.exclusion-note { margin: 0; font-size: 12px; line-height: 1.6; color: var(--muted); }
.exclusion-actions { display: flex; gap: 6px; }

.exclusion-row .data-path {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.permanent-clean {
  --el-button-bg-color: #b64557;
  --el-button-border-color: #b64557;
  --el-button-hover-bg-color: #9c3648;
  --el-button-hover-border-color: #9c3648;
}

button:focus-visible {
  outline: 3px solid rgba(57, 120, 246, 0.3);
  outline-offset: 2px;
}

@container (max-width: 760px) {
  .daily-row {
    grid-template-columns: 16px minmax(0, 1fr) 76px auto auto;
  }

  .daily-reason,
  .daily-reason-toggle {
    display: none;
  }

  .daily-bar {
    flex-direction: column;
    align-items: stretch;
    gap: 8px;
  }

  .daily-bar-actions {
    justify-content: space-between;
  }
}

@media (prefers-reduced-motion: reduce) {
  .daily-progress span { transition: none; }
}
</style>

<style scoped>
.daily-workbench{display:grid;grid-template-columns:minmax(210px,.7fr) minmax(0,1.7fr);gap:36px;align-items:start;margin:16px 0 24px}.daily-visual{position:sticky;top:36px;min-height:380px}.daily-groups{min-width:0}.daily-row,.daily-row.keep{grid-template-columns:16px minmax(0,1fr) 85px auto auto;padding:14px 2px;row-gap:7px}.daily-reason-cell{grid-column:2/-1;grid-row:2;min-width:0}.daily-reason-cell .daily-reason{display:block;margin-top:8px;line-height:1.7;white-space:normal;overflow:visible;-webkit-line-clamp:unset}.daily-reason-toggle{display:inline-block;padding:0;border:0;background:transparent;color:var(--muted);font:inherit;font-size:12px;cursor:pointer}.daily-reason-toggle:focus-visible{outline:2px solid var(--accent);outline-offset:3px}.daily-reason-toggle:hover{color:var(--accent)}.daily-storage-note{max-width:65ch}.daily-summary{color:var(--muted)}
@container(max-width:850px){.daily-workbench{grid-template-columns:1fr;gap:10px}.daily-visual{position:static;min-height:240px;margin-bottom:12px}.daily-visual :deep(.collect-art){height:150px;margin-bottom:4px}.daily-row,.daily-row.keep{grid-template-columns:16px minmax(0,1fr) 80px auto auto}.daily-reason-cell{display:block}}
</style>

<style scoped>
.daily-workbench{flex:1;grid-template-columns:minmax(250px,.85fr) minmax(0,1.65fr);gap:44px;align-items:center;margin:12px 0 28px}.daily-visual{position:static;min-height:460px;margin:0}.daily-visual :deep(.collect-art){transform:scale(1.25);transform-origin:center;margin:22px 0 44px}.daily-visual :deep(.graphic-value){font-size:38px}.daily-list-pane{display:flex;flex-direction:column;min-width:0;max-height:calc(100dvh - 230px);transform:translateY(var(--list-offset,-24px))}.daily-list-pane:not(:has(.dense)){--list-offset:-52px}.daily-list-toolbar{display:flex;align-items:center;justify-content:space-between;gap:16px;flex:0 0 auto;padding:0 10px 16px 0}.daily-list-toolbar h2{margin:0;font-size:15px;font-weight:600}.daily-groups{display:flex;flex-direction:column;justify-content:flex-start;gap:22px;min-height:0;overflow-y:auto;overscroll-behavior:contain;scrollbar-gutter:stable;padding:0 10px 10px 0}.daily-groups:focus-visible{outline:2px solid var(--accent);outline-offset:3px}.daily-groups>.daily-group{flex-shrink:0}.daily-groups .daily-group-head{position:sticky;top:0;z-index:2;background:var(--panel);margin-top:0;padding-top:10px}.daily-groups.dense .daily-row{padding-block:16px}.daily-row,.daily-row.keep{padding-block:22px;row-gap:12px}.daily-group-head{padding-bottom:14px}.daily-bar{margin-top:auto;padding-block:18px}
@container(max-width:850px){.daily-workbench{grid-template-columns:1fr;gap:14px;align-items:start}.daily-visual{min-height:300px}.daily-visual :deep(.collect-art){transform:scale(1);margin:4px 0 12px}.daily-visual :deep(.graphic-value){font-size:30px}.daily-list-pane{max-height:65dvh;transform:none}.daily-groups{gap:14px}.daily-row,.daily-row.keep{padding-block:16px}}
</style>

<style scoped>
@media(min-width:1100px) and (max-height:740px){.daily-visual{min-height:300px}.daily-visual :deep(.collect-art){transform:none;height:160px;margin:0 0 18px}.daily-list-pane{transform:none;max-height:calc(100dvh - 220px)}}
</style>
