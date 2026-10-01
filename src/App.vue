<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import DashboardView from './views/DashboardView.vue'
import MoreView from './views/MoreView.vue'
import SearchView from './views/SearchView.vue'
import CleanupView from './views/CleanupView.vue'
import ResultView from './views/ResultView.vue'
import AdvancedView from './views/AdvancedView.vue'
import SpaceView from './views/SpaceView.vue'
import WorkspaceNav from './components/WorkspaceNav.vue'
import FirstRunGuide from './components/FirstRunGuide.vue'
import ApplicationUninstallDialog from './components/ApplicationUninstallDialog.vue'
import ResidueRecoveryDialog from './components/ResidueRecoveryDialog.vue'
import { drives as mockDrives, categories as mockCategories, cleanupGroups as mockCleanupGroups } from './data/mock.js'

const isElectronRuntime = /Electron/i.test(navigator.userAgent)
const previewMode = !isElectronRuntime
const view = ref('dashboard')
const cleanSection = ref('daily')
const workspaceBusy = ref(false)
const quickCacheRequest = ref(null)
let quickCacheRequestId = 0
let stopFileChanges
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
const cleanWorkspace = computed(() => view.value === 'dashboard' || view.value === 'space' ||
  (view.value === 'advanced' && ['apps', 'duplicates', 'large', 'reports'].includes(selectedFeature.value)))
const drivePickerEnabled = computed(() => cleanWorkspace.value)
const primaryNavigation = computed(() => {
  if (view.value === 'search') return 'search'
  if (view.value === 'more') return 'more'
  if (view.value === 'advanced' && selectedFeature.value === 'recycle') return 'recycle'
  if (view.value === 'advanced' && ['schedule', 'ai'].includes(selectedFeature.value)) return 'settings'
  if (view.value === 'advanced' && ['memory', 'leftovers', 'rules'].includes(selectedFeature.value)) return 'more'
  return 'clean'
})
watch(view, async (next, previous) => {
  if (next !== 'dashboard' || previous === 'dashboard') return
  await nextTick()
  window.scrollTo(0, 0)
}, { flush: 'post' })
function startAiAnalysis(event) {
  const target = event.detail?.path
  if (target) inspectPath(target)
}
function closeGuide() {
  guideActive.value = false
  try { localStorage.setItem('trashvoid-onboarding-v1', 'done') } catch {}
}
async function replayGuide() { view.value = 'dashboard'; cleanSection.value = 'daily'; await nextTick(); guideActive.value = true }
onMounted(() => {
  try { guideActive.value = localStorage.getItem('trashvoid-onboarding-v1') !== 'done' } catch { guideActive.value = true }
  window.addEventListener('trashvoid-ai-analysis-start', startAiAnalysis)
  stopFileChanges = window.trashVoidAPI?.onFilesChanged?.(invalidateScan)
})
onBeforeUnmount(() => { window.removeEventListener('trashvoid-ai-analysis-start', startAiAnalysis); stopFileChanges?.() })

onMounted(async () => {
  window.trashVoidAPI?.getApplicationInventory?.().catch(() => {})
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
  } catch {
    drives.value = []
  }
})

function handleScanDone(result) {
  if (result?.drive) currentDrive.value = result.drive.letter
  categories.value = Array.isArray(result?.categories) ? result.categories : []
  cleanupGroups.value = Array.isArray(result?.cleanupGroups) ? result.cleanupGroups : []
  scanToken.value = result?.scanToken || null
  scanPartial.value = result?.partial === true
  cleanupScanTruncations.value = Array.isArray(result?.cleanupScanTruncations)
    ? result.cleanupScanTruncations
    : []
  cleanupRuleAudit.value = result?.cleanupRuleAudit || null
  cleanupRuleError.value = result?.cleanupRuleError || null
  const liveDrive = drives.value.find((drive) => drive.letter === result?.drive?.letter)
  scanStale.value = Boolean(
    result?.cached &&
    liveDrive &&
    Math.abs(Number(liveDrive.usedGb) - Number(result.drive.usedGb)) >= 0.01
  )
  scanReady.value = true
  cleanSection.value = 'daily'
  view.value = 'dashboard'
}

function openCleanup(mode = 'quick') {
  quickFlow.value = mode === 'quick'
  view.value = 'cleanup'
}

function navigatePrimary(section) {
  if (section === 'clean') { goHome(); return }
  if (section === 'search') { view.value = 'search'; return }
  if (section === 'more') { view.value = 'more'; return }
  selectedFeature.value = section === 'settings' ? 'schedule' : section
  view.value = 'advanced'
}

function openCleanSection(section) {
  cleanSection.value = section
  if (section === 'daily') { goHome(); return }
  if (section === 'space') { view.value = 'space'; return }
  selectedFeature.value = section
  view.value = 'advanced'
}

function openFeature(feature) {
  if (feature === 'search') { navigatePrimary('search'); return }
  if (feature === 'space') { openCleanSection('space'); return }
  const aliases = { software: 'apps', settings: 'schedule' }
  const selected = aliases[feature] || feature
  if (['apps', 'duplicates', 'large'].includes(selected)) { openCleanSection(selected); return }
  if (selected === 'reports') cleanSection.value = 'space'
  selectedFeature.value = selected
  view.value = 'advanced'
}

function requestQuickCache(name) {
  quickCacheRequestId += 1
  quickCacheRequest.value = { id: quickCacheRequestId, name }
  cleanSection.value = 'daily'
  view.value = 'dashboard'
}

function inspectPath(target) {
  inspectionPath.value = target
  cleanSection.value = 'daily'
  view.value = 'dashboard'
}

function recordCleanupResult({ bytes, count, failed = 0, results = [], restoreToken = null, restoreCount = 0 }) {
  capacityResults.value = {}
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
  capacityResults.value = {}
  scanReady.value = false
  scanToken.value = null
}

function showCleanupResult() {
  view.value = 'result'
}

function changeDrive(drive) {
  if (!drive || drive === currentDrive.value) return
  currentDrive.value = drive
  scanReady.value = false
  scanToken.value = null
  scanStale.value = false
  categories.value = []
  cleanupGroups.value = []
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
  const alreadyHome = view.value === 'dashboard'
  quickFlow.value = false
  cleanSection.value = 'daily'
  view.value = 'dashboard'
  if (alreadyHome) window.scrollTo(0, 0)
}
</script>

<template>
  <div class="app-shell" :class="{ 'has-workspace-nav': view !== 'cleanup' && view !== 'result' }">
    <WorkspaceNav
      v-if="view !== 'cleanup' && view !== 'result'"
      :active="primaryNavigation"
      :clean-section="cleanSection"
      :clean-workspace="cleanWorkspace"
      :drives="drives"
      :drive="currentDrive"
      :drive-enabled="drivePickerEnabled"
      :disabled="workspaceBusy"
      @navigate="navigatePrimary"
      @clean-section="openCleanSection"
      @update:drive="changeDrive"
    />
    <SearchView v-if="view === 'search'" :drives="drives" @daily-cleanup="openCleanSection('daily')" />
    <MoreView v-else-if="view === 'more'" @feature="openFeature" @quick-cache="requestQuickCache" @guide="replayGuide" />
    <DashboardView
      v-if="view === 'dashboard'"
      :drives="drives"
      :drive="currentDrive"
      :groups="cleanupGroups"
      :scan-ready="scanReady"
      :stale="scanStale"
      :partial="scanPartial"
      :rule-error="cleanupRuleError"
      :scan-token="scanToken"
      :inspection-path="inspectionPath"
      :quick-cache-request="quickCacheRequest"
      @update:drive="changeDrive"
      @scan-done="handleScanDone"
      @cleanup="openCleanup"
      @quick-cleanup-done="handleInlineCleanupDone"
      @scan-invalid="invalidateScan"
      @show-cleanup-result="showCleanupResult"
      @inspection-changed="invalidateScan"
      @inspection-started="inspectionPath = ''"
      @busy-change="workspaceBusy = $event"
    />
    <SpaceView v-else-if="view === 'space'" :key="currentDrive" :drive="currentDrive" :capacity-snapshot="capacityResults[currentDrive]" @capacity-done="handleCapacityDone" @feature="openFeature" @inspect="inspectPath" @busy-change="workspaceBusy = $event" />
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
      @busy-change="workspaceBusy = $event"
      @replay-guide="replayGuide"
      @daily-cleanup="openCleanSection('daily')"
    />
    <FirstRunGuide v-if="guideActive && view === 'dashboard'" @done="closeGuide" />
    <ApplicationUninstallDialog @changed="invalidateScan" />
    <ResidueRecoveryDialog @changed="invalidateScan" />
  </div>
</template>
