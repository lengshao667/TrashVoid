<script setup>
import { onMounted, ref } from 'vue'
import DashboardView from './views/DashboardView.vue'
import SearchView from './views/SearchView.vue'
import CleanupView from './views/CleanupView.vue'
import ResultView from './views/ResultView.vue'
import AdvancedView from './views/AdvancedView.vue'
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
const scanPartial = ref(false)
const cleanupScanTruncations = ref([])
const cleanupRuleAudit = ref(null)
const cleanupRuleError = ref(null)
const scanToken = ref(null)
const scanStale = ref(false)
const quickFlow = ref(false)
const scanReady = ref(false)
const selectedFeature = ref('duplicates')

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
  const liveDrive = drives.value.find((drive) => drive.letter === result?.drive?.letter)
  scanStale.value = Boolean(
    result?.cached &&
    liveDrive &&
    Math.abs(Number(liveDrive.usedGb) - Number(result.drive.usedGb)) >= 0.01
  )
  scanReady.value = true
  view.value = 'dashboard'
}

function openCleanup(mode = 'quick') {
  quickFlow.value = mode === 'quick'
  view.value = 'cleanup'
}

function openFeature(feature) {
  if (feature === 'search') { view.value = 'search'; return }
  selectedFeature.value = {
    space: 'duplicates',
    software: 'apps',
    recycle: 'recycle',
    memory: 'memory',
    settings: 'schedule'
  }[feature] || feature
  view.value = 'advanced'
}

function handleCleanupDone({ bytes, count, failed = 0, results = [] }) {
  freedBytes.value = bytes
  eatenCount.value = count
  failedCount.value = failed
  cleanupResults.value = results
  scanReady.value = false
  scanToken.value = null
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
      @update:drive="changeDrive"
      @scan-done="handleScanDone"
      @cleanup="openCleanup"
      @feature="openFeature"
      @settings="openFeature('settings')"
    />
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
      @again="goHome"
      @advanced="openFeature('space')"
      @home="goHome"
    />
    <AdvancedView
      v-else-if="view === 'advanced'"
      :drive="currentDrive"
      :initial-feature="selectedFeature"
      @back="goHome"
    />
  </div>
</template>
