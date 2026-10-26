<script setup>
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import TrashVoidMascot from '../components/HomeMascot.vue'
import FileInspector from '../components/FileInspector.vue'
import ScanProgress from '../components/ScanProgress.vue'
import { summarizeCleanup } from '../utils/space-summary.mjs'
import { createCleanupAnimationCounter } from '../utils/cleanup-animation.mjs'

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
  inspectionPath: { type: String, default: '' },
})

const emit = defineEmits([
  'update:drive',
  'scan-done',
  'cleanup',
  'quick-cleanup-done',
  'scan-invalid',
  'show-cleanup-result',
  'inspection-changed', 'inspection-started', 'busy-change'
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
const swallowedCount = ref(0)
const mascotVariant = ref('pearl')
const mascotStage = ref(null)
const mascotSize = ref(270)
let mascotResizeObserver
const animationCounter = createCleanupAnimationCounter()
let previewTimer = null
let stopScanProgress = null
let stopCleanupProgress = null

const phases = [
  '正在检查系统缓存',
  '正在识别应用占用',
  '正在统计文件夹',
  '正在核对安全规则',
  '正在整理清理结果'
]

const selectedDrive = computed(() => props.drives.find((entry) => entry.letter === props.drive))
const currentScanReady = computed(() => props.scanReady && !props.stale)

function statsFor(key) {
  const group = props.groups.find((entry) => entry.key === key)
  const items = group?.items || []
  return {
    count: Number(group?.totalItems ?? items.length),
    bytes: group?.totalBytes ?? items.reduce((sum, item) => sum + (Number(item.bytes) || Number(item.sizeGb || 0) * 1024 ** 3), 0)
  }
}

const safeStats = computed(() => statsFor('safe'))
const safeItems = computed(() => props.groups
  .filter((group) => group.key === 'safe')
  .flatMap((group) => group.items || []))
const cleanupPercent = computed(() => {
  if (cleanupProgress.value.total <= 0) return 0
  return Math.min(100, Math.round((cleanupProgress.value.completed / cleanupProgress.value.total) * 100))
})
const busy = computed(() => scanning.value || cleaning.value)
watch(() => cleaning.value || (!window.trashVoidAPI?.unifiedScan && scanning.value), value => emit('busy-change', value), { immediate: true })
const activePercent = computed(() => cleaning.value ? cleanupPercent.value : progress.value)
const cleanupHighlights = computed(() => summarizeCleanup(props.groups).filter(group => group.risk === 'safe').slice(0, 3))
const mascotState = computed(() => {
  if (cleaning.value) return 'cleaning'
  if (props.ruleError || errorMessage.value) return 'protected'
  if (scanning.value) return 'scanning'
  if (cleanupOutcome.value) return cleanupOutcome.value.count > 0 ? 'success' : 'protected'
  if (currentScanReady.value) return 'ready'
  return 'idle'
})

const heroTitle = computed(() => {
  if (cleaning.value) return `正在清理 ${cleanupPercent.value}%`
  if (scanning.value) return `${phase.value || phases[0]} ${Math.round(progress.value)}%`
  if (cleanupOutcome.value) {
    return cleanupOutcome.value.count > 0
      ? `已放入回收站 ${formatBytes(cleanupOutcome.value.bytes)}`
      : '这次没有移动任何文件'
  }
  if (props.ruleError) return '安全规则需要重新加载'
  if (props.stale) return '磁盘内容已经变化'
  if (currentScanReady.value && safeStats.value.count > 0) return `可放心清理 ${formatBytes(safeStats.value.bytes)}`
  if (currentScanReady.value) return '这次没有低风险垃圾'
  return '日常缓存，放心整理'
})

const heroDescription = computed(() => {
  if (props.recordSyncing && !currentScanReady.value) return '文件记录准备好后，会自动列出可清理内容。其他功能仍可使用。'
  if (cleaning.value) {
    return cleanupProgress.value.name
      ? `正在处理：${cleanupProgress.value.name}`
      : '正在逐项放入回收站，个人文件和需确认项不会动。'
  }
  if (scanning.value) return `正在检查 ${props.drive}，只读取文件信息，不会删除内容。`
  if (cleanupOutcome.value) {
    if (cleanupOutcome.value.count > 0) {
      const skipped = cleanupOutcome.value.failed > 0 ? `，另有 ${cleanupOutcome.value.failed} 项已安全跳过` : ''
      return `${cleanupOutcome.value.count} 个项目已处理${skipped}。文件仍占用回收站空间，确认不再需要后可到侧栏“回收站”处理。`
    }
    return cleanupOutcome.value.failed > 0
      ? `${cleanupOutcome.value.failed} 项正在使用或未通过安全复核，原文件均已保留。`
      : '扫描结果经过复核后，没有发现需要移动的低风险内容。'
  }
  if (props.ruleError) return '未经规则确认的内容不会进入清理清单，请重新扫描。'
  if (props.stale) return '上次结果已失效，重新扫描后才能继续清理。'
  if (currentScanReady.value) {
    return '一键清理只处理低风险缓存、日志和临时文件，个人文件和需确认项不会动。'
  }
  return props.recordsManaged ? '自动整理可清理内容。有不认识的文件，可以直接在旁边查看用途。' : '先扫描缓存和空间占用；有不认识的文件，可以直接在旁边查看用途。'
})

const primaryLabel = computed(() => {
  if (cleaning.value) return '正在清理…'
  if (props.recordSyncing && !currentScanReady.value) return '正在准备清理内容'
  if (scanning.value) return props.recordsManaged ? '正在整理清单…' : '扫描中…'
  if (cleanupOutcome.value) return props.recordsManaged ? '更新清理清单' : '再次扫描'
  if (!currentScanReady.value) return props.recordsManaged ? '查看可清理内容' : props.stale ? '重新扫描' : '开始扫描'
  if (safeStats.value.count > 0) return '一键清理'
  return props.recordsManaged ? '更新清理清单' : '再次扫描'
})

function formatBytes(bytes) {
  const value = Number(bytes) || 0
  if (value >= 1024 ** 3) return `${(value / 1024 ** 3).toFixed(2)} GB`
  if (value >= 1024 ** 2) return `${(value / 1024 ** 2).toFixed(1)} MB`
  if (value >= 1024) return `${(value / 1024).toFixed(1)} KB`
  return `${value} B`
}

function toggleMascot() {
  mascotVariant.value = mascotVariant.value === 'frog' ? 'pearl' : 'frog'
  try { localStorage.setItem('trashvoid-mascot-v1', mascotVariant.value) } catch {}
}

function primaryAction() {
  if (busy.value) return
  if (cleanupOutcome.value) {
    startScan()
    return
  }
  if (!currentScanReady.value || safeStats.value.count === 0) {
    startScan()
    return
  }
  startQuickCleanup()
}

async function startQuickCleanup() {
  if (props.indexedCleanup) { await startIndexedCleanup(); return }
  errorMessage.value = ''
  cleanupOutcome.value = null
  const items = safeItems.value
  const itemIds = [...new Set(items.map((item) => item.id).filter(Boolean))]

  if (itemIds.length === 0) {
    startScan()
    return
  }
  if (isElectronRuntime && (!window.trashVoidAPI?.cleanup || !props.scanToken)) {
    errorMessage.value = '上次扫描结果已失效，请重新扫描后再清理。'
    emit('scan-invalid')
    return
  }

  cleaning.value = true
  swallowedCount.value = animationCounter.reset()
  cleanupProgress.value = { completed: 0, total: itemIds.length, name: '' }
  try {
    let result
    if (window.trashVoidAPI?.cleanup && props.scanToken) {
      result = await window.trashVoidAPI.cleanup(props.scanToken, itemIds, false)
    } else {
      await new Promise((resolve) => setTimeout(resolve, 650))
      const bytes = items.reduce((sum, item) => sum + (Number(item.bytes) || Number(item.sizeGb || 0) * 1024 ** 3), 0)
      result = {
        status: 'done',
        bytes,
        count: items.length,
        failed: 0,
        results: items.map((item) => ({
          id: item.id,
          name: item.name,
          path: item.path,
          status: 'trashed',
          count: 1,
          bytes: Number(item.bytes) || Number(item.sizeGb || 0) * 1024 ** 3
        }))
      }
    }

    if (result.status === 'expired') {
      errorMessage.value = '这份扫描结果已经过期，请重新扫描后再清理。'
      emit('scan-invalid')
      return
    }
    if (result.status === 'error' && !result.results?.length) {
      errorMessage.value = result.message || '清理没有完成，请稍后再试。'
      return
    }

    for (const item of result.results || []) animationCounter.record(item)
    swallowedCount.value = animationCounter.reconcile(result.count)
    cleanupProgress.value = {
      completed: itemIds.length,
      total: itemIds.length,
      name: ''
    }
    cleanupOutcome.value = {
      bytes: Number(result.bytes) || 0,
      count: Number(result.count) || 0,
      failed: Number(result.failed) || 0,
      results: Array.isArray(result.results) ? result.results : [],
      restoreToken: result.restoreToken || null,
      restoreCount: Number(result.restoreCount) || 0
    }
    emit('quick-cleanup-done', cleanupOutcome.value)
  } catch {
    errorMessage.value = '清理没有完成，请检查回收站权限后再试。'
  } finally {
    cleaning.value = false
  }
}

// One click now cleans the low-risk groups directly. The manual route ("查看与选择清理内容")
// still opens the cleanup list, so nothing is lost for people who want to adjust first.
async function startIndexedCleanup() {
  const indexed = props.indexedCleanup
  const safeGroups = (indexed?.summary?.groups || []).filter(group => group.risk === 'safe' && Number(group.count) > 0)
  if (!indexed?.token || !safeGroups.length) { emit('cleanup', 'details'); return }
  if (isElectronRuntime && !window.trashVoidAPI?.cleanupIndexed) {
    errorMessage.value = '上次扫描结果已失效，请重新扫描后再清理。'
    emit('scan-invalid')
    return
  }
  errorMessage.value = ''
  cleanupOutcome.value = null
  cleaning.value = true
  swallowedCount.value = animationCounter.reset()
  const total = safeGroups.reduce((sum, group) => sum + (Number(group.selectedCount) || Number(group.count) || 0), 0)
  cleanupProgress.value = { completed: 0, total, name: '' }
  try {
    const result = await window.trashVoidAPI.cleanupIndexed(indexed.token, { groups: safeGroups.map(group => group.key), included: [], excluded: [] }, false)
    for (const item of result.results || []) animationCounter.record(item)
    swallowedCount.value = animationCounter.reconcile(result.count)
    cleanupProgress.value = { completed: total, total, name: '' }
    // Stay on the cleaning page: the hero copy and the "查看清理结果" link take over.
    cleanupOutcome.value = {
      bytes: Number(result.bytes) || 0,
      count: Number(result.count) || 0,
      failed: Number(result.failed) || 0,
      results: Array.isArray(result.results) ? result.results : [],
      restoreToken: result.restoreToken || null,
      restoreCount: Number(result.restoreCount) || 0
    }
    emit('quick-cleanup-done', cleanupOutcome.value)
  } catch (failure) {
    errorMessage.value = failure?.message || '清理没有完成，请稍后重试。'
  } finally {
    cleaning.value = false
  }
}

function startScan({ reuseIndex = false } = {}) {
  if (scanning.value) return
  const scannedDrive = props.drive
  errorMessage.value = ''
  cleanupOutcome.value = null
  swallowedCount.value = animationCounter.reset()
  if (!selectedDrive.value) {
    errorMessage.value = '没有读取到可扫描的磁盘，请重新打开 TrashVoid。'
    return
  }
  if (isElectronRuntime && !window.trashVoidAPI?.scanDrive) {
    errorMessage.value = '桌面扫描接口没有加载成功，请重新打开 TrashVoid。'
    return
  }

  scanning.value = true
  cancelling.value = false
  progress.value = 0
  phase.value = phases[0]

  if (window.trashVoidAPI?.scanDrive) {
    activeScanId.value = globalThis.crypto?.randomUUID?.() || `scan-${Date.now()}`
    window.trashVoidAPI.scanDrive(props.drive, activeScanId.value, !reuseIndex)
      .then((result) => {
        if (cancelling.value || scannedDrive !== props.drive) return
        progress.value = 100
        phase.value = phases[phases.length - 1]
        setTimeout(() => emit('scan-done', result), 260)
      })
      .catch(() => {
        if (!cancelling.value) errorMessage.value = '扫描没有完成，请检查磁盘权限后重试。'
      })
      .finally(() => {
        activeScanId.value = null
        scanning.value = false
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
  if (previewTimer) clearInterval(previewTimer)
  previewTimer = null
  cancelling.value = true
  if (activeScanId.value) window.trashVoidAPI?.cancelScan?.(activeScanId.value)
  activeScanId.value = null
  scanning.value = false
  progress.value = 0
  phase.value = ''
}

onMounted(() => {
  mascotResizeObserver = new ResizeObserver(entries => {
    mascotSize.value = Math.round(entries[0].contentRect.width)
  })
  mascotResizeObserver.observe(mascotStage.value)
  try {
    if (localStorage.getItem('trashvoid-mascot-v1') === 'frog') mascotVariant.value = 'frog'
  } catch {}
  stopScanProgress = window.trashVoidAPI?.onScanProgress?.((scanProgress) => {
    if (!scanning.value || scanProgress?.scanId !== activeScanId.value) return
    progress.value = Math.max(progress.value, Number(scanProgress.progress) || 0)
    if (scanProgress.phase) phase.value = scanProgress.phase
  })
  stopCleanupProgress = window.trashVoidAPI?.onCleanupProgress?.((nextProgress) => {
    if (!cleaning.value) return
    swallowedCount.value = animationCounter.record(nextProgress)
    cleanupProgress.value = {
      completed: Number(nextProgress?.completed) || 0,
      total: Number(nextProgress?.total) || safeItems.value.length,
      name: String(nextProgress?.name || '')
    }
  })
})

onBeforeUnmount(() => {
  mascotResizeObserver?.disconnect()
  if (previewTimer) clearInterval(previewTimer)
  stopScanProgress?.()
  stopCleanupProgress?.()
})

watch(() => props.drive, () => {
  cleanupOutcome.value = null
  errorMessage.value = ''
})
</script>

<template>
  <main class="dashboard-page workspace-page">
    <header class="dashboard-heading workspace-heading"><h1>日常清理</h1></header>
    <section class="dashboard-content">
      <article class="clean-stage" :aria-busy="busy">
        <div class="clean-overview">
        <div ref="mascotStage" class="mascot-stage">
          <TrashVoidMascot :size="mascotSize" :state="mascotState" :swallow-count="swallowedCount" :variant="mascotVariant" />
          <button class="mascot-swap" type="button" :disabled="busy" @click="toggleMascot">
            {{ mascotVariant === 'frog' ? '换回原小人' : '换成青蛙' }}
          </button>
        </div>

        <div class="clean-copy" aria-live="polite">
          <h2 :title="heroTitle">{{ heroTitle }}</h2>
          <p>{{ heroDescription }}</p>
        </div>

        <ScanProgress v-if="busy" class="compact-progress" :percentage="activePercent" />
        </div>

        <div class="clean-actions">
        <button data-guide="scan" class="primary-clean" type="button" :disabled="busy || recordSyncing && !currentScanReady" @click="primaryAction">
          {{ primaryLabel }}
        </button>
        <button v-if="scanning" class="quiet-action" type="button" @click="cancelScan">取消扫描</button>
        <button v-else-if="cleanupOutcome?.results?.length" class="quiet-action" type="button" @click="$emit('show-cleanup-result')">
          查看清理结果
        </button>
        <button
          v-else-if="currentScanReady && !cleaning"
          class="quiet-action"
          type="button"
          @click="$emit('cleanup', 'details')"
        >
          查看与选择清理内容
        </button>

        <div v-if="currentScanReady && !busy" class="cleanup-preview">
          <p class="preview-title">这次会整理什么</p>
          <div v-for="entry in cleanupHighlights" :key="entry.key">
            <strong>{{ entry.name }} <span>{{ formatBytes(entry.bytes) }}</span></strong>
            <p>{{ entry.summary }}</p>
          </div>
          <p v-if="!cleanupHighlights.length">没有需要一键清理的低风险内容。</p>
        </div>

        <p v-if="errorMessage" class="hero-error">{{ errorMessage }}</p>
        <p v-else-if="partial" class="hero-note">部分受保护文件夹没能统计完成，这次只处理已确认的内容。</p>
        </div>
      </article>

      <div class="home-workbench">
        <FileInspector :disabled="busy" :initial-path="inspectionPath" @changed="$emit('inspection-changed')" @started="$emit('inspection-started')" />
      </div>
    </section>
  </main>
</template>

<style scoped>
.dashboard-page {
  background: var(--bg);
  container-type: inline-size;
}

.dashboard-content {
  position: relative;
  display: grid;
  flex: 1;
  width: 100%;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 28px;
  align-items: stretch;
  margin: 0 auto;
}

.dashboard-content::before {
  content: '';
  position: absolute;
  top: 16px;
  bottom: 16px;
  left: 50%;
  width: 1px;
  transform: translateX(-50%);
  background: var(--line);
  pointer-events: none;
}

.clean-stage {
  position: relative;
  display: flex;
  flex-direction: column;
  justify-content: center;
  min-width: 0;
  padding: 0 28px;
  border: 0;
  background: transparent;
  box-shadow: none;
  text-align: center;
}

.clean-overview {
  display: flex;
  flex: 0 0 auto;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  padding: 0;
}

.clean-actions {
  display: flex;
  flex-direction: column;
  align-items: center;
  width: 100%;
  padding-top: 20px;
}

.mascot-stage {
  position: relative;
  display: grid;
  place-items: center;
  width: clamp(200px, 30dvh, 300px);
  max-width: 100%;
  padding-bottom: 28px;
  margin-top: 0;
}

.mascot-swap {
  position: absolute;
  right: 0;
  bottom: 0;
  padding: 5px 9px;
  border: 1px solid var(--line);
  border-radius: 4px;
  background: rgba(255, 255, 255, 0.9);
  color: var(--muted);
  font: inherit;
  font-size: 11px;
  cursor: pointer;
}

.mascot-swap:hover:not(:disabled) {
  border-color: var(--accent);
  color: var(--accent);
}

.mascot-swap:disabled {
  cursor: default;
  opacity: 0.55;
}

.clean-copy {
  display: flex;
  width: 100%;
  margin-top: 16px;
  min-width: 0;
  flex: 0 0 auto;
  flex-direction: column;
  align-items: center;
}

.clean-copy h2 {
  width: 100%;
  margin: 0 0 8px;
  overflow: hidden;
  color: var(--text);
  font-size: 22px;
  line-height: 1.5;
  letter-spacing: 0;
  overflow-wrap: anywhere;
}

.clean-copy p {
  max-width: 520px;
  margin: 0;
  color: var(--muted);
  font-size: 12px;
  line-height: 1.65;
}

.compact-progress {
  width: min(390px, 86%);
  height: 5px;
  margin-top: 15px;
  margin-bottom: 0;
  overflow: hidden;
  border-radius: 999px;
  background: #e7eef6;
}

.compact-progress span {
  display: block;
  height: 100%;
  border-radius: inherit;
  background: var(--accent);
  transition: width 0.2s ease;
}

.primary-clean {
  min-width: 180px;
  min-height: 42px;
  margin-top: 0;
  padding: 0 28px;
  border: 0;
  border-radius: 5px;
  background: var(--accent);
  color: #fff;
  font: inherit;
  font-size: 13px;
  font-weight: 600;
  cursor: pointer;
  box-shadow: none;
}

.primary-clean:hover:not(:disabled) {
  background: var(--accent-hover);
}

.primary-clean:disabled {
  cursor: default;
  opacity: 0.75;
}

.quiet-action {
  margin-top: 8px;
  padding: 5px 8px;
  border: 0;
  background: transparent;
  color: #3978f6;
  font: inherit;
  font-size: 12px;
  cursor: pointer;
}

.ai-assist {
  display: flex;
  align-items: center;
  gap: 8px;
  max-width: 500px;
  margin-top: 13px;
  color: #718298;
  font-size: 11px;
  line-height: 1.5;
}

.ai-assist .el-icon,
.ai-assist strong {
  color: #3978f6;
}

.hero-error,
.hero-note {
  margin: 8px 0 0;
  font-size: 11px;
}

.hero-error { color: #d64f60; }
.hero-note { color: #a97620; }

.home-workbench{display:flex;min-width:0}
.home-workbench :deep(.file-inspector){flex:1;display:flex;flex-direction:column;padding:28px;border:0;border-radius:0;background:transparent}
.home-workbench :deep(.inspector-entry){margin-top:clamp(48px,calc(24dvh - 90px),180px);transition:margin-top .18s ease}
.home-workbench :deep(.is-active .inspector-entry){margin-top:0}
.home-workbench :deep(.inspector-heading h2){font-size:22px;line-height:1.5}
.home-workbench :deep(.inspector-hint){margin:18px 0 0;padding:0;border:0}
.cleanup-preview{width:100%;text-align:left;margin-top:18px}.preview-title{margin:0 0 8px;font-size:12px;font-weight:600;color:var(--muted)}.cleanup-preview>div{padding:11px 0;border-top:1px solid var(--line)}.cleanup-preview strong{display:flex;justify-content:space-between;gap:10px;font-size:12px}.cleanup-preview span{white-space:nowrap;color:var(--text)}.cleanup-preview p:not(.preview-title){font-size:11px;line-height:1.6;margin:5px 0;color:var(--muted)}

button:focus-visible,
select:focus-visible {
  outline: 3px solid rgba(57, 120, 246, 0.3);
  outline-offset: 2px;
}

@container (max-width: 760px) {
  .dashboard-content {
    gap: 16px;
  }

  .clean-stage {
    padding-inline: 18px;
  }

  .primary-clean { width: min(180px, 100%); min-width: 0; }
  .home-workbench :deep(.file-inspector) { padding: 18px; }

}

@container (max-width:560px){.dashboard-content{gap:12px}.clean-stage{padding-inline:14px}.clean-copy h2{font-size:18px}.home-workbench :deep(.file-inspector){padding:14px}.primary-clean{padding-inline:10px}}

@media (max-height: 800px) {
  .clean-stage { padding-inline: 16px; }
  .clean-copy { margin-top: 8px; }
  .clean-actions { padding-top: 14px; }
  .quiet-action { margin-top: 4px; }
  .cleanup-preview { margin-top: 6px; }
  .cleanup-preview > div { padding-block: 4px; }
}

@media (prefers-reduced-motion: reduce) {
  .compact-progress span {
    transition: none;
  }
  .home-workbench :deep(.inspector-entry) { transition: none; }
}
</style>
