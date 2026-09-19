<script setup>
import { computed, h, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import TrashVoidMascot from '../components/HomeMascot.vue'
import FileInspector from '../components/FileInspector.vue'
import { spaceItems, summarizeCleanup } from '../utils/space-summary.mjs'
import { createCleanupAnimationCounter } from '../utils/cleanup-animation.mjs'

const props = defineProps({
  drives: { type: Array, required: true },
  drive: { type: String, default: 'C:' },
  categories: { type: Array, default: () => [] },
  groups: { type: Array, default: () => [] },
  scanReady: { type: Boolean, default: false },
  stale: { type: Boolean, default: false },
  partial: { type: Boolean, default: false },
  ruleError: { type: String, default: null },
  scanToken: { type: String, default: null },
  inspectionPath: { type: String, default: '' },
  capacitySnapshot: { type: Object, default: null }
})

const emit = defineEmits([
  'update:drive',
  'scan-done',
  'cleanup',
  'quick-cleanup-done',
  'scan-invalid',
  'show-cleanup-result',
  'feature',
  'settings', 'inspection-changed', 'inspection-started'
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
    bytes: items.reduce((sum, item) => sum + (Number(item.bytes) || Number(item.sizeGb || 0) * 1024 ** 3), 0)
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
const activePercent = computed(() => cleaning.value ? cleanupPercent.value : progress.value)
const riskStats = computed(() => [
  { key: 'safe', label: '可放心清理', note: '一键清理会处理', ...safeStats.value },
  { key: 'caution', label: '需要确认', note: '默认不会处理', ...statsFor('caution') },
  { key: 'forbidden', label: '已保护', note: '始终保持只读', ...statsFor('forbidden') }
])

const spaceReady = computed(() => currentScanReady.value || Boolean(props.capacitySnapshot))
const spaceHighlights = computed(() => props.capacitySnapshot
  ? props.capacitySnapshot.roots.slice(0, 3).map(item => ({ ...item, id: item.path, sizePartial: item.unreadable > 0 || props.capacitySnapshot.cancelled }))
  : spaceItems(props.categories).slice(0, 3))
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
  if (scanning.value) return phase.value || phases[0]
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
  if (cleaning.value) {
    return cleanupProgress.value.name
      ? `正在处理：${cleanupProgress.value.name}`
      : '正在逐项放入回收站，个人文件和需确认项不会动。'
  }
  if (scanning.value) return `正在检查 ${props.drive}，只读取文件信息，不会删除内容。`
  if (cleanupOutcome.value) {
    if (cleanupOutcome.value.count > 0) {
      const skipped = cleanupOutcome.value.failed > 0 ? `，另有 ${cleanupOutcome.value.failed} 项已安全跳过` : ''
      return `${cleanupOutcome.value.count} 个项目已处理${skipped}，需要时仍可从回收站恢复。`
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
  return '先扫描缓存和空间占用；有不认识的文件，可以直接在旁边查看用途。'
})

const primaryLabel = computed(() => {
  if (cleaning.value) return `正在清理 ${cleanupPercent.value}%`
  if (scanning.value) return `扫描中 ${Math.round(progress.value)}%`
  if (cleanupOutcome.value) return '再次扫描'
  if (!currentScanReady.value) return props.stale ? '重新扫描' : '开始扫描'
  if (safeStats.value.count > 0) return `一键清理 ${formatBytes(safeStats.value.bytes)}`
  return '再次扫描'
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

const cacheGuides = {
  微信: {
    title: '微信清理指引',
    text: '请点击微信左下角的“三横线”菜单，打开“设置”，找到“文件管理”或“存储空间”里的缓存清理入口。',
    caution: '这里只建议清理明确标记的缓存和临时文件，不要删除聊天记录、未备份的图片视频或 WeChat Files 文件。'
  },
  QQ: {
    title: 'QQ 清理指引',
    text: '请点击 QQ 左下角的主菜单（三横线），打开“设置”，找到“文件管理”或“存储空间”里的缓存清理入口。',
    caution: '只清理缓存、临时文件和日志；不要勾选聊天记录，也不要删除自定义保存路径中的重要文件。'
  }
}

async function openQuickCacheApp(name) {
  try {
    const result = await window.trashVoidAPI?.openApplicationByName?.(name, { open: false })
    if (result?.status === 'ready') {
      const guide = cacheGuides[name] || cacheGuides.微信
      await ElMessageBox.alert(
        h('div', { style: 'line-height: 1.7;' }, [
          h('p', { style: 'margin: 0 0 12px;' }, `点击“知道了”后将打开${result.name || name}。`),
          h('p', { style: 'margin: 0 0 12px;' }, guide.text),
          h('p', { style: 'margin: 0; color: #d93025; font-weight: 600;' }, [
            h('span', '注意：'),
            h('span', { style: 'font-weight: 400;' }, guide.caution)
          ])
        ]),
        guide.title,
        {
          type: 'success',
          confirmButtonText: '知道了',
          closeOnClickModal: false,
          closeOnPressEscape: false,
          showClose: false
        }
      )
      const opened = await window.trashVoidAPI?.openApplicationByName?.(name, { open: true })
      if (opened?.status !== 'opened') ElMessage.error(`无法打开${name}，请手动启动应用。`)
    } else {
      ElMessage.warning(`没有找到${name}，请先确认应用已经安装。`)
    }
  } catch {
    ElMessage.error(`无法打开${name}，请手动启动应用。`)
  }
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
  errorMessage.value = ''
  cleanupOutcome.value = null
  const items = safeItems.value
  const itemIds = [...new Set(items.map((item) => item.id).filter(Boolean))]

  if (itemIds.length === 0) {
    startScan()
    return
  }
  if (isElectronRuntime && (!window.trashVoidAPI?.cleanup || !props.scanToken)) {
    errorMessage.value = '清理凭证已经失效，请重新扫描后再试。'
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

function startScan() {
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
    window.trashVoidAPI.scanDrive(props.drive, activeScanId.value)
      .then((result) => {
        if (cancelling.value) return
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
  <main class="dashboard-page">
    <header class="dashboard-header">
      <div class="dashboard-brand">
        <span class="brand-orbit"><i></i></span>
        <div>
          <strong>TrashVoid</strong>
          <span>看懂文件，再整理空间</span>
        </div>
      </div>

      <div class="header-actions">
        <button class="header-button" type="button" :disabled="busy" @click="$emit('feature', 'recycle')">回收站</button>
        <span class="quick-cache-actions" data-guide="cache">
          <button class="header-button" type="button" :disabled="busy" @click="openQuickCacheApp('微信')">微信清理</button>
          <button class="header-button" type="button" :disabled="busy" @click="openQuickCacheApp('QQ')">QQ 清理</button>
        </span>
        <button data-guide="search" class="header-button" type="button" :disabled="busy" @click="$emit('feature', 'search')">搜索应用 / 文件</button>
        <label class="drive-picker" data-guide="drive">
          <span>检查磁盘</span>
          <select :value="drive" :disabled="busy" @change="$emit('update:drive', $event.target.value)">
            <option v-for="item in drives" :key="item.letter" :value="item.letter">
              {{ item.letter }} {{ item.label }}
            </option>
          </select>
        </label>
        <el-dropdown :disabled="busy" @command="$emit('feature', $event)">
          <button data-guide="more" class="header-button" type="button" :disabled="busy">更多工具</button>
          <template #dropdown><el-dropdown-menu>
            <el-dropdown-item command="memory">运行内存</el-dropdown-item>
            <el-dropdown-item command="settings">设置与定期清理</el-dropdown-item>
          </el-dropdown-menu></template>
        </el-dropdown>
        <button class="header-button settings-entry" type="button" :disabled="busy" @click="$emit('settings')">
          <el-icon><Setting /></el-icon>
          设置
        </button>
      </div>
    </header>

    <section class="dashboard-content">
      <article class="clean-stage" :aria-busy="busy">
        <div class="mascot-stage">
          <TrashVoidMascot :size="220" :state="mascotState" :swallow-count="swallowedCount" :variant="mascotVariant" />
          <div v-if="scanning" class="scan-ring" :style="{ '--scan-progress': `${progress * 3.6}deg` }"></div>
          <button class="mascot-swap" type="button" :disabled="busy" @click="toggleMascot">
            {{ mascotVariant === 'frog' ? '换回原小人' : '换成青蛙' }}
          </button>
        </div>

        <div class="clean-copy" aria-live="polite">
          <h1 :title="heroTitle">{{ heroTitle }}</h1>
          <p>{{ heroDescription }}</p>
        </div>

        <div v-if="busy" class="compact-progress">
          <span :style="{ width: `${activePercent}%` }"></span>
        </div>

        <button data-guide="scan" class="primary-clean" type="button" :disabled="busy" @click="primaryAction">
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
        <p v-else-if="partial" class="hero-note">部分受保护目录未完整统计，本次只处理已核对的内容。</p>
      </article>

      <div class="home-workbench">
        <FileInspector :disabled="busy" :initial-path="inspectionPath" @changed="$emit('inspection-changed')" @started="$emit('inspection-started')" />
      <div class="space-preview" data-guide="space" aria-label="空间去向">
        <button
          type="button"
          class="combined-space-entry"
          :disabled="busy"
          @click="$emit('feature', 'space')"
        >
          <span><strong>查看空间与应用</strong><small>查看磁盘占用、应用大小和用途，需要时进入应用管理</small></span>
          <b>{{ spaceReady ? '打开管理' : '开始查看' }} <i aria-hidden="true">→</i></b>
        </button>
        <div v-if="spaceReady" class="space-highlights">
          <button v-for="item in spaceHighlights" :key="item.id" type="button" :disabled="busy" @click="$emit('feature', 'space')">
            <span><strong>{{ item.name }}</strong><small>{{ item.summary }}</small></span><b>{{ item.sizeScope === 'executable-only' ? '仅启动文件 ' : item.sizePartial ? '至少 ' : '' }}{{ formatBytes(item.bytes) }}</b>
          </button>
        </div>
        <p v-else class="space-empty-note">扫描后，这里会告诉你哪些内容占空间最多，以及它们的作用。</p>
      </div>
      </div>
    </section>

    <footer class="risk-strip">
      <div class="risk-intro">
        <strong>清理边界</strong>
        <span>{{ scanReady ? '本次扫描已按风险分组' : '扫描后显示可处理范围' }}</span>
      </div>
      <div v-for="item in riskStats" :key="item.key" class="risk-item" :class="item.key">
        <i></i>
        <span>
          <strong>{{ item.label }}</strong>
          <small>{{ scanReady ? `${formatBytes(item.bytes)}，${item.count} 项` : item.note }}</small>
        </span>
      </div>
    </footer>
  </main>
</template>

<style scoped>
.dashboard-page {
  min-height: 100vh;
  padding: 0 32px 24px;
  color: #17243a;
  background:
    radial-gradient(circle at 24% 44%, rgba(106, 218, 255, 0.13), transparent 27%),
    #f3f7fc;
}

.dashboard-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  min-height: 72px;
  max-width: 1180px;
  margin: 0 auto;
}

.dashboard-brand {
  display: flex;
  align-items: center;
  gap: 11px;
}

.dashboard-brand > div {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.dashboard-brand strong {
  font-family: "Segoe UI Variable", "Microsoft YaHei UI", sans-serif;
  font-size: 19px;
  letter-spacing: -0.3px;
}

.dashboard-brand span {
  color: #75869a;
  font-size: 11px;
}

.brand-orbit {
  position: relative;
  width: 38px;
  height: 38px;
  border: 2px solid #34c9e9;
  border-radius: 50%;
  background: #fff;
  box-shadow: 0 8px 20px rgba(47, 123, 176, 0.13);
}

.brand-orbit::before,
.brand-orbit::after,
.brand-orbit i {
  content: "";
  position: absolute;
  border-radius: 50%;
}

.brand-orbit::before {
  inset: 9px;
  background: #11233c;
}

.brand-orbit::after {
  inset: 14px;
  background: #020810;
}

.brand-orbit i {
  width: 6px;
  height: 6px;
  top: 4px;
  right: 2px;
  background: #2ed6a1;
}

.header-actions,
.drive-picker {
  display: flex;
  align-items: center;
  gap: 10px;
}

.quick-cache-actions {
  display: inline-flex;
  align-items: center;
  gap: 10px;
}

.drive-picker {
  color: #75869a;
  font-size: 12px;
}

.drive-picker select,
.header-button {
  height: 38px;
  border: 1px solid #dce5f0;
  border-radius: 10px;
  background: #fff;
  color: #24344c;
  font: inherit;
}

.drive-picker select {
  min-width: 140px;
  padding: 0 32px 0 12px;
}

.header-button {
  display: flex;
  align-items: center;
  gap: 7px;
  padding: 0 14px;
  cursor: pointer;
}

.header-button:disabled {
  cursor: default;
  opacity: 0.58;
}

.dashboard-content {
  display: grid;
  grid-template-columns: minmax(310px, 0.8fr) minmax(440px, 1.2fr);
  gap: 20px;
  max-width: 1180px;
  min-height: 520px;
  margin: 8px auto 18px;
}

.clean-stage {
  position: relative;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  overflow: hidden;
  padding: 20px 38px 24px;
  border: 1px solid #d9e7f3;
  border-radius: 22px;
  background: rgba(255, 255, 255, 0.92);
  box-shadow: 0 22px 50px rgba(40, 78, 116, 0.1);
  text-align: center;
}

.mascot-stage {
  position: relative;
  display: grid;
  place-items: center;
  width: 260px;
  max-width: 100%;
  height: 250px;
  margin-top: -8px;
}

.mascot-swap {
  position: absolute;
  right: 0;
  bottom: -4px;
  padding: 5px 9px;
  border: 1px solid #cbe1ec;
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.9);
  color: #287b86;
  font: inherit;
  font-size: 11px;
  cursor: pointer;
}

.mascot-swap:hover:not(:disabled) {
  border-color: #58cbb9;
  color: #126d69;
}

.mascot-swap:disabled {
  cursor: default;
  opacity: 0.55;
}

.scan-ring {
  position: absolute;
  inset: 25px 30px;
  border-radius: 50%;
  background: conic-gradient(#2ed6a1 var(--scan-progress), #e7eef6 0);
  mask: radial-gradient(circle, transparent 69%, #000 70%);
  opacity: 0.9;
}

.clean-copy {
  display: flex;
  width: 100%;
  height: 96px;
  min-width: 0;
  flex: 0 0 96px;
  flex-direction: column;
  align-items: center;
}

.clean-copy h1 {
  width: 100%;
  margin: 3px 0 8px;
  overflow: hidden;
  color: #17243a;
  font-size: clamp(22px, 2.1vw, 28px);
  line-height: 1.16;
  letter-spacing: -1px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.clean-copy p {
  display: -webkit-box;
  max-width: 520px;
  margin: 0;
  overflow: hidden;
  color: #708196;
  font-size: 13px;
  line-height: 1.65;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
}

.compact-progress {
  width: min(390px, 86%);
  height: 5px;
  margin-top: 15px;
  overflow: hidden;
  border-radius: 999px;
  background: #e7eef6;
}

.compact-progress span {
  display: block;
  height: 100%;
  border-radius: inherit;
  background: linear-gradient(90deg, #2ed6a1, #39bfe8);
  transition: width 0.2s ease;
}

.primary-clean {
  min-width: 250px;
  min-height: 52px;
  margin-top: 16px;
  padding: 0 28px;
  border: 0;
  border-radius: 13px;
  background: #2ed6a1;
  color: #0b3b35;
  font: inherit;
  font-size: 16px;
  font-weight: 800;
  cursor: pointer;
  box-shadow: 0 13px 28px rgba(46, 214, 161, 0.24);
}

.primary-clean:hover:not(:disabled) {
  background: #41e1af;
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

.home-workbench{display:flex;flex-direction:column;gap:18px;min-width:0}
.space-preview{padding:22px 25px;border:1px solid #dce5f0;border-radius:18px;background:#fff;flex:1}
.combined-space-entry{display:flex;align-items:center;justify-content:space-between;gap:18px;width:100%;padding:16px 18px;border:1px solid #19bd92;border-radius:12px;background:#25d6a8;color:#07382e;text-align:left;cursor:pointer;font:inherit;box-shadow:0 9px 22px rgba(28,190,148,.2);transition:transform .18s ease,box-shadow .18s ease}
.combined-space-entry:hover{transform:translateY(-1px);box-shadow:0 12px 27px rgba(28,190,148,.26)}.combined-space-entry:disabled{cursor:not-allowed;opacity:.62;transform:none}.combined-space-entry strong{display:block;font-size:19px}.combined-space-entry small{display:block;margin-top:5px;color:#176655;font-size:12px;line-height:1.5}.combined-space-entry b{white-space:nowrap;font-size:13px}.combined-space-entry i{margin-left:5px;font-style:normal;font-size:17px}
.space-highlights{margin-top:14px}.space-highlights button{display:flex;width:100%;align-items:center;gap:20px;justify-content:space-between;padding:13px 0;background:none;border:0;border-top:1px solid #e4edf4;text-align:left;color:#17243a;cursor:pointer;font:inherit}.space-highlights button>span{min-width:0}.space-highlights strong{display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:14px}.space-highlights small{display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;color:#63758b;font-size:12px;margin-top:4px;line-height:1.6}.space-highlights b{white-space:nowrap;font-size:13px}.space-empty-note{color:#63758b;font-size:13px;line-height:1.7;margin:24px 0}
.cleanup-preview{width:100%;text-align:left;margin-top:18px}.preview-title{font-size:12px;font-weight:700;color:#63758b}.cleanup-preview>div{padding:11px 0;border-top:1px solid #e4edf4}.cleanup-preview strong{display:flex;justify-content:space-between;gap:10px;font-size:12px}.cleanup-preview span{white-space:nowrap;color:#28705b}.cleanup-preview p:not(.preview-title){font-size:11px;line-height:1.6;margin:5px 0;color:#63758b}
.settings-entry{display:none}

.risk-strip {
  display: grid;
  grid-template-columns: 1.2fr repeat(3, 1fr);
  gap: 12px;
  max-width: 1180px;
  margin: 0 auto;
  padding: 14px 18px;
  border: 1px solid #dce5f0;
  border-radius: 15px;
  background: rgba(255, 255, 255, 0.9);
}

.risk-intro,
.risk-item,
.risk-item span {
  display: flex;
}

.risk-intro,
.risk-item span {
  flex-direction: column;
}

.risk-intro {
  justify-content: center;
  gap: 3px;
  padding-right: 12px;
  border-right: 1px solid #e4ebf3;
}

.risk-intro strong,
.risk-item strong {
  font-size: 12px;
}

.risk-intro span,
.risk-item small {
  color: #7b8a9d;
  font-size: 10px;
}

.risk-item {
  align-items: center;
  gap: 9px;
  padding: 3px 8px;
}

.risk-item i {
  width: 9px;
  height: 9px;
  flex-shrink: 0;
  border-radius: 50%;
  background: #aeb9c7;
}

.risk-item.safe i { background: #2ed6a1; }
.risk-item.caution i { background: #f2a93b; }
.risk-item.forbidden i { background: #e85c6a; }

button:focus-visible,
select:focus-visible {
  outline: 3px solid rgba(57, 120, 246, 0.3);
  outline-offset: 2px;
}

@media (max-width: 980px) {
  .dashboard-content {
    grid-template-columns: 1fr;
  }

  .clean-stage {
    min-height: 540px;
  }

  .header-actions { flex-wrap:wrap; justify-content:flex-end; }
}

@media (max-width: 650px) {
  .dashboard-page {
    padding: 0 16px 20px;
  }

  .dashboard-header,
  .header-actions {
    align-items: flex-start;
  }

  .dashboard-header {
    gap: 16px;
    padding: 13px 0;
  }

  .header-actions {
    flex-direction: column;
  }

  .drive-picker > span {
    display: none;
  }

  .dashboard-content {
    grid-template-columns: 1fr;
  }

  .clean-stage {
    min-height: 520px;
    padding-inline: 18px;
  }

  .mascot-stage {
    width: 280px;
  }

  .risk-strip {
    grid-template-columns: 1fr;
    grid-template-rows: none;
  }


  .risk-intro {
    border-right: 0;
    border-bottom: 1px solid #e4ebf3;
    padding-bottom: 9px;
  }
}

@media (prefers-reduced-motion: reduce) {
  .combined-space-entry,
  .compact-progress span {
    transition: none;
  }
}
</style>
