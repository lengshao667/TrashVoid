<script setup>
import { ref, computed, onMounted, onBeforeUnmount, watch } from 'vue'
import TrashVoidMascot from '../components/TrashVoidMascot.vue'
import GuideCallout from '../components/GuideCallout.vue'

const props = defineProps({
  drives: { type: Array, required: true },
  drive: { type: String, default: 'C:' },
  quickMode: { type: Boolean, default: false },
  guideActive: { type: Boolean, default: false },
  guideStep: { type: String, default: 'drive' }
})

const emit = defineEmits(['update:drive', 'done', 'advanced', 'home', 'guide-next', 'guide-exit'])

const isElectronRuntime = /Electron/i.test(navigator.userAgent)
const scanning = ref(false)
const progress = ref(0)
const phase = ref('')
const indeterminate = ref(false)
const errorMessage = ref('')
const activeScanId = ref(null)
const cancelling = ref(false)
const quickScanStarted = ref(false)
const phases = [
  '正在扫描系统目录',
  '正在识别软件占用',
  '正在统计用户文件夹',
  '正在整理临时文件',
  '正在生成清理清单'
]

let timer = null
let stopScanProgress = null

function choose(drive) {
  if (!scanning.value) {
    emit('update:drive', drive)
    if (props.guideActive && props.guideStep === 'drive') emit('guide-next', 'scan')
  }
}

function startScan() {
  if (isElectronRuntime && !window.trashVoidAPI?.scanDrive) {
    errorMessage.value = '桌面扫描接口没有加载成功，请关闭 TrashVoid 后重新打开。'
    return
  }
  if (!selectedDrive.value) {
    errorMessage.value = '没有读取到可扫描的磁盘，请关闭 TrashVoid 后重新打开。'
    return
  }
  if (props.guideActive) emit('guide-next', 'scanning')
  scanning.value = true
  progress.value = 0
  errorMessage.value = ''
  phase.value = phases[0]

  if (window.trashVoidAPI?.scanDrive) {
    indeterminate.value = false
    cancelling.value = false
    activeScanId.value = globalThis.crypto?.randomUUID?.() || `scan-${Date.now()}`
    window.trashVoidAPI.scanDrive(props.drive, activeScanId.value)
      .then((result) => {
        if (cancelling.value) return
        if (timer) clearInterval(timer)
        timer = null
        indeterminate.value = false
        progress.value = 100
        phase.value = phases[phases.length - 1]
        setTimeout(() => emit('done', result), 350)
      })
      .catch(() => {
        if (cancelling.value) return
        if (timer) clearInterval(timer)
        timer = null
        indeterminate.value = false
        scanning.value = false
        errorMessage.value = '读取这个盘时遇到权限或系统错误，请换一个盘再试。'
      })
      .finally(() => {
        activeScanId.value = null
      })
    return
  }

  // Only the ordinary browser development preview uses the demo flow.
  indeterminate.value = false
  timer = setInterval(() => {
    progress.value = Math.min(100, progress.value + Math.random() * 3.2 + 1.2)
    phase.value = phases[Math.min(phases.length - 1, Math.floor(progress.value / 22))]
    if (progress.value >= 100) {
      clearInterval(timer)
      timer = null
      setTimeout(() => emit('done'), 350)
    }
  }, 90)
}

function cancelScan() {
  if (timer) clearInterval(timer)
  timer = null
  if (activeScanId.value && window.trashVoidAPI?.cancelScan) {
    cancelling.value = true
    window.trashVoidAPI.cancelScan(activeScanId.value)
  }
  activeScanId.value = null
  scanning.value = false
  indeterminate.value = false
  progress.value = 0
}

function goHome() {
  if (scanning.value) cancelScan()
  emit('home')
}

const selectedDrive = computed(() => props.drives.find((d) => d.letter === props.drive))
const scanUnavailable = computed(() => (
  isElectronRuntime && (!window.trashVoidAPI?.scanDrive || !selectedDrive.value)
))

function startQuickScanWhenReady() {
  if (!props.quickMode || quickScanStarted.value || scanning.value || scanUnavailable.value || !selectedDrive.value) return
  quickScanStarted.value = true
  startScan()
}

watch([selectedDrive, () => props.quickMode], startQuickScanWhenReady)

onMounted(() => {
  stopScanProgress = window.trashVoidAPI?.onScanProgress?.((scanProgress) => {
    if (!scanning.value || scanProgress?.scanId !== activeScanId.value) return
    progress.value = Math.max(progress.value, Number(scanProgress.progress) || 0)
    if (scanProgress.phase) phase.value = scanProgress.phase
  })
  startQuickScanWhenReady()
})

onBeforeUnmount(() => {
  if (timer) clearInterval(timer)
  stopScanProgress?.()
})
</script>

<template>
  <main class="page scan-page">
    <header class="topbar">
      <div class="brand"><span class="brand-mark">TV</span> TrashVoid</div>
      <div class="topbar-actions">
        <el-button text class="advanced-entry" @click="$emit('advanced')">进阶模式</el-button>
        <el-button text @click="goHome">返回主页</el-button>
      </div>
    </header>

    <section class="scan-body">
      <GuideCallout
        v-if="guideActive && !scanning && guideStep === 'drive'"
        :step="1"
        title="先选择要检查的磁盘"
        description="箭头下方是磁盘卡片。不确定时保持默认 C 盘，然后点击下一步。"
        action-label="使用当前磁盘"
        @next="$emit('guide-next', 'scan')"
        @exit="$emit('guide-exit')"
      />
      <GuideCallout
        v-else-if="guideActive && !scanning && guideStep === 'scan'"
        :step="2"
        title="点击“开始扫描”"
        description="扫描期间只需要等待，进度到 100% 后会自动进入结果页。"
        @exit="$emit('guide-exit')"
      />
      <GuideCallout
        v-else-if="guideActive && scanning"
        :step="2"
        title="正在扫描，请稍等"
        description="进度会按实际完成的扫描范围更新。扫描完成后会自动继续下一步，不用重复点击。"
        @exit="$emit('guide-exit')"
      />

      <template v-if="!scanning">
        <h1>{{ quickMode ? '正在准备安全清理' : '先选一个要检查的盘' }}</h1>
        <p class="muted">
          {{ quickMode ? '只扫描规则确认的低风险缓存，不会清理个人文件或需确认内容。' : '不选的话，就默认看 C 盘。' }}
        </p>

        <div class="drive-grid">
          <button
            v-for="d in drives"
            :key="d.letter"
            class="drive-card"
            :class="{ selected: d.letter === drive }"
            @click="choose(d.letter)"
          >
            <span class="drive-letter">{{ d.letter }}</span>
            <span class="drive-label">{{ d.label }}</span>
            <span class="drive-meta">已用 {{ d.usedGb }} GB / 共 {{ d.totalGb }} GB</span>
          </button>
        </div>

        <div class="scan-actions">
          <el-button
            type="primary"
            size="large"
            :disabled="scanUnavailable"
            :class="{ 'guide-target': guideActive && guideStep === 'scan' }"
            @click="startScan"
          >
            {{ quickMode ? '开始安全扫描' : '开始扫描' }}
          </el-button>
          <span class="selected-hint">当前选择：{{ selectedDrive?.letter }} {{ selectedDrive?.label }}</span>
        </div>
      </template>

      <template v-else>
        <div class="scan-progress-panel">
          <TrashVoidMascot :size="150" eating />
          <h2>{{ phase }}</h2>
    <el-progress
      :percentage="Math.round(progress)"
      :indeterminate="indeterminate"
      :duration="2"
      :stroke-width="12"
      :show-text="!indeterminate"
    />
    <div class="scan-progress-value">{{ Math.round(progress) }}%</div>
    <p class="muted">
      {{ quickMode ? `正在整理 ${drive} 中可放心清理的低风险缓存。` : `正在扫描 ${drive}，进度按已完成的目录和清理清单实时更新。` }}
    </p>
          <el-button @click="cancelScan">取消</el-button>
        </div>
      </template>

      <div v-if="errorMessage || scanUnavailable" class="scan-error">
        {{ errorMessage || '没有读取到桌面扫描接口或可用磁盘，请关闭 TrashVoid 后重新打开。' }}
        <el-button v-if="!scanUnavailable" type="primary" link @click="startScan">重新扫描</el-button>
      </div>
    </section>
  </main>
</template>

<style scoped>
.scan-body {
  position: relative;
  z-index: 1;
  flex: 1;
  display: flex;
  flex-direction: column;
  justify-content: center;
  max-width: 860px;
  width: 100%;
  margin: 0 auto;
}

.scan-body h1 {
  font-size: 34px;
  margin: 0 0 8px;
}

.drive-grid {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  gap: 14px;
  margin-top: 28px;
}

.drive-card {
  display: flex;
  flex-direction: column;
  gap: 8px;
  align-items: flex-start;
  padding: 20px;
  background: rgba(12, 24, 48, 0.82);
  border: 1px solid var(--line);
  border-radius: 8px;
  color: var(--text);
  cursor: pointer;
  text-align: left;
  transition: border-color 0.18s ease, transform 0.18s ease;
}

.drive-card:hover {
  border-color: rgba(69, 240, 168, 0.55);
  transform: translateY(-2px);
}

.drive-card.selected {
  border-color: var(--green);
  box-shadow: 0 0 0 1px var(--green), 0 8px 26px rgba(69, 240, 168, 0.16);
}

.drive-letter {
  font-size: 28px;
  font-weight: 800;
  color: var(--green);
}

.drive-label {
  font-size: 15px;
  font-weight: 700;
}

.drive-meta {
  font-size: 13px;
  color: var(--muted);
}

.scan-actions {
  display: flex;
  align-items: center;
  gap: 18px;
  margin-top: 30px;
}

.scan-progress-panel {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 22px;
  text-align: center;
}

.scan-progress-panel h2 {
  margin: 0;
  font-size: 24px;
}

.scan-progress-panel .el-progress {
  width: 100%;
  max-width: 520px;
}

.scan-progress-panel :deep(.el-progress-bar__outer) {
  background: rgba(255, 255, 255, 0.12);
}

.scan-progress-panel :deep(.el-progress-bar__inner) {
  background: linear-gradient(90deg, var(--green), var(--blue));
  transition: width 0.2s ease;
}

.scan-progress-value {
  min-height: 22px;
  color: var(--green-soft);
  font-size: 16px;
  font-weight: 800;
}

.scan-error {
  margin-top: 20px;
  text-align: center;
  color: var(--red);
}

.guide-target {
  box-shadow: 0 0 0 4px rgba(69, 240, 168, 0.2), 0 0 26px rgba(69, 240, 168, 0.5);
  animation: guide-pulse 1.2s ease-in-out infinite;
}

@keyframes guide-pulse {
  0%, 100% { transform: scale(1); }
  50% { transform: scale(1.04); }
}
</style>
