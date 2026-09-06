<script setup>
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import TrashVoidMascot from '../components/TrashVoidMascot.vue'

const props = defineProps({
  drives: { type: Array, required: true },
  drive: { type: String, default: 'C:' },
  categories: { type: Array, default: () => [] },
  groups: { type: Array, default: () => [] },
  scanReady: { type: Boolean, default: false },
  stale: { type: Boolean, default: false },
  partial: { type: Boolean, default: false },
  ruleError: { type: String, default: null }
})

const emit = defineEmits(['update:drive', 'scan-done', 'cleanup', 'feature', 'settings'])

const isElectronRuntime = /Electron/i.test(navigator.userAgent)
const scanning = ref(false)
const progress = ref(0)
const phase = ref('')
const errorMessage = ref('')
const activeScanId = ref(null)
const cancelling = ref(false)
let previewTimer = null
let stopScanProgress = null

const phases = [
  '正在检查系统缓存',
  '正在识别软件占用',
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
const riskStats = computed(() => [
  { key: 'safe', label: '可放心清理', note: '一键清理会处理', ...safeStats.value },
  { key: 'caution', label: '需要确认', note: '默认不会处理', ...statsFor('caution') },
  { key: 'forbidden', label: '已保护', note: '始终保持只读', ...statsFor('forbidden') }
])

const categoryByKey = computed(() => Object.fromEntries(props.categories.map((item) => [item.key, item])))
const featureCards = computed(() => [
  {
    key: 'space',
    icon: 'PieChart',
    title: '空间分析',
    description: '大文件、重复文件和文件夹占用',
    meta: currentScanReady.value
      ? `${formatGb((categoryByKey.value.files?.sizeGb || 0) + (categoryByKey.value.junk?.sizeGb || 0))} GB 已归类`
      : '扫描后查看空间去向'
  },
  {
    key: 'software',
    icon: 'Grid',
    title: '软件整理',
    description: '把已安装和便携软件统一列出',
    meta: categoryByKey.value.apps?.count
      ? `${Number(categoryByKey.value.apps.count).toLocaleString()} 个软件`
      : '查看软件与卸载残留'
  },
  {
    key: 'recycle',
    icon: 'Delete',
    title: '回收站',
    description: '恢复内容或按保留天数清理',
    meta: '默认保留 30 天'
  },
  {
    key: 'memory',
    icon: 'Odometer',
    title: '运行内存',
    description: '定位占用较高的软件和进程',
    meta: '不做强制内存清空'
  }
])

const mascotState = computed(() => {
  if (props.ruleError || errorMessage.value) return 'protected'
  if (scanning.value) return 'scanning'
  if (currentScanReady.value) return 'ready'
  return 'idle'
})

const heroTitle = computed(() => {
  if (scanning.value) return phase.value || phases[0]
  if (props.ruleError) return '安全规则需要重新加载'
  if (props.stale) return '磁盘内容已经变化'
  if (currentScanReady.value && safeStats.value.count > 0) return `可放心清理 ${formatBytes(safeStats.value.bytes)}`
  if (currentScanReady.value) return '这次没有低风险垃圾'
  return '先扫描，再决定清理'
})

const heroDescription = computed(() => {
  if (scanning.value) return `正在检查 ${props.drive}，只读取文件信息，不会删除内容。`
  if (props.ruleError) return '未经规则确认的内容不会进入清理清单，请重新扫描。'
  if (props.stale) return '上次结果已失效，重新扫描后才能继续清理。'
  if (currentScanReady.value) {
    return '一键清理只处理低风险缓存、日志和临时文件，个人文件和需确认项不会动。'
  }
  return 'TrashVoid 会先解释空间去向，再把安全项交给你确认。'
})

const primaryLabel = computed(() => {
  if (scanning.value) return `扫描中 ${Math.round(progress.value)}%`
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

function formatGb(value) {
  return Number(value || 0).toFixed(1)
}

function primaryAction() {
  if (scanning.value) return
  if (!currentScanReady.value || safeStats.value.count === 0) {
    startScan()
    return
  }
  emit('cleanup', 'quick')
}

function startScan() {
  errorMessage.value = ''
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
  stopScanProgress = window.trashVoidAPI?.onScanProgress?.((scanProgress) => {
    if (!scanning.value || scanProgress?.scanId !== activeScanId.value) return
    progress.value = Math.max(progress.value, Number(scanProgress.progress) || 0)
    if (scanProgress.phase) phase.value = scanProgress.phase
  })
})

onBeforeUnmount(() => {
  if (previewTimer) clearInterval(previewTimer)
  stopScanProgress?.()
})
</script>

<template>
  <main class="dashboard-page">
    <header class="dashboard-header">
      <div class="dashboard-brand">
        <span class="brand-orbit"><i></i></span>
        <div>
          <strong>TrashVoid</strong>
          <span>空间清理工具</span>
        </div>
      </div>

      <div class="header-actions">
        <button class="header-button" type="button" @click="$emit('feature', 'search')">搜索软件 / 文件</button>
        <label class="drive-picker">
          <span>检查磁盘</span>
          <select :value="drive" :disabled="scanning" @change="$emit('update:drive', $event.target.value)">
            <option v-for="item in drives" :key="item.letter" :value="item.letter">
              {{ item.letter }} {{ item.label }}
            </option>
          </select>
        </label>
        <button class="header-button" type="button" @click="$emit('settings')">
          <el-icon><Setting /></el-icon>
          设置
        </button>
      </div>
    </header>

    <section class="dashboard-content">
      <article class="clean-stage">
        <div class="mascot-stage">
          <TrashVoidMascot :size="280" :state="mascotState" />
          <div v-if="scanning" class="scan-ring" :style="{ '--scan-progress': `${progress * 3.6}deg` }"></div>
        </div>

        <div class="clean-copy" aria-live="polite">
          <h1 :title="heroTitle">{{ heroTitle }}</h1>
          <p>{{ heroDescription }}</p>
        </div>

        <div v-if="scanning" class="compact-progress">
          <span :style="{ width: `${progress}%` }"></span>
        </div>

        <button class="primary-clean" type="button" :disabled="scanning" @click="primaryAction">
          {{ primaryLabel }}
        </button>
        <button v-if="scanning" class="quiet-action" type="button" @click="cancelScan">取消扫描</button>
        <button
          v-else-if="currentScanReady"
          class="quiet-action"
          type="button"
          @click="$emit('cleanup', 'details')"
        >
          查看本次清理内容
        </button>

        <div class="ai-assist">
          <el-icon><MagicStick /></el-icon>
          <span><strong>AI 解释辅助</strong> 无法确认的文件会保持谨慎，不会自动列为安全项。</span>
        </div>

        <p v-if="errorMessage" class="hero-error">{{ errorMessage }}</p>
        <p v-else-if="partial" class="hero-note">部分受保护目录未完整统计，本次只处理已核对的内容。</p>
      </article>

      <div class="feature-grid" aria-label="常用功能">
        <button
          v-for="feature in featureCards"
          :key="feature.key"
          type="button"
          class="feature-tile"
          @click="$emit('feature', feature.key)"
        >
          <span class="feature-icon"><el-icon><component :is="feature.icon" /></el-icon></span>
          <span class="feature-title">{{ feature.title }}</span>
          <span class="feature-description">{{ feature.description }}</span>
          <span class="feature-meta">{{ feature.meta }}</span>
        </button>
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

.dashboard-content {
  display: grid;
  grid-template-columns: minmax(440px, 1.03fr) minmax(440px, 0.97fr);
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
  width: 290px;
  height: 286px;
  margin-top: -8px;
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
  font-size: clamp(25px, 2.5vw, 34px);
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

.feature-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  grid-template-rows: repeat(2, minmax(0, 1fr));
  gap: 20px;
}

.feature-tile {
  display: flex;
  min-height: 0;
  flex-direction: column;
  align-items: flex-start;
  justify-content: flex-start;
  padding: 24px;
  border: 1px solid #dce5f0;
  border-radius: 18px;
  background: #fff;
  color: #17243a;
  font: inherit;
  text-align: left;
  cursor: pointer;
  box-shadow: 0 14px 34px rgba(45, 75, 109, 0.07);
  transition: border-color 0.18s ease, box-shadow 0.18s ease;
}

.feature-tile:hover {
  border-color: #8edfec;
  box-shadow: 0 18px 40px rgba(45, 75, 109, 0.12);
}

.feature-icon {
  display: grid;
  place-items: center;
  width: 46px;
  height: 46px;
  margin-bottom: auto;
  border-radius: 13px;
  background: #eef8fb;
  color: #279fbd;
  font-size: 23px;
}

.feature-title {
  margin-top: 20px;
  font-size: 18px;
  font-weight: 800;
}

.feature-description {
  margin-top: 7px;
  color: #718298;
  font-size: 12px;
  line-height: 1.55;
}

.feature-meta {
  margin-top: 14px;
  color: #3978f6;
  font-size: 12px;
  font-weight: 700;
}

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

  .feature-grid {
    min-height: 500px;
  }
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

  .feature-grid,
  .risk-strip {
    grid-template-columns: 1fr;
    grid-template-rows: none;
  }

  .feature-tile {
    min-height: 210px;
  }

  .risk-intro {
    border-right: 0;
    border-bottom: 1px solid #e4ebf3;
    padding-bottom: 9px;
  }
}

@media (prefers-reduced-motion: reduce) {
  .feature-tile,
  .compact-progress span {
    transition: none;
  }
}
</style>
