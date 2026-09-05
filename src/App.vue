<script setup>
import { onMounted, ref } from 'vue'
import WelcomeView from './views/WelcomeView.vue'
import GuideView from './views/GuideView.vue'
import ScanView from './views/ScanView.vue'
import OverviewView from './views/OverviewView.vue'
import CategoryDetailView from './views/CategoryDetailView.vue'
import CleanupView from './views/CleanupView.vue'
import ResultView from './views/ResultView.vue'
import AdvancedView from './views/AdvancedView.vue'
import { drives as mockDrives, categories as mockCategories, cleanupGroups as mockCleanupGroups } from './data/mock.js'

const isElectronRuntime = /Electron/i.test(navigator.userAgent)
const previewMode = !isElectronRuntime
const view = ref('welcome')
const drives = ref(previewMode ? mockDrives : [])
const categories = ref(previewMode ? mockCategories : [])
const cleanupGroups = ref(previewMode ? mockCleanupGroups : [])
const currentDrive = ref('C:')
const currentCategory = ref(null)
const freedBytes = ref(0)
const eatenCount = ref(0)
const failedCount = ref(0)
const cleanupResults = ref([])
const scanPartial = ref(false)
const cleanupScanTruncations = ref([])
const cleanupRuleAudit = ref(null)
const cleanupRuleError = ref(null)
const scanToken = ref(null)
const scanCached = ref(false)
const scanCachedAt = ref(null)
const scanStale = ref(false)
const advancedReturnView = ref('welcome')
const guideActive = ref(false)
const guideStep = ref('drive')
const quickFlow = ref(false)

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

function goScan() {
  quickFlow.value = false
  view.value = 'scan'
}

function startQuickScan() {
  quickFlow.value = true
  view.value = 'scan'
}

function startGuidedScan() {
  quickFlow.value = false
  guideActive.value = true
  guideStep.value = 'drive'
  view.value = 'scan'
}

function advanceGuide(step) {
  guideStep.value = step
}

function finishGuide() {
  guideActive.value = false
  guideStep.value = 'drive'
}

function goAdvanced() {
  advancedReturnView.value = view.value
  view.value = 'advanced'
}

function goBackFromAdvanced() {
  view.value = advancedReturnView.value || 'welcome'
}

function openCategory(key) {
  currentCategory.value = categories.value.find((c) => c.key === key)
  view.value = 'category'
}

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
  scanCached.value = result?.cached === true
  scanCachedAt.value = result?.cachedAt || result?.scannedAt || null
  const liveDrive = drives.value.find((drive) => drive.letter === result?.drive?.letter)
  scanStale.value = Boolean(
    result?.cached &&
    liveDrive &&
    Math.abs(Number(liveDrive.usedGb) - Number(result.drive.usedGb)) >= 0.01
  )
  if (guideActive.value) guideStep.value = 'overview'
  view.value = quickFlow.value ? 'cleanup' : 'overview'
}

function openFullCleanup() {
  quickFlow.value = false
  view.value = 'cleanup'
}

function openQuickCleanup() {
  quickFlow.value = true
  view.value = 'cleanup'
}

function backToOverview() {
  quickFlow.value = false
  view.value = 'overview'
}

function handleCleanupDone({ bytes, count, failed = 0, results = [] }) {
  finishGuide()
  freedBytes.value = bytes
  eatenCount.value = count
  failedCount.value = failed
  cleanupResults.value = results
  view.value = 'result'
}

function handleCleanupExcluded(itemId) {
  cleanupGroups.value = cleanupGroups.value.map((group) => ({
    ...group,
    items: group.items.filter((item) => item.id !== itemId)
  }))
}

function goHome() {
  finishGuide()
  quickFlow.value = false
  view.value = 'welcome'
}
</script>

<template>
  <div class="app-shell">
    <WelcomeView
      v-if="view === 'welcome'"
      @start="goScan"
      @quick="startQuickScan"
      @guide="view = 'guide'"
      @advanced="goAdvanced"
    />
    <GuideView v-else-if="view === 'guide'" @start="startGuidedScan" @back="goHome" />
    <ScanView
      v-else-if="view === 'scan'"
      :drives="drives"
      :drive="currentDrive"
      :guide-active="guideActive"
      :guide-step="guideStep"
      :quick-mode="quickFlow"
      @update:drive="currentDrive = $event"
      @done="handleScanDone"
      @guide-next="advanceGuide"
      @guide-exit="finishGuide"
      @advanced="goAdvanced"
      @home="goHome"
    />
    <OverviewView
      v-else-if="view === 'overview'"
      :drive="currentDrive"
      :categories="categories"
      :groups="cleanupGroups"
      :partial="scanPartial"
      :quick-available="Boolean(scanToken) && !scanStale"
      @select="openCategory"
      @next="openFullCleanup"
      @quick="openQuickCleanup"
      :cached="scanCached"
      :cached-at="scanCachedAt"
      :stale="scanStale"
      :guide-active="guideActive"
      :guide-step="guideStep"
      @rescan="goScan"
      @guide-next="advanceGuide"
      @guide-exit="finishGuide"
      @advanced="goAdvanced"
      @home="goHome"
    />
    <CategoryDetailView
      v-else-if="view === 'category'"
      :category="currentCategory"
      @back="view = 'overview'"
      @home="goHome"
    />
    <CleanupView
      v-else-if="view === 'cleanup'"
      :groups="cleanupGroups"
      :scan-truncations="cleanupScanTruncations"
      :rule-audit="cleanupRuleAudit"
      :rule-error="cleanupRuleError"
      :scan-token="scanToken"
      :quick-mode="quickFlow"
      :guide-active="guideActive"
      :guide-step="guideStep"
      @done="handleCleanupDone"
      @exclude="handleCleanupExcluded"
      @back="backToOverview"
      @home="goHome"
      @guide-next="advanceGuide"
      @guide-exit="finishGuide"
    />
    <ResultView
      v-else-if="view === 'result'"
      :freed-bytes="freedBytes"
      :count="eatenCount"
      :failed="failedCount"
      :results="cleanupResults"
      @again="goScan"
      @advanced="goAdvanced"
      @home="goHome"
    />
    <AdvancedView
      v-else-if="view === 'advanced'"
      :drive="currentDrive"
      @back="goBackFromAdvanced"
      @home="goHome"
    />
  </div>
</template>
