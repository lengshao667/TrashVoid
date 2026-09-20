<script setup>
import { nextTick, onBeforeUnmount, onMounted, ref } from 'vue'
import DashboardView from './views/DashboardView.vue'
import SearchView from './views/SearchView.vue'
import CleanupView from './views/CleanupView.vue'
import ResultView from './views/ResultView.vue'
import AdvancedView from './views/AdvancedView.vue'
import SpaceView from './views/SpaceView.vue'
import FirstRunGuide from './components/FirstRunGuide.vue'
import { drives as mockDrives, categories as mockCategories, cleanupGroups as mockCleanupGroups } from './data/mock.js'

const isElectronRuntime = /Electron/i.test(navigator.userAgent)
const previewMode = !isElectronRuntime
const view = ref('dashboard')
const drives = ref(previewMode ? mockDrives : [])
const categories = ref(previewMode ? mockCategories : [])
const cleanupGroups = ref(previewMode ? mockCleanupGroups : [])
const currentDrive = ref('C:')
const freedBytes = ref(0)
const eatenCount = ref(0)
const failedCount = ref(0)
const cleanupResults = ref([])
const lastRestoreToken = ref(null)
const lastRestoreCount = ref(0)
const scanPartial = ref(false)
const cleanupScanTruncations = ref([])
const cleanupRuleAudit = ref(null)
const cleanupRuleError = ref(null)
const scanToken = ref(null)
const scanStale = ref(false)
const quickFlow = ref(false)
const scanReady = ref(false)
const selectedFeature = ref('duplicates')
const inspectionPath = ref('')
const capacityResults = ref({})
const guideActive = ref(false)
function startAiAnalysis(event) {
  const target = event.detail?.path
  if (target) inspectPath(target)
}
function closeGuide() {
  guideActive.value = false
  try { localStorage.setItem('trashvoid-onboarding-v1', 'done') } catch {}
}
async function replayGuide() { view.value = 'dashboard'; await nextTick(); guideActive.value = true }
onMounted(() => {
  try { guideActive.value = localStorage.getItem('trashvoid-onboarding-v1') !== 'done' } catch { guideActive.value = true }
  window.addEventListener('trashvoid-ai-analysis-start', startAiAnalysis)
})
onBeforeUnmount(() => window.removeEventListener('trashvoid-ai-analysis-start', startAiAnalysis))

onMounted(async () => {
  if (!window.trashVoidAPI?.listDrives) return

  try {
    const detectedDrives = await window.trashVoidAPI.listDrives()
    if (detectedDrives.length > 0) {
      drives.value = detectedDrives
      if (!detectedDrives.some((drive) => drive.letter === currentDrive.value)) {
        currentDrive.value = detectedDrives[0].letter
      }
    }

    const cachedResult = await window.trashVoidAPI.loadScanCache?.()
    if (cachedResult && drives.value.some((drive) => drive.letter === cachedResult.drive.letter)) {
      handleScanDone(cachedResult)
    }
    const cachedCapacity = await window.trashVoidAPI.loadCapacityCache?.(currentDrive.value)
    if (cachedCapacity) capacityResults.value = { ...capacityResults.value, [currentDrive.value]: cachedCapacity }
  } catch {
    drives.value = []
  }
})

function handleScanDone(result) {
  if (result?.drive) currentDrive.value = result.drive.letter
  if (result?.categories?.length) categories.value = result.categories
  if (result?.cleanupGroups?.length) cleanupGroups.value = result.cleanupGroups
  scanToken.value = result?.scanToken || null
  scanPartial.value = result?.partial === true
  cleanupScanTruncations.value = Array.isArray(result?.cleanupScanTruncations)
    ? result.cleanupScanTruncations
    : []
  cleanupRuleAudit.value = result?.cleanupRuleAudit || null
  cleanupRuleError.value = result?.cleanupRuleError || null
  scanStale.value = false
  scanReady.value = true
  view.value = 'dashboard'
}

function openCleanup(mode = 'quick') {
  quickFlow.value = mode === 'quick'
  view.value = 'cleanup'
}

function openFeature(feature) {
  if (feature === 'search') { view.value = 'search'; return }
  if (feature === 'space') { view.value = 'space'; return }
  selectedFeature.value = {
    space: 'duplicates',
    software: 'apps',
    recycle: 'recycle',
    memory: 'memory',
    settings: 'schedule'
  }[feature] || feature
  view.value = 'advanced'
}

function inspectPath(target) {
  inspectionPath.value = target
  view.value = 'dashboard'
}

function recordCleanupResult({ bytes, count, failed = 0, results = [], restoreToken = null, restoreCount = 0 }) {
  freedBytes.value = bytes
  eatenCount.value = count
  failedCount.value = failed
  cleanupResults.value = results
  lastRestoreToken.value = restoreToken
  lastRestoreCount.value = restoreCount
  scanReady.value = false
  scanToken.value = null
}

function handleCleanupDone(result) {
  recordCleanupResult(result)
  view.value = 'result'
}

function handleInlineCleanupDone(result) {
  recordCleanupResult(result)
}

function invalidateScan() {
  scanReady.value = false
  scanToken.value = null
}

function showCleanupResult() {
  view.value = 'result'
}

async function changeDrive(drive) {
  if (!drive || drive === currentDrive.value) return
  currentDrive.value = drive
  scanReady.value = false
  scanToken.value = null
  scanStale.value = false
  categories.value = []
  cleanupGroups.value = []
  if (!capacityResults.value[drive]) {
    try {
      const cachedCapacity = await window.trashVoidAPI?.loadCapacityCache?.(drive)
      if (cachedCapacity) capacityResults.value = { ...capacityResults.value, [drive]: cachedCapacity }
    } catch {}
  }
}

function handleCapacityDone(result) {
  const drive = result?.drive?.letter || currentDrive.value
  capacityResults.value = { ...capacityResults.value, [drive]: result }
}

function handleCleanupExcluded(itemId) {
  cleanupGroups.value = cleanupGroups.value.map((group) => ({
    ...group,
    items: group.items.filter((item) => item.id !== itemId)
  }))
}

function goHome() {
  quickFlow.value = false
  view.value = 'dashboard'
}
</script>

<template>
  <div class="app-shell">
    <SearchView v-if="view === 'search'" :drives="drives" @back="goHome" />
    <DashboardView
      v-if="view === 'dashboard'"
      :drives="drives"
      :drive="currentDrive"
      :categories="categories"
      :groups="cleanupGroups"
      :scan-ready="scanReady"
      :stale="scanStale"
      :partial="scanPartial"
      :rule-error="cleanupRuleError"
      :scan-token="scanToken"
      :inspection-path="inspectionPath"
      :capacity-snapshot="capacityResults[currentDrive]"
      @update:drive="changeDrive"
      @scan-done="handleScanDone"
      @cleanup="openCleanup"
      @quick-cleanup-done="handleInlineCleanupDone"
      @scan-invalid="invalidateScan"
      @show-cleanup-result="showCleanupResult"
      @feature="openFeature"
      @settings="openFeature('settings')"
      @inspection-changed="invalidateScan"
      @inspection-started="inspectionPath = ''"
    />
    <SpaceView v-else-if="view === 'space'" :categories="categories" :drive="currentDrive" :ready="scanReady" :partial="scanPartial" :capacity-snapshot="capacityResults[currentDrive]" @capacity-done="handleCapacityDone" @back="goHome" @feature="openFeature" @inspect="inspectPath" />
    <CleanupView
      v-else-if="view === 'cleanup'"
      :groups="cleanupGroups"
      :scan-truncations="cleanupScanTruncations"
      :rule-audit="cleanupRuleAudit"
      :rule-error="cleanupRuleError"
      :scan-token="scanToken"
      :quick-mode="quickFlow"
      @done="handleCleanupDone"
      @exclude="handleCleanupExcluded"
      @back="goHome"
    />
    <ResultView
      v-else-if="view === 'result'"
      :freed-bytes="freedBytes"
      :count="eatenCount"
      :failed="failedCount"
      :results="cleanupResults"
      :restore-token="lastRestoreToken"
      :restore-count="lastRestoreCount"
      @again="goHome"
      @advanced="openFeature('space')"
      @home="goHome"
      @restore-finished="lastRestoreToken = null; lastRestoreCount = 0"
    />
    <AdvancedView
      v-else-if="view === 'advanced'"
      :drive="currentDrive"
      :initial-feature="selectedFeature"
      @back="goHome"
      @replay-guide="replayGuide"
    />
    <FirstRunGuide v-if="guideActive && view === 'dashboard'" @done="closeGuide" />
  </div>
</template>
