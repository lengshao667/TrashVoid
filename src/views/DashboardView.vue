<script setup>
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import { mascotCleaning } from '../utils/mascot-activity.mjs'
import { scanPercent } from '../utils/scan-percent.mjs'
import { locatePath } from '../utils/file-actions.mjs'
import { actionError } from '../utils/file-action-copy.mjs'
import { groupCleanupExclusions } from '../utils/cleanup-exclusion-groups.mjs'
import { groupDailyRows, isDailyCleanupRule } from '../utils/daily-cleanup-groups.mjs'
import FileActionMenu from '../components/FileActionMenu.vue'
import LocalExplainButton from '../components/LocalExplainButton.vue'
import FeatureGraphic from '../components/FeatureGraphic.vue'
import CleanupSuccessCard from '../components/CleanupSuccessCard.vue'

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
const cancellingCleanup = ref(false)
const canCancelCleanup = Boolean(window.trashVoidAPI?.cancelDailyCleanup)
const cleanupProgress = ref({ completed: 0, total: 0, name: '', phase: '', phaseLabel: '', percent: null })
watch(cleaning, active => { if (!active) cancellingCleanup.value = false })

async function cancelCleanup() {
  if (!cleaning.value || cancellingCleanup.value) return
  cancellingCleanup.value = true
  try {
    if (!await window.trashVoidAPI?.cancelDailyCleanup()) cancellingCleanup.value = false
  } catch (error) {
    cancellingCleanup.value = false
    if (cleaning.value) ElMessage.error(actionError(error, '未能请求取消，请重试。'))
  }
}
const cleanupOutcome = ref(null)
const celebrateOpen = ref(false)
const celebrateStats = ref({ bytes: 0, count: 0, totalFreedBytes: 0, deleteMode: 'recycle' })
const TOTAL_FREED_KEY = 'trashvoid-total-freed-bytes-v1'
const CELEBRATE_HOLD_MS = 12000
let celebrateTimer = null
let celebrateHovered = false
function clearCelebrateTimer() {
  if (celebrateTimer) { clearTimeout(celebrateTimer); celebrateTimer = null }
}
function scheduleCelebrateDismiss() {
  clearCelebrateTimer()
  if (!celebrateOpen.value || celebrateHovered) return
  celebrateTimer = setTimeout(() => { celebrateOpen.value = false; celebrateTimer = null }, CELEBRATE_HOLD_MS)
}
function closeCelebrate() {
  clearCelebrateTimer()
  celebrateHovered = false
  celebrateOpen.value = false
}
function pauseCelebrate() {
  celebrateHovered = true
  clearCelebrateTimer()
}
function resumeCelebrate() {
  celebrateHovered = false
  scheduleCelebrateDismiss()
}
watch(cleaning, active => { if (active) closeCelebrate() })
watch(cleanupOutcome, outcome => {
  // Keep the celebration card visible even if a background audit refresh clears
  // cleanupOutcome right after cleanup finishes; close only via user click,
  // hover-aware timeout, or the start of a new cleanup.
  if (!outcome || outcome.cancelled || outcome.single || !(outcome.count > 0) || !(outcome.bytes > 0)) return
  let previousTotal = 0
  try { previousTotal = Math.max(0, Number(localStorage.getItem(TOTAL_FREED_KEY)) || 0) } catch {}
  const nextTotal = previousTotal + Number(outcome.bytes || 0)
  try { localStorage.setItem(TOTAL_FREED_KEY, String(nextTotal)) } catch {}
  celebrateStats.value = {
    bytes: Number(outcome.bytes) || 0,
    count: Number(outcome.count) || 0,
    totalFreedBytes: nextTotal,
    deleteMode: outcome.deleteMode === 'direct' ? 'direct' : 'recycle'
  }
  celebrateOpen.value = true
  scheduleCelebrateDismiss()
})

// ---- AI cache discovery dialog ------------------------------------------
const AI_PROVIDER_LABELS = {
  codex: 'Codex',
  doubao: '豆包',
  workbuddy: 'WorkBuddy',
  dsh: 'DeepSeek Harness (DSH)',
  claude: 'Claude Code',
  custom: '自定义助手'
}
const AI_PROVIDER_CHOICES = Object.entries(AI_PROVIDER_LABELS).map(([id, name]) => ({ id, name }))
const aiDiscoveryAvailable = Boolean(window.trashVoidAPI?.discoverAiCaches)
const aiDiscoverOpen = ref(false)
const aiPane = ref('discover')
const aiDiscoverBusy = ref(false)
const aiDiscoverSaving = ref(false)
const aiDiscoverError = ref('')
const aiDiscoverResult = ref(null)
const aiSelectedIds = ref(new Set())
const customAiRules = ref([])
let aiDiscoverRequestId = ''

function currentAiProvider() {
  let id = 'codex'
  let customPort = 17862
  try {
    const saved = localStorage.getItem('trashvoid-assistant-provider') || 'codex'
    if (Object.hasOwn(AI_PROVIDER_LABELS, saved)) id = saved
    const rawPort = Number(localStorage.getItem('trashvoid-custom-assistant-port'))
    if (Number.isInteger(rawPort) && rawPort >= 1024 && rawPort <= 65535) customPort = rawPort
  } catch {}
  return { id, name: AI_PROVIDER_LABELS[id] || id, customPort }
}
const aiSelectedProvider = ref(currentAiProvider().id)
const aiProviderName = computed(() => AI_PROVIDER_LABELS[aiSelectedProvider.value] || aiSelectedProvider.value)

function onAiProviderChange() {
  aiDiscoverError.value = ''
  try { localStorage.setItem('trashvoid-assistant-provider', aiSelectedProvider.value) } catch {}
}

async function loadSavedCustomRules() {
  if (!window.trashVoidAPI?.listCustomCleanupRules) return
  try {
    const list = await window.trashVoidAPI.listCustomCleanupRules()
    customAiRules.value = Array.isArray(list) ? list : []
  } catch {}
}

async function openAiDiscovery() {
  aiSelectedProvider.value = currentAiProvider().id
  aiDiscoverError.value = ''
  aiPane.value = 'discover'
  aiDiscoverOpen.value = true
  await loadSavedCustomRules()
}

async function startAiCacheDiscovery(projectOnly = false) {
  const api = window.trashVoidAPI
  if (!api?.discoverAiCaches || aiDiscoverBusy.value) return
  const provider = currentAiProvider()
  const providerId = aiSelectedProvider.value || provider.id
  aiDiscoverBusy.value = true
  aiDiscoverError.value = ''
  aiDiscoverResult.value = null
  aiSelectedIds.value = new Set()
  const reqId = aiDiscoverRequestId = (globalThis.crypto?.randomUUID?.() || `${Date.now()}-0000-4000-8000-000000000000`)
  try {
    const result = await api.discoverAiCaches(reqId, providerId, providerId === 'custom' ? provider.customPort : undefined, projectOnly)
    if (reqId !== aiDiscoverRequestId) return
    aiDiscoverResult.value = result
    aiSelectedIds.value = new Set((result?.approved || []).map(item => item.ruleId))
  } catch (error) {
    if (reqId === aiDiscoverRequestId) aiDiscoverError.value = actionError(error, 'AI 发现垃圾未能完成，请检查 AI 助手连接后重试。')
  } finally {
    if (reqId === aiDiscoverRequestId) aiDiscoverBusy.value = false
  }
}

function cancelAiDiscovery() {
  if (!aiDiscoverBusy.value) return
  const reqId = aiDiscoverRequestId
  aiDiscoverRequestId = ''
  aiDiscoverBusy.value = false
  window.trashVoidAPI?.cancelAiCacheDiscovery?.(reqId)
}

function toggleAiPick(ruleId) {
  const next = new Set(aiSelectedIds.value)
  if (next.has(ruleId)) next.delete(ruleId)
  else next.add(ruleId)
  aiSelectedIds.value = next
}

async function savePickedAiCaches() {
  const api = window.trashVoidAPI
  const ids = [...aiSelectedIds.value]
  if (!api?.saveCustomCleanupRules || !ids.length || aiDiscoverSaving.value) return
  aiDiscoverSaving.value = true
  aiDiscoverError.value = ''
  try {
    const saved = await api.saveCustomCleanupRules(ids)
    customAiRules.value = Array.isArray(saved?.rules) ? saved.rules : customAiRules.value
    aiDiscoverResult.value = null
    aiSelectedIds.value = new Set()
    aiDiscoverOpen.value = false
    ElMessage.success(`已加入 ${saved?.addedCount || ids.length} 项缓存到「可选」，正在同步清单…`)
    await refreshAudit()
  } catch (error) {
    aiDiscoverError.value = actionError(error, '未能保存缓存规则，请重试。')
  } finally {
    aiDiscoverSaving.value = false
  }
}

async function removeSavedAiRule(ruleId) {
  const api = window.trashVoidAPI
  if (!api?.removeCustomCleanupRule || aiDiscoverSaving.value) return
  aiDiscoverSaving.value = true
  try {
    const next = await api.removeCustomCleanupRule(ruleId)
    customAiRules.value = Array.isArray(next) ? next : customAiRules.value.filter(r => r.id !== ruleId)
    ElMessage.success('已从日常清理中移除该自定义缓存规则')
    await refreshAudit()
  } catch (error) {
    ElMessage.error(actionError(error, '未能移除规则，请重试。'))
  } finally {
    aiDiscoverSaving.value = false
  }
}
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
  .filter(group => (Number(group.bytes) > 0 || Number(group.count) > 0) && isDailyCleanupRule(group)))

const source = computed(() => {
  const saved = audit.value?.stale ? null : audit.value
  if (currentScanReady.value) return props.indexedCleanup?.token ? 'indexed' : 'scan'
  if (saved) return 'audit'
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
        ruleId: item.ruleId || '',
        category: item.ruleCategory || item.category || '',
        name: item.name,
        path: item.path,
        bytes: bytesOf(item),
        count: 1,
        kind: group.key === 'forbidden' ? 'keep' : (group.key === 'safe' ? 'safe' : 'caution'),
        reason: item.plainSummary || item.summary || item.result || item.what || fallback
      }
      if (group.key === 'forbidden') keep.push({ ...row, reason: item.plainSummary || item.result || KEEP_REASON })
      else if (!isDailyCleanupRule(row)) continue
      else if (group.key === 'safe') primary.push(row)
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
      const row = {
        key: `audit:${item.id ?? item.path ?? item.name}`,
        id: item.id,
        ruleId: item.ruleId || '',
        appName: item.appName || '',
        category: item.category || '',
        name: item.name,
        path: item.path,
        bytes: bytesOf(item),
        count: 1,
        kind: group.key === 'safe' ? 'safe' : 'caution',
        fileCount: item.fileCount,
        runningBlocked: item.runningBlocked === true,
        reason: (item.what || item.summary || item.result || (group.key === 'safe' ? RULE_CACHE_REASON : '需你确认：确认不再需要再清理。'))
          + (item.busy ? ` 其中 ${Number(item.busy).toLocaleString('zh-CN')} 个正在被使用，已跳过。` : '')
          + (item.partial ? ' 部分内容未能读取，仅列出已确认的文件。' : '')
      }
      if (!isDailyCleanupRule(row)) continue
      target.push(row)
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
      ruleId: group.ruleId || '',
      appName: group.appName || '',
      category: group.category || '',
      name: group.label,
      path: group.root || '',
      bytes: Number(group.bytes) || 0,
      count: Number(group.count) || 0,
      kind: 'safe',
      reason: `${Number(group.count) || 0} 个文件 · ${RULE_CACHE_REASON}`
    })))
  }
  if (source.value === 'scan') return kept(scanRows.value.primary)
  return source.value === 'audit' ? kept(auditRows.value.primary) : []
})

const optionalRows = computed(() => {
  if (source.value === 'indexed') {
    return kept(indexedGroups.value.filter(group => group.risk === 'caution').map(group => ({
      key: group.key,
      groupKey: group.key,
      ruleId: group.ruleId || '',
      appName: group.appName || '',
      category: group.category || '',
      name: group.label,
      path: group.root || '',
      bytes: Number(group.bytes) || 0,
      count: Number(group.count) || 0,
      kind: 'caution',
      reason: `${Number(group.count) || 0} 个文件 · 用到时才重新生成，确认不再需要再清理。`
    })))
  }
  if (source.value === 'scan') return kept(scanRows.value.optional)
  return source.value === 'audit' ? kept(auditRows.value.optional) : []
})

const keepRows = computed(() => (source.value === 'scan' ? kept(scanRows.value.keep) : []))

const excluded = ref(new Set())
const picked = ref(new Set())
const expanded = ref({ primary: false, optional: false, keep: false })
const openBundles = ref(new Set())
const itemsOpen = ref({ primary: false, optional: false, keep: false })
const detailItems = ref({})
const itemDeleting = ref(false)

watch(source, (next, previous) => {
  excluded.value = new Set()
  picked.value = new Set()
  expanded.value = { primary: false, optional: false, keep: false }
  openBundles.value = new Set()
  itemsOpen.value = { primary: false, optional: false, keep: false }
  detailItems.value = {}
  removedKeys.value = new Set()
  // A finished cleanup clears the scan data in the parent, so the source turns
  // empty right after a run: keep the result note for that transition.
  if (next && next !== previous) cleanupOutcome.value = null
})

function isBundleOpen(key) { return openBundles.value.has(key) }
function toggleBundleOpen(key) {
  const next = new Set(openBundles.value)
  if (next.has(key)) next.delete(key)
  else next.add(key)
  openBundles.value = next
}

function bundleState(bundle, checkFn) {
  const checked = bundle.items.filter(checkFn).length
  return {
    all: checked > 0 && checked === bundle.items.length,
    some: checked > 0 && checked < bundle.items.length,
    checked
  }
}

function togglePrimaryBundle(bundle) {
  if (busy.value) return
  const allChecked = bundle.items.every(primaryChecked)
  const next = new Set(excluded.value)
  for (const row of bundle.items) {
    if (allChecked) next.add(row.key)
    else next.delete(row.key)
  }
  excluded.value = next
}

function toggleOptionalBundle(bundle) {
  if (busy.value) return
  const allChecked = bundle.items.every(optionalChecked)
  const next = new Set(picked.value)
  for (const row of bundle.items) {
    if (allChecked) next.delete(row.key)
    else next.add(row.key)
  }
  picked.value = next
}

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
const selectableRowCount = computed(() => primaryRows.value.length + optionalRows.value.length)
const allSelected = computed(() => selectableRowCount.value > 0 && selectedRows.value.length === selectableRowCount.value)

function toggleAllCleanupRows() {
  if (busy.value || !selectableRowCount.value) return
  const clear = allSelected.value
  excluded.value = new Set(clear ? primaryRows.value.map(row => row.key) : [])
  picked.value = new Set(clear ? [] : optionalRows.value.map(row => row.key))
}

const selectedCount = computed(() => selectedRows.value.reduce((sum, row) => sum + (Number(row.count) || 1), 0))
// A row is a rule, not a file; the confirmation shows files so the time estimate
// has to be built from the file counts behind those rows.
const selectedFileCount = computed(() => selectedRows.value.reduce((sum, row) => sum + Math.max(1, Number(row.fileCount || row.count) || 1), 0))
const selectedBytes = computed(() => selectedRows.value.reduce((sum, row) => sum + (Number(row.bytes) || 0), 0))

function shownRows(rows, key) {
  return expanded.value[key] ? rows : rows.slice(0, LIMITS[key])
}

const primaryBundles = computed(() => groupDailyRows(primaryRows.value, 'safe'))
const optionalBundles = computed(() => groupDailyRows(optionalRows.value, 'caution'))
const shownPrimary = computed(() => shownRows(primaryBundles.value, 'primary'))
const shownOptional = computed(() => shownRows(optionalBundles.value, 'optional'))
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
    let result
    if (source.value === 'indexed') {
      result = await api.cleanupIndexedItem(props.indexedCleanup.token, item.path)
    } else if (source.value === 'scan') {
      result = await api.cleanup(props.scanToken, [item.id], item.kind === 'caution')
    } else if (source.value === 'audit') {
      await runAuditCleanup([item.id], 'recycle', Math.max(1, Number(item.fileCount || item.count) || 1))
      return
    } else {
      return
    }
    if (result?.count > 0) removedKeys.value = new Set([...removedKeys.value, item.key])
    cleanupOutcome.value = {
      bytes: Number(result?.bytes) || 0, count: Number(result?.count) || 0, failed: Number(result?.failed) || 0,
      skipped: result?.skipped || [], results: result?.results || [], deleteMode: 'recycle', single: true
    }
  } catch (error) {
    errorMessage.value = actionError(error, '这一项没有删除成功。')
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
  const stamp = source.value === 'audit' ? audit.value?.scannedAt : null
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
  if (cleanupProgress.value.percent != null) return Math.min(100, Math.max(0, Math.round(cleanupProgress.value.percent)))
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
const refreshAnimating = computed(() => auditBusy.value || scanning.value)
const primaryAnimating = computed(() => cleaning.value || refreshAnimating.value)

// Windows-only files (system components, elevated caches) can be skipped by
// TrashVoid itself. Only offer the system settings entry after such a run.
const systemCleanupAvailable = computed(() => (cleanupOutcome.value?.skipped || []).length > 0)

const statusNote = computed(() => {
  if (errorMessage.value) return { tone: 'error', text: errorMessage.value }
  if (cleanupOutcome.value) {
    const mode = cleanupOutcome.value.deleteMode === 'direct' ? 'direct' : 'recycle'
    const skipped = (cleanupOutcome.value.failed || 0) + (cleanupOutcome.value.skipped || []).length
    const prefix = cleanupOutcome.value.cancelled ? '已停止清理。' : ''
    const count = cleanupOutcome.value.count || 0
    const result = count
      ? `${mode === 'direct' ? '已永久删除' : '已放入回收站'} ${formatBytes(cleanupOutcome.value.bytes)}（${count.toLocaleString()} 项）。`
      : ''
    const pending = skipped ? `这次清理跳过了 ${skipped.toLocaleString()} 个文件，这些文件仍占用空间。` : ''
    const text = prefix + result + pending
    return { tone: count ? 'done' : 'note', text: text || '这次没有处理文件。' }
  }
  if (props.ruleError) return { tone: 'error', text: '安全规则需要重新加载，未经规则确认的内容不会出现在可清理内容里。' }
  if (props.stale) return { tone: 'note', text: '磁盘内容已经变化，下面是可以重新审查的内容。' }
  if (!currentScanReady.value && audit.value?.stale) return { tone: 'note', text: '文件已经变化，请点「重新审查」更新清单。' }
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
  deleteMode.value = 'recycle'
  errorMessage.value = ''
  confirmOpen.value = true
  window.trashVoidAPI?.prepareCleanup?.().catch(() => {})
}

function confirmCleanup() { openConfirm() }

async function runConfirmedCleanup() {
  if (busy.value) return
  const picks = selectedRows.value
  if (!picks.length) { confirmOpen.value = false; return }
  const mode = deleteMode.value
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

async function runAuditCleanup(ids, deleteModeValue = 'recycle', estimatedTotal = selectedFileCount.value) {
  const api = window.trashVoidAPI
  const targetIds = (ids || []).filter(Boolean)
  if (!api?.auditCleanup || !targetIds.length) return false
  auditBusy.value = true
  cleaning.value = true
  cleanupProgress.value = { completed: 0, total: Math.max(targetIds.length, Number(estimatedTotal) || 0), name: '', phase: 'preparing', phaseLabel: '正在核对可清理文件…', percent: 0 }
  listenCleanupProgress()
  errorMessage.value = ''
  try {
    const result = await api.auditCleanup(targetIds, deleteModeValue, audit.value?.token)
    invalidateDisplayedAudit()
    const skipped = Array.isArray(result?.skipped) ? result.skipped : []
    if (result?.count || skipped.length) {
      cleanupOutcome.value = {
        cancelled: result?.status === 'cancelled',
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
        cancelled: result?.status === 'cancelled',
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
    errorMessage.value = actionError(error, '这次没有清理成功，请重新审查。')
    return true
  } finally { unlistenCleanupProgress(); cleaning.value = false; auditBusy.value = false }
}

async function loadAudit(refresh = false) {
  const api = window.trashVoidAPI
  if (!api?.runQuickAudit || auditBusy.value) return
  auditBusy.value = true
  const drive = props.drive
  const revision = auditRevision
  try {
    const result = refresh ? await api.runQuickAudit(drive) : (await api.lastQuickAudit?.(drive) || await api.runQuickAudit(drive))
    if (!auditUnmounted && drive === props.drive && revision === auditRevision) audit.value = result
  } catch (error) {
    if (!auditUnmounted && drive === props.drive) errorMessage.value = actionError(error, '这次审查没有完成，请稍后再试。')
  } finally {
    auditBusy.value = false
    if (!auditUnmounted && drive !== props.drive) loadAudit(false)
  }
}
let auditRevision = 0
function invalidateDisplayedAudit() {
  auditRevision++
  if (audit.value) audit.value = { ...audit.value, stale: true }
}
function refreshSavedAudit() { if (!busy.value && !confirmOpen.value) loadAudit(false) }

// A desktop manual refresh needs the scoped scan and its per-file index.
// The budgeted audit remains the startup and background preview.
async function refreshAudit() {
  if (busy.value) return
  oldInstallerNote.value = ''
  refreshOldInstallers()
  errorMessage.value = ''
  cleanupOutcome.value = null
  if (isElectronRuntime && window.trashVoidAPI?.scanDrive) {
    invalidateDisplayedAudit()
    startScan()
    return
  }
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
const allDisplayedExclusions = computed(() => groupCleanupExclusions(exclusions.value))
const exclusionTab = ref('app')
const exclusionTabs = computed(() => [
  { key: 'app', label: '软件缓存', count: allDisplayedExclusions.value.filter((item) => item.groupName).length },
  { key: 'other', label: '其他位置', count: allDisplayedExclusions.value.filter((item) => !item.groupName).length }
].filter((tab) => tab.count > 0))
const exclusionTabActive = computed(() => exclusionTabs.value.some((tab) => tab.key === exclusionTab.value) ? exclusionTab.value : (exclusionTabs.value[0]?.key || 'app'))
const displayedExclusions = computed(() => allDisplayedExclusions.value.filter((item) => exclusionTabs.value.length < 2 || (exclusionTabActive.value === 'app' ? Boolean(item.groupName) : !item.groupName)))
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
    errorMessage.value = actionError(error, '这个位置没能加入忽略清单。')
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
    ignoreNotice.value = actionError(error, '这个位置没能加入忽略清单。')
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
    ignoreNotice.value = actionError(error, '没能从忽略清单里移除。')
  } finally { exclusionsBusy.value = false }
}

function listenCleanupProgress() {
  stopCleanupProgress?.()
  stopCleanupProgress = window.trashVoidAPI?.onCleanupProgress?.((nextProgress) => {
    if (!cleaning.value) return
    const nextPercent = Number(nextProgress?.percent)
    cleanupProgress.value = {
      completed: Number(nextProgress?.completed) || 0,
      total: Number(nextProgress?.total) || cleanupProgress.value.total || selectedFileCount.value,
      name: String(nextProgress?.name || ''),
      phase: String(nextProgress?.phase || ''),
      phaseLabel: String(nextProgress?.phaseLabel || ''),
      percent: Number.isFinite(nextPercent) ? Math.min(100, Math.max(0, nextPercent)) : null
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
  const targetSet = new Set(itemIds)
  const estimated = [...primaryRows.value, ...optionalRows.value]
    .filter(row => targetSet.has(row.id))
    .reduce((sum, row) => sum + Math.max(1, Number(row.fileCount || row.count) || 1), 0)
  cleanupProgress.value = { completed: 0, total: Math.max(itemIds.length, estimated), name: '', phase: 'preparing', phaseLabel: '正在核对可清理文件…', percent: 0 }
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

    if (result.status !== 'cancelled') cleanupProgress.value = { completed: itemIds.length, total: itemIds.length, name: '' }
    cleanupOutcome.value = {
      cancelled: result.status === 'cancelled',
      bytes: Number(result.bytes) || 0,
      count: Number(result.count) || 0,
      failed: Number(result.failed) || 0,
      skipped: Array.isArray(result.skipped) ? result.skipped : [],
      results: Array.isArray(result.results) ? result.results : [],
      restoreToken: result.restoreToken || null,
      restoreCount: Number(result.restoreCount) || 0,
      deleteMode: result.deleteMode === 'direct' ? 'direct' : deleteModeValue
    }
    invalidateDisplayedAudit()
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
  cleanupProgress.value = { completed: 0, total, name: '', phase: 'preparing', phaseLabel: '正在核对可清理文件…', percent: 0 }
  listenCleanupProgress()
  try {
    const result = await window.trashVoidAPI.cleanupIndexed(indexed.token, { groups, included: [], excluded: [] }, allowCaution, deleteModeValue)
    if (result?.status === 'expired') {
      errorMessage.value = '这份扫描结果已经过期，请重新审查后再清理。'
      emit('scan-invalid')
      return
    }
    if (result.status !== 'cancelled') cleanupProgress.value = { completed: total, total, name: '' }
    cleanupOutcome.value = {
      cancelled: result.status === 'cancelled',
      bytes: Number(result.bytes) || 0,
      count: Number(result.count) || 0,
      failed: Number(result.failed) || 0,
      skipped: Array.isArray(result.skipped) ? result.skipped : [],
      results: Array.isArray(result.results) ? result.results : [],
      restoreToken: result.restoreToken || null,
      restoreCount: Number(result.restoreCount) || 0,
      deleteMode: result.deleteMode === 'direct' ? 'direct' : deleteModeValue
    }
    invalidateDisplayedAudit()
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

const oldInstallerResult = ref(null)
const oldInstallerIds = ref([])
const oldInstallerBusy = ref(false)
const oldInstallerRecycling = ref(false)
const oldInstallerNote = ref('')
async function refreshOldInstallers() {
  const api = window.trashVoidAPI
  if (!api?.scanOldInstallers || oldInstallerBusy.value || oldInstallerRecycling.value) return
  const drive = props.drive
  oldInstallerBusy.value = true
  oldInstallerResult.value = null
  oldInstallerIds.value = []
  try {
    const result = await api.scanOldInstallers(drive)
    if (!auditUnmounted && drive === props.drive) {
      oldInstallerResult.value = result
      oldInstallerIds.value = (result?.rows || []).filter(row => row.duplicate).map(row => row.id)
    }
  } catch {
    if (!auditUnmounted && drive === props.drive) oldInstallerNote.value = '旧安装包未检查完成，请重新审查。'
  } finally {
    oldInstallerBusy.value = false
    if (!auditUnmounted && drive !== props.drive) refreshOldInstallers()
  }
}
async function recycleOldInstallers() {
  const snapshot = oldInstallerResult.value
  const ids = [...oldInstallerIds.value]
  if (!snapshot?.token || !ids.length || busy.value || oldInstallerRecycling.value) return
  try {
    await ElMessageBox.confirm(`将 ${ids.length} 个重复安装包移入回收站。每组会保留至少一份。`, '确认清理旧安装包', {
      confirmButtonText: '移入回收站', cancelButtonText: '取消'
    })
  } catch { return }
  if (snapshot !== oldInstallerResult.value || busy.value || oldInstallerRecycling.value) return
  oldInstallerRecycling.value = true
  try {
    const { count, skipped } = await window.trashVoidAPI.trashOldInstallers({ token: snapshot.token, ids })
    oldInstallerNote.value = `已将 ${count} 个副本移入回收站。` + (skipped ? `另有 ${skipped} 个未通过复核或无法移入，已保留。` : '')
  } catch {
    oldInstallerNote.value = '未能处理旧安装包，请重新审查后再试。'
  } finally {
    oldInstallerRecycling.value = false
    if (!auditUnmounted) refreshOldInstallers()
  }
}

onMounted(() => {
  refreshOldInstallers()
  window.addEventListener('focus', refreshSavedAudit)
  stopAuditChanged = window.trashVoidAPI?.onAuditChanged?.(result => {
    if (cleaning.value || result?.drive !== props.drive) return
    if (result.error) { errorMessage.value = `自动审查未完成：${result.error}`; return }
    if (errorMessage.value.startsWith('自动审查未完成：')) errorMessage.value = ''
    if (confirmOpen.value) { confirmOpen.value = false; errorMessage.value = '审查清单已更新，请查看最新内容后再确认。' }
    audit.value = result
  })
  stopFileChanges = window.trashVoidAPI?.onFilesChanged?.(() => {
    invalidateDisplayedAudit()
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
  clearCelebrateTimer()
  cancelAiDiscovery()
  mascotCleaning.value = false
})

watch(() => props.drive, () => {
  oldInstallerNote.value = ''
  oldInstallerResult.value = null
  oldInstallerIds.value = []
  refreshOldInstallers()
  cleanupOutcome.value = null
  errorMessage.value = ''
  audit.value = null
  loadAudit(false)
})
const dailyTab = ref('primary')
const dailyTabs = computed(() => [
  primaryBundles.value.length ? { key: 'primary', label: '首要清理', count: primaryBundles.value.length } : null,
  optionalBundles.value.length ? { key: 'optional', label: '可选', count: optionalBundles.value.length } : null,
  keepRows.value.length ? { key: 'keep', label: '保留', count: keepRows.value.length } : null
].filter(Boolean))
const dailyTabActive = computed(() => dailyTabs.value.some((tab) => tab.key === dailyTab.value) ? dailyTab.value : (dailyTabs.value[0]?.key || 'primary'))
</script>

<template>
  <main class="dashboard-page workspace-page">
    <header class="dashboard-heading workspace-heading">
      <h1>日常清理</h1>
    </header>

    <p class="daily-summary" aria-live="polite">{{ summaryLine }} · 默认移入回收站，清空回收站后才会释放磁盘空间</p>

    <div v-if="scanning" class="daily-progress" role="progressbar" :aria-valuenow="scanPercentNow">
      <span :style="{ width: `${scanPercentNow}%` }"></span>
    </div>
    <p v-if="scanning" class="daily-status">
      {{ phase || phases[0] }} {{ scanPercentNow }}% · 只读取文件信息，不会删除内容
      <button class="quiet-action" type="button" @click="cancelScan">取消扫描</button>
    </p>

    <div class="daily-workbench">
    <FeatureGraphic class="daily-visual" mode="clean" :cleaning="cleaning" :value="formatBytes(selectedBytes)" :detail="`${selectedCount} 个文件已选 · 先确认，再清理`" :busy="busy" />
    <div class="daily-list-pane">
      <header class="daily-list-toolbar"><h2>清理清单</h2>
        <div class="daily-toolbar-actions">
          <button class="quiet-action" type="button" :disabled="busy || !selectableRowCount" @click="toggleAllCleanupRows">
            {{ allSelected ? '取消全选' : '全选' }}
          </button>
          <button v-if="aiDiscoveryAvailable" class="quiet-action ai-discover-action" type="button" :disabled="busy" @click="openAiDiscovery">AI 发现垃圾</button>
          <button v-if="ignoreAvailable" class="quiet-action ignore-action" type="button" :disabled="busy" @click="manageIgnored">管理忽略项</button>
          <button class="refresh-action" type="button" :disabled="busy" :aria-label="refreshLabel" @click="refreshAudit">
            {{ refreshAnimating ? refreshLabel.replace(/…$/, '') : refreshLabel }}<span v-if="refreshAnimating" class="daily-button-dots" aria-hidden="true"><i></i><i></i><i></i></span>
          </button>
        </div>
      </header>
    <div v-if="dailyTabs.length > 1" class="daily-segment" role="tablist" aria-label="清理清单分类">
      <button v-for="tab in dailyTabs" :key="tab.key" type="button" role="tab" class="daily-segment-btn" :class="{ 'is-active': dailyTabActive === tab.key }" :aria-selected="dailyTabActive === tab.key" @click="dailyTab = tab.key">{{ tab.label }}（{{ tab.count }}）</button>
    </div>
    <section class="daily-groups" :class="{ dense: primaryBundles.length + optionalBundles.length + keepRows.length > 5 }" tabindex="0" aria-label="可滚动清理清单">
      <section v-if="primaryBundles.length" v-show="dailyTabActive === 'primary'" class="daily-group" aria-labelledby="daily-primary-title">
        <header class="daily-group-head">
          <h2 id="daily-primary-title">首要清理</h2>
          <span class="daily-group-meta">{{ primaryBundles.length }} 类 · {{ formatBytes(sectionBytes('primary')) }}</span>
        </header>
        <div class="daily-rows">
          <template v-for="entry in shownPrimary" :key="entry.key">
            <div v-if="!entry.isBundle" class="daily-row" :class="{ picked: primaryChecked(entry.item) }">
              <input :id="'daily-' + entry.item.key" class="daily-check" type="checkbox" :checked="primaryChecked(entry.item)" :disabled="busy" @change="togglePrimary(entry.item)" />
              <label class="daily-name" :for="'daily-' + entry.item.key" :title="entry.item.path || entry.item.name">{{ entry.item.name }}<span v-if="entry.item.runningBlocked" class="daily-running-tag">需先关闭软件</span></label>
              <span class="daily-size">{{ formatBytes(entry.item.bytes) }}</span>
              <FileActionMenu v-if="entry.item.path" :context="entry.item.name">
                <button type="button" :disabled="busy" @click="locatePath(entry.item.path)">位置</button>
                <LocalExplainButton :path="entry.item.path" :category="source === 'scan' ? null : entry.item" label="识别" :disabled="busy" />
                <button type="button" :disabled="busy" @click="ignoreRow(entry.item)">忽略</button>
              </FileActionMenu>
            </div>
            <div v-else class="daily-bundle" :class="{ open: isBundleOpen(entry.key) }">
              <div class="daily-row daily-bundle-row" :class="{ picked: bundleState(entry, primaryChecked).all || bundleState(entry, primaryChecked).some }">
                <input
                  :id="'daily-bundle-' + entry.key"
                  class="daily-check"
                  type="checkbox"
                  :checked="bundleState(entry, primaryChecked).all"
                  :indeterminate.prop="bundleState(entry, primaryChecked).some"
                  :disabled="busy"
                  :aria-label="entry.label"
                  @change="togglePrimaryBundle(entry)"
                />
                <button type="button" class="daily-bundle-title" :aria-expanded="isBundleOpen(entry.key)" @click="toggleBundleOpen(entry.key)">
                  <span class="daily-name" :title="entry.label">{{ entry.label }}</span>
                  <span class="daily-bundle-count">{{ entry.items.length }} 项</span>
                </button>
                <span class="daily-size">{{ formatBytes(entry.bytes) }}</span>
                <button type="button" class="daily-bundle-toggle" :aria-expanded="isBundleOpen(entry.key)" @click="toggleBundleOpen(entry.key)">
                  {{ isBundleOpen(entry.key) ? '收起' : '明细' }}
                </button>
              </div>
              <div v-if="isBundleOpen(entry.key)" class="daily-bundle-children">
                <div v-for="row in entry.items" :key="row.key" class="daily-row daily-bundle-child" :class="{ picked: primaryChecked(row) }">
                  <input :id="'daily-' + row.key" class="daily-check" type="checkbox" :checked="primaryChecked(row)" :disabled="busy" @change="togglePrimary(row)" />
                  <label class="daily-name" :for="'daily-' + row.key" :title="row.path || row.name">{{ row.name }}<span v-if="row.runningBlocked" class="daily-running-tag">需先关闭软件</span></label>
                  <span class="daily-size">{{ formatBytes(row.bytes) }}</span>
                  <FileActionMenu v-if="row.path" :context="row.name">
                    <button type="button" :disabled="busy" @click="locatePath(row.path)">位置</button>
                    <LocalExplainButton :path="row.path" :category="source === 'scan' ? null : row" label="识别" :disabled="busy" />
                    <button type="button" :disabled="busy" @click="ignoreRow(row)">忽略</button>
                  </FileActionMenu>
                </div>
              </div>
            </div>
          </template>
        </div>
        <button v-if="hiddenCount(primaryBundles, 'primary')" class="daily-more" type="button" @click="toggleExpanded('primary')">
          {{ expanded.primary ? '收起' : `还有 ${hiddenCount(primaryBundles, 'primary')} 类` }}
        </button>
      </section>

      <section v-if="optionalBundles.length" v-show="dailyTabActive === 'optional'" class="daily-group" aria-labelledby="daily-optional-title">
        <header class="daily-group-head">
          <h2 id="daily-optional-title">可选</h2>
          <span class="daily-group-meta">{{ optionalBundles.length }} 类 · {{ formatBytes(sectionBytes('optional')) }}</span>
        </header>
        <div class="daily-rows">
          <template v-for="entry in shownOptional" :key="entry.key">
            <div v-if="!entry.isBundle" class="daily-row" :class="{ picked: optionalChecked(entry.item) }">
              <input :id="'daily-' + entry.item.key" class="daily-check" type="checkbox" :checked="optionalChecked(entry.item)" :disabled="busy" @change="toggleOptional(entry.item)" />
              <label class="daily-name" :for="'daily-' + entry.item.key" :title="entry.item.path || entry.item.name">{{ entry.item.name }}<span v-if="entry.item.runningBlocked" class="daily-running-tag">需先关闭软件</span></label>
              <span class="daily-size">{{ formatBytes(entry.item.bytes) }}</span>
              <FileActionMenu v-if="entry.item.path" :context="entry.item.name">
                <button type="button" :disabled="busy" @click="locatePath(entry.item.path)">位置</button>
                <LocalExplainButton :path="entry.item.path" :category="source === 'scan' ? null : entry.item" label="识别" :disabled="busy" />
                <button type="button" :disabled="busy" @click="ignoreRow(entry.item)">忽略</button>
              </FileActionMenu>
            </div>
            <div v-else class="daily-bundle" :class="{ open: isBundleOpen(entry.key) }">
              <div class="daily-row daily-bundle-row" :class="{ picked: bundleState(entry, optionalChecked).all || bundleState(entry, optionalChecked).some }">
                <input
                  :id="'daily-bundle-' + entry.key"
                  class="daily-check"
                  type="checkbox"
                  :checked="bundleState(entry, optionalChecked).all"
                  :indeterminate.prop="bundleState(entry, optionalChecked).some"
                  :disabled="busy"
                  :aria-label="entry.label"
                  @change="toggleOptionalBundle(entry)"
                />
                <button type="button" class="daily-bundle-title" :aria-expanded="isBundleOpen(entry.key)" @click="toggleBundleOpen(entry.key)">
                  <span class="daily-name" :title="entry.label">{{ entry.label }}</span>
                  <span class="daily-bundle-count">{{ entry.items.length }} 项</span>
                </button>
                <span class="daily-size">{{ formatBytes(entry.bytes) }}</span>
                <button type="button" class="daily-bundle-toggle" :aria-expanded="isBundleOpen(entry.key)" @click="toggleBundleOpen(entry.key)">
                  {{ isBundleOpen(entry.key) ? '收起' : '明细' }}
                </button>
              </div>
              <div v-if="isBundleOpen(entry.key)" class="daily-bundle-children">
                <div v-for="row in entry.items" :key="row.key" class="daily-row daily-bundle-child" :class="{ picked: optionalChecked(row) }">
                  <input :id="'daily-' + row.key" class="daily-check" type="checkbox" :checked="optionalChecked(row)" :disabled="busy" @change="toggleOptional(row)" />
                  <label class="daily-name" :for="'daily-' + row.key" :title="row.path || row.name">{{ row.name }}<span v-if="row.runningBlocked" class="daily-running-tag">需先关闭软件</span></label>
                  <span class="daily-size">{{ formatBytes(row.bytes) }}</span>
                  <FileActionMenu v-if="row.path" :context="row.name">
                    <button type="button" :disabled="busy" @click="locatePath(row.path)">位置</button>
                    <LocalExplainButton :path="row.path" :category="source === 'scan' ? null : row" label="识别" :disabled="busy" />
                    <button type="button" :disabled="busy" @click="ignoreRow(row)">忽略</button>
                  </FileActionMenu>
                </div>
              </div>
            </div>
          </template>
        </div>
        <button v-if="hiddenCount(optionalBundles, 'optional')" class="daily-more" type="button" @click="toggleExpanded('optional')">
          {{ expanded.optional ? '收起' : `还有 ${hiddenCount(optionalBundles, 'optional')} 类` }}
        </button>
      </section>

      <section v-if="keepRows.length" v-show="dailyTabActive === 'keep'" class="daily-group daily-group-keep" aria-labelledby="daily-keep-title">
        <header class="daily-group-head">
          <h2 id="daily-keep-title">保留</h2>
          <span class="daily-group-meta">{{ keepRows.length }} 类 · {{ formatBytes(sectionBytes('keep')) }}</span>
        </header>
        <div class="daily-rows">
          <div v-for="row in shownKeep" :key="row.key" class="daily-row keep">
            <span class="daily-keep" aria-hidden="true"></span>
            <span class="daily-name" :title="row.path || row.name">{{ row.name }}</span>
            <span class="daily-size">{{ formatBytes(row.bytes) }}</span>
            <FileActionMenu v-if="row.path" :context="row.name">
              <button type="button" :disabled="busy" @click="locatePath(row.path)">位置</button>
              <LocalExplainButton :path="row.path" label="识别" :disabled="busy" />
              <button type="button" :disabled="busy" @click="ignoreRow(row)">忽略</button>
            </FileActionMenu>
          </div>
        </div>
                <button v-if="hiddenCount(keepRows, 'keep')" class="daily-more" type="button" @click="toggleExpanded('keep')">
          {{ expanded.keep ? '收起' : `还有 ${hiddenCount(keepRows, 'keep')} 类` }}
        </button>
      </section>

      <section v-if="oldInstallerResult?.rows?.length || oldInstallerNote || oldInstallerResult?.truncated" class="daily-note" aria-label="旧安装包">
        <details v-if="oldInstallerResult?.rows?.length">
          <summary>旧安装包（{{ oldInstallerResult.rows.length }} 项）</summary>
          <p>仅选中确认内容相同的额外副本；每组保留一份。单份、名称相同但内容不同的安装包不会清理。</p>
          <ul>
            <li v-for="row in oldInstallerResult.rows" :key="row.id">
              <label>
                <input v-model="oldInstallerIds" type="checkbox" :value="row.id" :disabled="!row.duplicate || oldInstallerRecycling">
                {{ row.name }} · {{ row.product }} · {{ formatBytes(row.bytes) }}
                <small>{{ row.duplicate ? `保留：${row.keepName}` : '保留' }}</small>
              </label>
            </li>
          </ul>
          <button class="quiet-action" type="button" :disabled="!oldInstallerIds.length || busy || oldInstallerRecycling" @click="recycleOldInstallers">移入回收站（{{ oldInstallerIds.length }}）</button>
        </details>
        <p v-if="oldInstallerResult?.truncated">这次只检查了部分旧安装包，未确认的不会清理。</p>
        <p v-if="oldInstallerNote" aria-live="polite">{{ oldInstallerNote }}</p>
      </section>
      <p v-if="!source" class="daily-empty">还没有可清理的内容，点「重新审查」看看。</p>
    </section>

    </div>
    </div>
    <div class="daily-bottom">
      <p v-if="statusNote" class="daily-note" :class="statusNote.tone">
        {{ statusNote.text }}
      </p>
      <p v-if="systemCleanupAvailable" class="daily-note system-cleanup-note">
        权限不足的文件可用 Windows 清理。
        <button class="windows-cleanup-action" type="button" @click="openStorageSettings">用 Windows 自带的清理处理</button>
      </p>

      <footer class="daily-bar">
        <p v-if="cleaning" class="daily-selection daily-progress-text">
          <span class="daily-progress-count">{{ cancellingCleanup ? '正在停止' : (cleanupProgress.phaseLabel ? cleanupProgress.phaseLabel.replace(/…$/, '') : '正在清理') }} <b>{{ cleanupProgress.completed }}</b> / <b>{{ cleanupProgress.total || selectedFileCount }}</b> 个文件</span>
          <span class="daily-progress-name" :title="cleanupProgress.name">{{ cleanupProgress.name }}</span>
        </p>
        <p v-else class="daily-selection">
          已选 <b>{{ selectedCount }}</b> 个文件 · 共 <b>{{ formatBytes(selectedBytes) }}</b>
        </p>
        <span v-if="cleaning" class="daily-progress-track" role="progressbar" :aria-valuenow="cleanupPercent" aria-valuemin="0" aria-valuemax="100">
          <i :style="{ width: cleanupPercent + '%' }"></i>
        </span>
        <div class="daily-bar-actions">
          <button v-if="cleaning && canCancelCleanup" class="quiet-action" type="button" :disabled="cancellingCleanup" @click="cancelCleanup">
            {{ cancellingCleanup ? '正在停止…' : '取消清理' }}
          </button>
          <button data-guide="scan" class="primary-clean" type="button" :disabled="busy || !selectedCount || (source === 'audit' && audit?.stale)" :aria-label="primaryLabel" @click="confirmCleanup">
            {{ primaryAnimating ? primaryLabel.replace(/…$/, '') : primaryLabel }}<span v-if="primaryAnimating" class="daily-button-dots" aria-hidden="true"><i></i><i></i><i></i></span>
          </button>
        </div>
      </footer>
    </div>

    <el-dialog v-model="confirmOpen" title="确认清理" width="min(460px, 92vw)" append-to-body>
      <p class="confirm-lead">将清理 {{ selectedCount }} 个文件，文件大小共 {{ formatBytes(selectedBytes) }}。</p>
      <label class="mode-option" :class="{ active: deleteMode === 'recycle' }">
        <input v-model="deleteMode" type="radio" value="recycle" :disabled="cleaning" />
        <span class="mode-copy">
          <b>放进回收站</b>
          <small>删错了还能从回收站还原。预计{{ estimateText('recycle') }}</small>
        </span>
      </label>
      <label class="mode-option" :class="{ active: deleteMode === 'direct' }">
        <input v-model="deleteMode" type="radio" value="direct" :disabled="cleaning" />
        <span class="mode-copy">
          <b>直接删除</b>
          <small>不进回收站，删了找不回来。预计{{ estimateText('direct') }}</small>
        </span>
      </label>
      <p v-if="cautionSelected && deleteMode === 'direct'" class="mode-warning">已选中可选项。拿不准用途的文件，建议先放进回收站。</p>
      <template #footer>
        <el-button :disabled="cleaning" @click="confirmOpen = false">取消</el-button>
        <el-button type="primary" :loading="cleaning" :class="{ 'permanent-clean': deleteMode === 'direct' }" @click="runConfirmedCleanup">
          {{ deleteMode === 'direct' ? '永久删除' : '确认清理' }}
        </el-button>
      </template>
    </el-dialog>

    <el-dialog v-model="ignoreOpen" title="忽略清单" width="min(760px, 94vw)" append-to-body>
      <p v-if="ignoreNotice" class="ignore-notice">{{ ignoreNotice }}</p>
      <p v-if="!exclusions.length" class="ignore-empty">还没有忽略任何项目。</p>
      <template v-else>
        <p class="ignore-lead">这些位置你选择了不再推荐；点「恢复显示」后会重新出现在清单里。</p>
        <div v-if="exclusionTabs.length > 1" class="daily-segment" role="tablist" aria-label="忽略项分类">
          <button v-for="tab in exclusionTabs" :key="tab.key" type="button" role="tab" class="daily-segment-btn" :class="{ 'is-active': exclusionTabActive === tab.key }" :aria-selected="exclusionTabActive === tab.key" @click="exclusionTab = tab.key; exclusionPage = 1">{{ tab.label }}（{{ tab.count }}）</button>
        </div>
      </template>
      <div v-for="item in visibleExclusions" :key="item.groupId || item.path" class="exclusion-row">
        <div class="exclusion-main">
          <strong class="exclusion-name" :title="item.groupName || item.path">{{ item.groupName || item.path }}</strong>
          <p v-if="item.groupName" class="exclusion-path" :title="item.path">{{ item.path }}</p>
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

    <el-dialog v-model="aiDiscoverOpen" title="AI 发现垃圾" width="min(680px, 94vw)" append-to-body @closed="cancelAiDiscovery">
      <p class="ai-discover-lead">
        本机扫描补查软件缓存、旧诊断文件和下载目录里的旧安装包。可另选具体项目查看可重建产物。只把脱敏摘要交给 <b>{{ aiProviderName }}</b>，不发送文件内容；只有符合条件的缓存能加入「可选」。
      </p>
      <div v-if="customAiRules.length" class="daily-segment" role="tablist" aria-label="AI 发现垃圾视图">
        <button type="button" role="tab" class="daily-segment-btn" :class="{ 'is-active': aiPane === 'discover' }" :aria-selected="aiPane === 'discover'" @click="aiPane = 'discover'">发现新缓存</button>
        <button type="button" role="tab" class="daily-segment-btn" :class="{ 'is-active': aiPane === 'saved' }" :aria-selected="aiPane === 'saved'" @click="aiPane = 'saved'">已加入规则（{{ customAiRules.length }}）</button>
      </div>
      <div v-show="aiPane === 'discover' || !customAiRules.length" class="ai-discover-bar">
        <select v-model="aiSelectedProvider" class="ai-provider-select" aria-label="选择用于发现垃圾的 AI 助手" :disabled="aiDiscoverBusy || aiDiscoverSaving" @change="onAiProviderChange">
          <option v-for="choice in AI_PROVIDER_CHOICES" :key="choice.id" :value="choice.id">{{ choice.name }}</option>
        </select>
        <el-button type="primary" size="small" :loading="aiDiscoverBusy" :disabled="aiDiscoverSaving" @click="startAiCacheDiscovery()">
          {{ aiDiscoverBusy ? '正在扫描并由 AI 审核…' : '扫描本机并让 AI 审核' }}
        </el-button>
        <el-button size="small" :disabled="aiDiscoverBusy || aiDiscoverSaving" @click="startAiCacheDiscovery(true)">选择项目目录检查</el-button>
        <el-button v-if="aiDiscoverBusy" size="small" @click="cancelAiDiscovery">取消</el-button>
      </div>
      <p v-if="aiDiscoverError" v-show="aiPane === 'discover' || !customAiRules.length" class="ai-discover-error" role="alert">{{ aiDiscoverError }}</p>
      <div v-if="aiDiscoverResult" v-show="aiPane === 'discover' || !customAiRules.length" class="ai-discover-results">
        <p v-if="aiDiscoverResult.reviewWarning" class="ai-discover-error" role="alert">{{ aiDiscoverResult.reviewWarning }}</p>
        <p v-if="aiDiscoverResult.partial" class="ai-discover-empty">这次只核查了部分项目，未确认的内容不列为可清理项。</p>
        <section v-if="aiDiscoverResult.diagnostics?.length" class="ai-saved-section" aria-label="只读候选">
          <h3>{{ aiDiscoverResult.projectOnly ? '项目产物候选' : '旧诊断文件与安装包' }}（只供查看）</h3>
          <div v-for="item in aiDiscoverResult.diagnostics" :key="item.id" class="ai-saved-row">
            <div class="ai-saved-main">
              <strong>{{ item.name || (item.kind === 'crash-dump' ? '旧崩溃转储' : '旧轮转日志') }} · {{ item.partial ? '至少 ' : '' }}{{ formatBytes(item.bytes) }}<template v-if="item.fileCount"> · {{ item.fileCount }} 个文件</template></strong>
              <span v-if="item.directory">{{ item.directory }}</span>
              <span v-if="item.kind === 'old-installer'">已核实为旧安装包，本次未确认有重复副本。找不到替代来源时请保留。</span>
              <span v-else>{{ item.detail || (item.kind === 'crash-dump' ? '记录应用崩溃时的状态，仍在排障请保留。' : '记录应用过去的运行情况，排查历史问题时仍可能有用。') }}</span>
              <span v-if="item.priority === 'review'">AI 建议优先查看，不代表可以删除。</span>
            </div>
          </div>
        </section>
        <p v-if="!aiDiscoverResult.candidatesScanned && !aiDiscoverResult.diagnostics?.length" class="ai-discover-empty">
          在本次扫描范围内，没有找到符合条件的新候选。
        </p>
        <template v-else-if="aiDiscoverResult.approved.length">
          <p class="ai-discover-summary">
            本地共筛选 {{ aiDiscoverResult.candidatesScanned }} 处候选目录，AI 与安全规则共同确认 <b>{{ aiDiscoverResult.approved.length }}</b> 项可加入「可选」：
          </p>
          <div class="ai-discover-list">
            <label v-for="item in aiDiscoverResult.approved" :key="item.ruleId" class="ai-discover-item">
              <input type="checkbox" :checked="aiSelectedIds.has(item.ruleId)" :disabled="aiDiscoverSaving" @change="toggleAiPick(item.ruleId)" />
              <div class="ai-discover-item-body">
                <div class="ai-discover-item-head">
                  <strong>{{ item.label }}</strong>
                  <span class="ai-discover-size">{{ formatBytes(item.bytes) }}</span>
                  <span class="ai-discover-safe">已过本地安全门禁 · 归入可选</span>
                </div>
                <p class="ai-discover-desc">{{ item.what }} {{ item.result }}</p>
                <span class="ai-discover-tpl">{{ item.template }}</span>
              </div>
            </label>
          </div>
          <div class="ai-discover-footer">
            <el-button type="primary" size="small" :loading="aiDiscoverSaving" :disabled="!aiSelectedIds.size" @click="savePickedAiCaches">
              加入日常清理（已选 {{ aiSelectedIds.size }} 项）
            </el-button>
          </div>
        </template>
        <p v-else-if="aiDiscoverResult.candidatesScanned && !aiDiscoverResult.reviewWarning" class="ai-discover-empty">
          本地筛选了 {{ aiDiscoverResult.candidatesScanned }} 处候选目录，经 AI 与安全规则审查后均不建议加入日常清理。
        </p>
      </div>
      <div v-if="customAiRules.length" v-show="aiPane === 'saved'" class="ai-saved-section ai-pane-saved">
        <h3>已加入的 AI 缓存规则（{{ customAiRules.length }} 项）</h3>
        <div v-for="rule in customAiRules" :key="rule.id" class="ai-saved-row">
          <div class="ai-saved-main">
            <strong>{{ rule.label }}</strong>
            <span>{{ rule.template }}</span>
          </div>
          <el-button size="small" :disabled="aiDiscoverSaving" @click="removeSavedAiRule(rule.id)">移除</el-button>
        </div>
      </div>
    </el-dialog>

    <CleanupSuccessCard
      :visible="celebrateOpen"
      :bytes="celebrateStats.bytes"
      :count="celebrateStats.count"
      :total-freed-bytes="celebrateStats.totalFreedBytes"
      :delete-mode="celebrateStats.deleteMode"
      @close="closeCelebrate"
      @pause="pauseCelebrate"
      @resume="resumeCelebrate"
    />
  </main>
</template>

<style scoped>
.daily-button-dots { display: inline-flex; align-items: end; gap: 2px; height: .75em; margin-left: 3px; vertical-align: baseline; }
.daily-button-dots i { width: 3px; height: 3px; border-radius: 50%; background: currentColor; animation: daily-button-dot 1.15s ease-in-out infinite; }
.daily-button-dots i:nth-child(2) { animation-delay: 140ms; }
.daily-button-dots i:nth-child(3) { animation-delay: 280ms; }
@keyframes daily-button-dot {
  0%, 52%, 100% { transform: translateY(0); }
  24% { transform: translateY(-4px); }
}
@media (prefers-reduced-motion: reduce) { .daily-button-dots i { animation: none; } }
.daily-list-toolbar { flex-wrap: wrap; }
.daily-toolbar-actions { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; margin-left: auto; }
.daily-storage-note { margin: 0 0 12px; font-size: 12px; color: var(--muted); }
.dashboard-page {
  height: 100dvh;
  min-height: 0;
  overflow: hidden;
  background: var(--bg);
  container-type: inline-size;
  padding-bottom: 0;
}

.dashboard-heading,
.daily-summary,
.daily-storage-note,
.daily-progress,
.daily-status {
  flex-shrink: 0;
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
  grid-template-columns: 16px minmax(0, 1.25fr) 84px 64px;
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

.daily-bundle-title {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  padding: 0;
  border: 0;
  background: none;
  font: inherit;
  text-align: left;
  cursor: pointer;
}

.daily-bundle-count {
  flex: 0 0 auto;
  padding: 1px 7px;
  border-radius: 999px;
  background: var(--fill-quiet, #f2f4f7);
  color: var(--muted);
  font-size: 11px;
  line-height: 1.5;
  white-space: nowrap;
}

.daily-bundle-toggle {
  justify-self: end;
  height: 26px;
  padding: 0 10px;
  border: 0;
  border-radius: 999px;
  background: var(--fill-quiet, #f2f4f7);
  color: var(--text);
  font: inherit;
  font-size: 12px;
  white-space: nowrap;
  cursor: pointer;
}

.daily-bundle-toggle:hover {
  background: var(--fill, #e6eaf0);
  color: var(--accent);
}

.daily-bundle-children {
  margin: 0 0 8px 24px;
  padding: 2px 10px;
  border-radius: 10px;
  background: #f8f9fb;
}

.daily-bundle-child.daily-row {
  padding-block: 10px !important;
  border-bottom-color: rgba(0, 0, 0, .05);
}

.daily-bundle-child.daily-row:last-child {
  border-bottom: 0;
}

.daily-bundle-child .daily-name {
  font-size: 12.5px;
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
  padding: 4px 2px;
  border: 0;
  background: none;
  color: #3978f6;
  font: inherit;
  font-size: 12px;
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
  padding-top: 4px;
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
  flex: 1 1 0;
  min-width: 0;
  align-items: baseline;
  gap: 8px;
}

.daily-progress-count {
  flex: 0 0 auto;
  white-space: nowrap;
}

.daily-progress-name {
  flex: 1 1 0;
  min-width: 0;
  overflow: hidden;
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

.ai-discover-lead { margin: 0 0 12px; color: var(--muted); font-size: 12.5px; line-height: 1.65; }
.ai-discover-lead b { color: var(--text); }
.ai-discover-bar { display: flex; align-items: center; gap: 8px; margin-bottom: 12px; }
.ai-discover-error { margin: 0 0 10px; color: var(--red); font-size: 12px; }
.ai-discover-summary { margin: 0 0 8px; font-size: 12.5px; color: var(--text); }
.ai-discover-empty { margin: 8px 0; padding: 12px; border-radius: 10px; background: var(--panel-2, #f5f5f7); color: var(--muted); font-size: 12.5px; }
.ai-discover-list { display: grid; gap: 8px; max-height: 300px; overflow-y: auto; padding-right: 4px; }
.ai-discover-item { display: flex; align-items: flex-start; gap: 10px; padding: 10px 12px; border: 1px solid var(--line); border-radius: 10px; background: #fff; cursor: pointer; }
.ai-discover-item input { margin: 3px 0 0; accent-color: var(--accent); flex-shrink: 0; }
.ai-discover-item-body { min-width: 0; flex: 1; display: grid; gap: 4px; }
.ai-discover-item-head { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; }
.ai-discover-item-head strong { font-size: 13px; color: var(--text); }
.ai-discover-size { font-size: 12px; font-weight: 600; color: var(--accent); font-variant-numeric: tabular-nums; }
.ai-discover-safe { padding: 1px 7px; border-radius: 999px; background: #eaf7ee; color: #1f7a3f; font-size: 11px; }
.ai-discover-desc { margin: 0; font-size: 12px; color: var(--muted); line-height: 1.55; }
.ai-discover-tpl { font-size: 11px; color: var(--tertiary, #86868b); word-break: break-all; }
.ai-discover-footer { display: flex; justify-content: flex-end; margin-top: 12px; }
.ai-saved-section { margin-top: 16px; padding-top: 14px; border-top: 1px solid var(--line); }
.ai-saved-section h3 { margin: 0 0 8px; font-size: 13px; font-weight: 600; color: var(--text); }
.ai-saved-row { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 8px 0; border-top: 1px solid var(--line); }
.ai-saved-main { min-width: 0; display: grid; gap: 2px; }
.ai-saved-main strong { font-size: 12.5px; color: var(--text); }
.ai-saved-main span { font-size: 11px; color: var(--muted); word-break: break-all; }

.daily-bottom {
  position: sticky;
  bottom: 0;
  z-index: 3;
  flex: none;
  background: var(--panel);
}

.daily-bar {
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
  flex: 0 0 auto;
  align-items: center;
  gap: 10px;
}

.daily-bar-actions button { white-space: nowrap; }
.daily-bar-actions .quiet-action { min-width: 94px; }

.primary-clean {
  width: 148px;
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
  background: #dbe3ef;
  color: #8693a8;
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
    grid-template-columns: 16px minmax(0, 1fr) 76px 64px;
  }

  .daily-bar {
    flex-direction: column;
    align-items: stretch;
    gap: 8px;
  }

  .daily-bar-actions {
    justify-content: space-between;
  }
  .daily-progress-text { flex: 0 0 auto; }
  .daily-progress-track { flex: 0 0 6px; }
}

@media (prefers-reduced-motion: reduce) {
  .daily-progress span { transition: none; }
}
</style>

<style scoped>
.daily-workbench{display:grid;grid-template-columns:minmax(210px,.7fr) minmax(0,1.7fr);gap:36px;align-items:start;margin:16px 0 24px}.daily-visual{position:sticky;top:36px;min-height:380px}.daily-groups{min-width:0}.daily-row,.daily-row.keep{grid-template-columns:16px minmax(0,1fr) 85px 64px;padding:14px 2px;row-gap:7px}.daily-storage-note{max-width:65ch}.daily-summary{color:var(--muted)}
@container(max-width:850px){.daily-workbench{grid-template-columns:1fr;gap:10px}.daily-visual{position:static;min-height:240px;margin-bottom:12px}.daily-visual :deep(.collect-art){height:150px;margin-bottom:4px}.daily-row,.daily-row.keep{grid-template-columns:16px minmax(0,1fr) 80px 64px}}
</style>

<style scoped>
.daily-workbench{flex:1 1 0;min-height:0;grid-template-columns:minmax(250px,.85fr) minmax(0,1.65fr);gap:44px;align-items:center;margin:8px 0 12px}.daily-visual{position:static;min-height:0;align-self:center;margin:0}.daily-visual :deep(.collect-art){transform:scale(1.18);transform-origin:center;margin:16px 0 34px}.daily-visual :deep(.graphic-value){font-size:38px}.daily-list-pane{display:flex;flex-direction:column;min-width:0;min-height:0;max-height:100%;transform:none}.daily-list-toolbar{display:flex;align-items:center;justify-content:space-between;gap:16px;flex:0 0 auto;padding:0 10px 14px 0}.daily-list-toolbar h2{margin:0;font-size:15px;font-weight:600}.daily-groups{display:flex;flex:1 1 auto;flex-direction:column;justify-content:flex-start;gap:22px;min-height:0;overflow-y:auto;overscroll-behavior:contain;scrollbar-gutter:stable;padding:0 10px 24px 0}.daily-groups:focus-visible{outline:2px solid var(--accent);outline-offset:3px}.daily-groups>.daily-group{flex-shrink:0}.daily-groups .daily-group-head{position:sticky;top:0;z-index:2;background:var(--panel);margin-top:0;padding-top:10px}.daily-groups.dense .daily-row{padding-block:16px}.daily-row,.daily-row.keep{padding-block:22px;row-gap:12px}.daily-group-head{padding-bottom:14px}.daily-bar{margin-top:auto;padding-block:18px}
@container(max-width:850px){.daily-workbench{display:flex;flex-direction:column;gap:14px;align-items:stretch;overflow-y:auto;overscroll-behavior:contain}.daily-visual{flex:none;align-self:stretch;min-height:240px}.daily-visual :deep(.collect-art){transform:scale(1);margin:4px 0 12px}.daily-visual :deep(.graphic-value){font-size:30px}.daily-list-pane{height:auto;max-height:none;flex:none;transform:none}.daily-groups{flex:none;overflow:visible;gap:14px;padding-bottom:24px}.daily-row,.daily-row.keep{padding-block:16px}}
</style>

<style scoped>
.ai-provider-select{min-height:28px;padding:2px 8px;border:1px solid var(--line);border-radius:6px;background:var(--panel);color:var(--text);font-size:12px}
@media(max-height:740px){.daily-visual :deep(.collect-art){transform:none;height:150px;margin:0 0 14px}.daily-visual :deep(.graphic-value){font-size:32px}}
</style>

<style scoped>
.daily-summary{margin:4px 0 0;font-size:12px;color:var(--muted)}
.daily-workbench{align-items:stretch;margin-top:22px}.daily-visual{align-self:center}.daily-list-pane{align-self:stretch;justify-content:flex-start}
.daily-list-toolbar{padding-bottom:12px}
.daily-segment{display:inline-grid;grid-auto-flow:column;grid-auto-columns:1fr;align-self:flex-start;padding:3px;border-radius:10px;background:var(--fill,#eef1f6);margin:0 0 10px;flex-shrink:0}
.daily-segment-btn{border:0;background:transparent;color:var(--muted);font:inherit;font-size:13px;font-weight:500;padding:7px 18px;border-radius:7.5px;cursor:pointer;white-space:nowrap;transition:background-color .16s cubic-bezier(0.22,1,0.36,1),color .16s cubic-bezier(0.22,1,0.36,1),box-shadow .16s cubic-bezier(0.22,1,0.36,1)}
.daily-segment-btn:hover{color:var(--text)}
.daily-segment-btn.is-active{background:#ffffff;color:var(--text);font-weight:600;box-shadow:0 1px 3px rgba(15,23,42,.08),0 0 0 .5px rgba(15,23,42,.06)}
.daily-segment-btn:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
.daily-groups .daily-group-head{display:none}
.daily-row,.daily-row.keep{padding-block:14px;row-gap:8px}
.daily-running-tag{display:inline-flex;align-items:center;margin-left:8px;padding:1px 7px;border-radius:999px;background:#fff4e2;color:#a85d00;font-size:11px;font-weight:500;vertical-align:1px;white-space:nowrap}
@media(prefers-reduced-motion:reduce){.daily-segment-btn{transition:none}}
</style>

<style scoped>
.ignore-lead{margin:0 0 12px;font-size:12.5px;color:var(--muted);line-height:1.65}
.ignore-empty{color:var(--muted);font-size:13px}
.exclusion-row:first-of-type{border-top:0}
.exclusion-name{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;overflow-wrap:normal}
.ai-pane-saved{margin-top:0;padding-top:0;border-top:0}
.ai-pane-saved h3{display:none}
.ai-discover-bar{flex-wrap:wrap}
</style>
