<script setup>
import { ref, computed, onBeforeUnmount } from 'vue'
import TrashVoidMascot from '../components/TrashVoidMascot.vue'

const props = defineProps({
  drives: { type: Array, required: true },
  drive: { type: String, default: 'C:' }
})

const emit = defineEmits(['update:drive', 'done', 'advanced'])

const scanning = ref(false)
const progress = ref(0)
const phase = ref('')
const indeterminate = ref(false)
const errorMessage = ref('')
const activeScanId = ref(null)
const cancelling = ref(false)
const phases = [
  '正在扫描系统目录',
  '正在识别应用占用',
  '正在统计我的文件',
  '正在整理临时垃圾',
  '正在生成清理清单'
]

let timer = null

function choose(drive) {
  if (!scanning.value) emit('update:drive', drive)
}

function startEstimatedProgress() {
  if (timer) clearInterval(timer)
  timer = setInterval(() => {
    const increment = progress.value < 65 ? 1.4 : progress.value < 88 ? 0.35 : 0.08
    progress.value = Math.min(92, progress.value + increment)
    phase.value = phases[Math.min(phases.length - 2, Math.floor(progress.value / 22))]
  }, 180)
}

function startScan() {
  scanning.value = true
  progress.value = 0
  errorMessage.value = ''
  phase.value = phases[0]

  if (window.trashVoidAPI?.scanDrive) {
    indeterminate.value = false
    cancelling.value = false
    activeScanId.value = globalThis.crypto?.randomUUID?.() || `scan-${Date.now()}`
    startEstimatedProgress()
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

  // Browser preview keeps the existing demo flow when Electron APIs are unavailable.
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

const selectedDrive = computed(() => props.drives.find((d) => d.letter === props.drive))

onBeforeUnmount(() => {
  if (timer) clearInterval(timer)
})
</script>

<template>
  <main class="page scan-page">
    <header class="topbar">
      <div class="brand"><span class="brand-mark">TV</span> TrashVoid</div>
      <el-button text class="advanced-entry" @click="$emit('advanced')">进阶模式</el-button>
    </header>

    <section class="scan-body">
      <template v-if="!scanning">
        <h1>先选一个要检查的盘</h1>
        <p class="muted">不选的话，就默认看 C 盘。</p>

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
          <el-button type="primary" size="large" @click="startScan">开始扫描</el-button>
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
    <p class="muted">正在扫描 {{ drive }}，进度为估算值，完成时会跳到 100%。</p>
          <el-button @click="cancelScan">取消</el-button>
        </div>
      </template>

      <div v-if="errorMessage" class="scan-error">
        {{ errorMessage }}
        <el-button type="primary" link @click="startScan">重新扫描</el-button>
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
</style>
