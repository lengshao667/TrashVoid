<script setup>
import { computed, defineAsyncComponent, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { ElMessage } from 'element-plus'
import DashboardView from './views/DashboardView.vue'
import ViewLoadFailure from './components/ViewLoadFailure.vue'
import ViewLoading from './components/ViewLoading.vue'
import WorkspaceNav from './components/WorkspaceNav.vue'
import FirstRunGuide from './components/FirstRunGuide.vue'
import ApplicationUninstallDialog from './components/ApplicationUninstallDialog.vue'
import ResidueRecoveryDialog from './components/ResidueRecoveryDialog.vue'
import { aiRequestScope } from './utils/ai-request-scope.mjs'
import { drives as mockDrives, categories as mockCategories, cleanupGroups as mockCleanupGroups } from './data/mock.js'

const asyncView = loader => defineAsyncComponent({ loader, loadingComponent: ViewLoading, errorComponent: ViewLoadFailure, delay: 200, timeout: 15000,
  onError(_error, retry, fail, attempts) { if (attempts < 2) retry(); else fail() } })
const MoreView = asyncView(() => import('./views/MoreView.vue'))
const LeftoversView = asyncView(() => import('./views/LeftoversView.vue'))
const SearchView = asyncView(() => import('./views/SearchView.vue'))
const FileIdentifyView = asyncView(() => import('./views/FileIdentifyView.vue'))
const AdvancedView = asyncView(() => import('./views/AdvancedView.vue'))
const SpaceView = asyncView(() => import('./views/SpaceView.vue'))
const DiskMonitorView = asyncView(() => import('./views/DiskMonitorView.vue'))

const isElectronRuntime = /Electron/i.test(navigator.userAgent)
const previewMode = !isElectronRuntime
const recordsManaged = false
const view = ref('dashboard')
const cleanSection = ref('daily')
const workspaceBusy = ref(false)
let stopFileChanges
const stopCleanupRecordError = window.trashVoidAPI?.onCleanupRecordError?.(() => ElMessage.warning('清理记录更新未完成，下次查看相关文件时会重新检查。已清理的文件可在回收站查看。'))
onBeforeUnmount(() => stopCleanupRecordError?.())
const drives = ref(previewMode ? mockDrives : [])
const categories = ref(previewMode ? mockCategories : [])
const cleanupGroups = ref(previewMode ? mockCleanupGroups : [])
const indexedCleanup = ref(null)
const currentDrive = ref('C:')
let stopRecordClear, stopShowDaily
onBeforeUnmount(() => { stopRecordClear?.() })
const scanPartial = ref(false)
const cleanupRuleError = ref(null)
const scanToken = ref(null)
const scanStale = ref(false)
const scanReady = ref(false)
const scanFinishedAt = ref(0)
const selectedFeature = ref('duplicates')
const residueFocusId = ref('')
const capacityResults = ref({})
const guideActive = ref(false)
const tipsRequested = ref(false)
watch(view, next => { if (next !== 'more') tipsRequested.value = false }, { flush: 'sync' })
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
  if (view.value === 'identify') return 'identify'
  if (view.value === 'more') return 'more'
  if (view.value === 'advanced' && selectedFeature.value === 'recycle') return 'recycle'
  if (view.value === 'advanced' && ['schedule', 'ai'].includes(selectedFeature.value)) return 'settings'
  if (view.value === 'advanced' && selectedFeature.value === 'memory') return 'more'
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
  stopShowDaily = window.trashVoidAPI?.onShowDaily?.(() => { view.value = 'dashboard'; cleanSection.value = 'daily' })
})
onBeforeUnmount(() => { aiRequestScope.setContext('app-unmounted'); window.removeEventListener('trashvoid-open-leftovers', openLeftovers); stopFileChanges?.(); stopRecordClear?.(); stopShowDaily?.() })

onMounted(async () => {
  const revision = startupRevision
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
  indexedCleanup.value = result?.indexedCleanup || null
  cleanupRuleError.value = result?.cleanupRuleError || null
  const liveDrive = drives.value.find((drive) => drive.letter === result?.drive?.letter)
  scanStale.value = Boolean(
    result?.cached &&
    liveDrive &&
    Math.abs(Number(liveDrive.usedGb) - Number(result.drive.usedGb)) >= 0.01
  )
  scanReady.value = true
  scanFinishedAt.value = Date.now()
  cleanSection.value = 'daily'
  view.value = 'dashboard'
}

function navigatePrimary(section) {
  if (section === 'clean') { goHome(); return }
  if (section === 'search') { view.value = 'search'; return }
  if (section === 'identify') { view.value = 'identify'; return }
  if (section === 'more') { view.value = 'more'; return }
  selectedFeature.value = section === 'settings' ? 'schedule' : section
  view.value = 'advanced'
}

function openCleanSection(section) {
  cleanSection.value = section
  if (section === 'leftovers') { residueFocusId.value = ''; cleanSection.value = 'leftovers'; view.value = 'leftovers'; window.scrollTo(0, 0); return }
  if (section === 'daily') { goHome(); return }
  if (section === 'space') { view.value = 'space'; return }
  if (section === 'monitor') { view.value = 'monitor'; window.scrollTo(0, 0); return }
  // Duplicate and large-file checks now live inside the space page; keep that
  // section highlighted so the sidebar never shows nothing as current.
  if (section === 'duplicates' || section === 'large') cleanSection.value = 'space'
  selectedFeature.value = section
  view.value = 'advanced'
}

function openFeature(feature) {
  if (feature === 'search') { navigatePrimary('search'); return }
  if (feature === 'more') { navigatePrimary('more'); return }
  if (feature === 'recycle') { selectedFeature.value = 'recycle'; view.value = 'advanced'; return }
  if (feature === 'tips') {
    view.value = 'more'
    tipsRequested.value = true
    return
  }
  if (feature === 'space') { openCleanSection('space'); return }
  const aliases = { software: 'apps', settings: 'schedule' }
  const selected = aliases[feature] || feature
  if (['apps', 'duplicates', 'large', 'leftovers'].includes(selected)) { openCleanSection(selected); return }
  if (selected === 'reports') cleanSection.value = 'space'
  selectedFeature.value = selected
  view.value = 'advanced'
}


// The dashboard finishes the cleanup in place: after a run the scan data is
// dropped so the page shows the summary and keeps the outcome note visible.
function handleInlineCleanupDone() {
  capacityResults.value = {}
  scanReady.value = false
  scanToken.value = null
  indexedCleanup.value = null
}

function invalidateScan() {
  indexedCleanup.value = null
  capacityResults.value = {}
  scanReady.value = false
  scanToken.value = null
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
  cleanSection.value = 'daily'
  view.value = 'dashboard'
  if (alreadyHome) window.scrollTo(0, 0)
}
</script>

<template>
  <div class="app-shell has-workspace-nav">
    <WorkspaceNav
      :tools-expanded="guideActive"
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
    <MoreView v-else-if="view === 'more'" :focus-tip="tipsRequested" @tip-opened="tipsRequested = false" @feature="openFeature" @guide="replayGuide" />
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
      :scan-at="scanFinishedAt"
      @update:drive="changeDrive"
      @scan-done="handleScanDone"
      @quick-cleanup-done="handleInlineCleanupDone"
      @scan-invalid="invalidateScan"
      @busy-change="workspaceBusy = $event"
    />
    <FileIdentifyView
      v-else-if="view === 'identify'"
      :disabled="workspaceBusy"
      @changed="invalidateScan"
      @started="inspectionStarted"
    />
    <SpaceView v-else-if="view === 'space'" :key="currentDrive" :drive="currentDrive" :capacity-snapshot="capacityResults[currentDrive]" @capacity-done="handleCapacityDone" @scope-change="clearCapacityScope" @feature="openFeature" @busy-change="workspaceBusy = $event" />
    <DiskMonitorView v-else-if="view === 'monitor'" :key="currentDrive" :drive="currentDrive" />
    <AdvancedView
      v-else-if="view === 'advanced'"
      :drive="currentDrive"
      :initial-feature="selectedFeature"
      @busy-change="workspaceBusy = $event"
      @daily-cleanup="openCleanSection('daily')"
      @leftovers="openCleanSection('leftovers')"
      @space="view = 'space'"
    />
    <FirstRunGuide v-if="guideActive && view === 'dashboard'"
      :scan-ready="scanReady && !scanStale && !cleanupRuleError"
      :quick-clean-available="cleanupGroups.some(group => group.key === 'safe' && group.items?.length)"
      :drive-available="drivePickerEnabled && drives.length > 0" @done="closeGuide" />
    <ApplicationUninstallDialog @changed="invalidateScan" />
    <ResidueRecoveryDialog @changed="invalidateScan" />
  </div>
</template>
