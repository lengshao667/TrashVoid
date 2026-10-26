<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { ElMessage } from 'element-plus'
import DashboardView from './views/DashboardView.vue'
import MoreView from './views/MoreView.vue'
import LeftoversView from './views/LeftoversView.vue'
import SearchView from './views/SearchView.vue'
import CleanupView from './views/CleanupView.vue'
import IndexedCleanupView from './views/IndexedCleanupView.vue'
import ResultView from './views/ResultView.vue'
import AdvancedView from './views/AdvancedView.vue'
import SpaceView from './views/SpaceView.vue'
import DiskMonitorView from './views/DiskMonitorView.vue'
import WorkspaceNav from './components/WorkspaceNav.vue'
import FirstRunGuide from './components/FirstRunGuide.vue'
import ApplicationUninstallDialog from './components/ApplicationUninstallDialog.vue'
import ResidueRecoveryDialog from './components/ResidueRecoveryDialog.vue'
import { aiRequestScope } from './utils/ai-request-scope.mjs'
import { drives as mockDrives, categories as mockCategories, cleanupGroups as mockCleanupGroups } from './data/mock.js'

const isElectronRuntime = /Electron/i.test(navigator.userAgent)
const previewMode = !isElectronRuntime
const recordsManaged = false
const view = ref('dashboard')
const cleanSection = ref('daily')
const workspaceBusy = ref(false)
let stopFileChanges
const drives = ref(previewMode ? mockDrives : [])
const categories = ref(previewMode ? mockCategories : [])
const cleanupGroups = ref(previewMode ? mockCleanupGroups : [])
const indexedCleanup = ref(null)
const currentDrive = ref('C:')
let stopRecordClear
onBeforeUnmount(() => { stopRecordClear?.() })
const freedBytes = ref(0)
const diskSpaceChange = ref(null)
const eatenCount = ref(0)
const failedCount = ref(0)
const cleanupResults = ref([])
const cleanupResultsToken = ref(null), cleanupResultsTotal = ref(0)
const cleanupWarning = ref('')
const lastRestoreToken = ref(null)
const lastRestoreCount = ref(0)
const scanPartial = ref(false)
const cleanupScanTruncations = ref([])
const cleanupScanStats = ref([])
const cleanupReadStatus = ref(null)
const cleanupRuleAudit = ref(null)
const cleanupRuleError = ref(null)
const scanToken = ref(null)
const scanStale = ref(false)
const quickFlow = ref(false)
const scanReady = ref(false)
const selectedFeature = ref('duplicates')
const residueFocusId = ref('')
const capacityResults = ref({})
const guideActive = ref(false)
let startupRevision = 0, initializingDrive = false
watch([view, cleanSection, currentDrive, workspaceBusy, scanReady], () => { if (!initializingDrive) startupRevision++ }, { flush: 'sync' })
const aiPageContext = computed(() => view.value === 'advanced'
  ? `advanced:${selectedFeature.value}:${currentDrive.value}`
  : `${view.value}:${currentDrive.value}`)
watch(aiPageContext, context => aiRequestScope.setContext(context), { immediate: true, flush: 'sync' })
const cleanWorkspace = computed(() => view.value === 'dashboard' || view.value === 'space' || view.value === 'monitor' ||
  (view.value === 'advanced' && ['apps', 'duplicates', 'large', 'reports'].includes(selectedFeature.value)))
const drivePickerEnabled = computed(() => cleanWorkspace.value)
const primaryNavigation = computed(() => {
  if (view.value === 'search') return 'search'
  if (view.value === 'more') return 'more'
  if (view.value === 'advanced' && selectedFeature.value === 'recycle') return 'recycle'
  if (view.value === 'advanced' && ['schedule', 'ai'].includes(selectedFeature.value)) return 'settings'
  if (view.value === 'advanced' && ['memory', 'rules'].includes(selectedFeature.value)) return 'more'
  return 'clean'
})
watch(view, async (next, previous) => {
  if (next !== 'dashboard' || previous === 'dashboard') return
  await nextTick()
  window.scrollTo(0, 0)
}, { flush: 'post' })
function inspectionStarted() { startupRevision++ }
function openLeftovers(event) {
  if (workspaceBusy.value) return
  residueFocusId.value = event.detail?.historyId || ''
  cleanSection.value = 'leftovers'; view.value = 'leftovers'
  window.scrollTo(0, 0)
}
async function closeGuide() {
  guideActive.value = false
  try { localStorage.setItem('trashvoid-onboarding-v1', 'done') } catch {}
  await nextTick()
  window.scrollTo(0, 0)
}
async function replayGuide() { view.value = 'dashboard'; cleanSection.value = 'daily'; await nextTick(); guideActive.value = true }
onMounted(() => {
  try { guideActive.value = localStorage.getItem('trashvoid-onboarding-v1') !== 'done' } catch { guideActive.value = true }
  window.addEventListener('trashvoid-open-leftovers', openLeftovers)
  stopFileChanges = window.trashVoidAPI?.onFilesChanged?.(invalidateScan)
  stopRecordClear = window.trashVoidAPI?.onScanRecordsCleared?.(invalidateScan)
})
onBeforeUnmount(() => { aiRequestScope.setContext('app-unmounted'); window.removeEventListener('trashvoid-open-leftovers', openLeftovers); stopFileChanges?.() })

onMounted(async () => {
  const revision = startupRevision
  window.trashVoidAPI?.getApplicationInventory?.().catch(() => {})
  if (!window.trashVoidAPI?.listDrives) return

  try {
    const detectedDrives = await window.trashVoidAPI.listDrives()
    if (detectedDrives.length > 0) {
      drives.value = detectedDrives
      if (startupRevision === revision && !detectedDrives.some((drive) => drive.letter === currentDrive.value)) {
        initializingDrive = true
        currentDrive.value = detectedDrives[0].letter
        initializingDrive = false
      }
    }

  } catch (error) {
    if (startupRevision === revision) drives.value = []
    ElMessage.error(error.message || '无法读取磁盘信息，请重试。')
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
  indexedCleanup.value = result?.indexedCleanup || null
  cleanupScanStats.value = Array.isArray(result?.cleanupScanStats) ? result.cleanupScanStats : []
  cleanupReadStatus.value = result?.cleanupReadStatus || null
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
  if (section === 'leftovers') { residueFocusId.value = ''; view.value = 'leftovers'; window.scrollTo(0, 0); return }
  if (section === 'daily') { goHome(); return }
  if (section === 'space') { view.value = 'space'; return }
  if (section === 'monitor') { view.value = 'monitor'; window.scrollTo(0, 0); return }
  selectedFeature.value = section
  view.value = 'advanced'
}

function openFeature(feature) {
  if (feature === 'search') { navigatePrimary('search'); return }
  if (feature === 'space') { openCleanSection('space'); return }
  const aliases = { software: 'apps', settings: 'schedule' }
  const selected = aliases[feature] || feature
  if (['apps', 'duplicates', 'large', 'leftovers'].includes(selected)) { openCleanSection(selected); return }
  if (selected === 'reports') cleanSection.value = 'space'
  selectedFeature.value = selected
  view.value = 'advanced'
}


function recordCleanupResult({ bytes, count, failed = 0, results = [], restoreToken = null, restoreCount = 0, diskSpaceChange: spaceChange = null, resultsToken = null, totalResults = results.length, warning = '' }) {
  capacityResults.value = {}
  freedBytes.value = bytes
  diskSpaceChange.value = spaceChange
  eatenCount.value = count
  failedCount.value = failed
  cleanupResults.value = results
  cleanupWarning.value = warning
  cleanupResultsToken.value = resultsToken; cleanupResultsTotal.value = totalResults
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
  if (view.value !== 'cleanup') indexedCleanup.value = null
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
function clearCapacityScope(drive) {
  const next = { ...capacityResults.value }; delete next[drive]; capacityResults.value = next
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
    <MoreView v-else-if="view === 'more'" @feature="openFeature" @guide="replayGuide" />
    <LeftoversView v-else-if="view === 'leftovers'" :focus-id="residueFocusId" :drive="currentDrive" @busy-change="workspaceBusy = $event" @changed="invalidateScan" />
    <DashboardView
      v-if="view === 'dashboard'"
      :drives="drives"
      :drive="currentDrive"
      :groups="cleanupGroups"
      :scan-ready="scanReady"
      :records-managed="recordsManaged"
      :record-syncing="false"
      :stale="scanStale"
      :partial="scanPartial"
      :rule-error="cleanupRuleError"
      :scan-token="scanToken"
      :indexed-cleanup="indexedCleanup"
      @update:drive="changeDrive"
      @scan-done="handleScanDone"
      @cleanup="openCleanup"
      @quick-cleanup-done="handleInlineCleanupDone"
      @scan-invalid="invalidateScan"
      @show-cleanup-result="showCleanupResult"
      @inspection-changed="invalidateScan"
      @inspection-started="inspectionStarted"
      @busy-change="workspaceBusy = $event"
    />
    <SpaceView v-else-if="view === 'space'" :key="currentDrive" :drive="currentDrive" :capacity-snapshot="capacityResults[currentDrive]" @capacity-done="handleCapacityDone" @scope-change="clearCapacityScope" @feature="openFeature" @busy-change="workspaceBusy = $event" />
    <DiskMonitorView v-else-if="view === 'monitor'" :key="currentDrive" :drive="currentDrive" />
    <IndexedCleanupView v-if="view === 'cleanup' && indexedCleanup" :token="indexedCleanup.token" :initial-summary="indexedCleanup.summary" :scan-stats="cleanupScanStats" :scan-truncations="cleanupScanTruncations" :read-status="cleanupReadStatus" :partial="scanPartial" :rule-audit="cleanupRuleAudit" @done="handleCleanupDone" @back="goHome" @busy-change="workspaceBusy = $event" />
    <CleanupView
      v-else-if="view === 'cleanup'"
      :groups="cleanupGroups"
      :scan-truncations="cleanupScanTruncations"
      :scan-stats="cleanupScanStats"
      :read-status="cleanupReadStatus"
      :partial="scanPartial"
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
      :disk-space-change="diskSpaceChange"
      :count="eatenCount"
      :failed="failedCount"
      :results="cleanupResults"
      :results-token="cleanupResultsToken"
      :result-total="cleanupResultsTotal"
      :warning="cleanupWarning"
      :restore-token="lastRestoreToken"
      :restore-count="lastRestoreCount"
      @recycle="openFeature('recycle')"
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
      @daily-cleanup="openCleanSection('daily')"
      @leftovers="openCleanSection('leftovers')"
    />
    <FirstRunGuide v-if="guideActive && view === 'dashboard'"
      :scan-ready="scanReady && !scanStale && !cleanupRuleError"
      :quick-clean-available="cleanupGroups.some(group => group.key === 'safe' && group.items?.length)"
      :drive-available="drivePickerEnabled && drives.length > 0" @done="closeGuide" />
    <ApplicationUninstallDialog @changed="invalidateScan" />
    <ResidueRecoveryDialog @changed="invalidateScan" />
  </div>
</template>
