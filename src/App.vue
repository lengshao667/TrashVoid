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

const view = ref('welcome')
const drives = ref(mockDrives)
const categories = ref(mockCategories)
const cleanupGroups = ref(mockCleanupGroups)
const currentDrive = ref('C:')
const currentCategory = ref(null)
const freedBytes = ref(0)
const eatenCount = ref(0)
const failedCount = ref(0)
const scanPartial = ref(false)
const scanToken = ref(null)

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
  } catch {
    // Keep the mock drive list available for browser preview and restricted environments.
  }
})

function goScan() {
  view.value = 'scan'
}

function goAdvanced() {
  view.value = 'advanced'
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
  view.value = 'overview'
}

function handleCleanupDone({ bytes, count, failed = 0 }) {
  freedBytes.value = bytes
  eatenCount.value = count
  failedCount.value = failed
  view.value = 'result'
}

function goHome() {
  view.value = 'welcome'
}
</script>

<template>
  <div class="app-shell">
    <WelcomeView
      v-if="view === 'welcome'"
      @start="goScan"
      @guide="view = 'guide'"
      @advanced="goAdvanced"
    />
    <GuideView v-else-if="view === 'guide'" @start="goScan" @back="goHome" />
    <ScanView
      v-else-if="view === 'scan'"
      :drives="drives"
      :drive="currentDrive"
      @update:drive="currentDrive = $event"
      @done="handleScanDone"
      @advanced="goAdvanced"
    />
    <OverviewView
      v-else-if="view === 'overview'"
      :drive="currentDrive"
      :categories="categories"
      :partial="scanPartial"
      @select="openCategory"
      @next="view = 'cleanup'"
      @advanced="goAdvanced"
    />
    <CategoryDetailView
      v-else-if="view === 'category'"
      :category="currentCategory"
      @back="view = 'overview'"
    />
    <CleanupView
      v-else-if="view === 'cleanup'"
      :groups="cleanupGroups"
      :scan-token="scanToken"
      @done="handleCleanupDone"
      @back="view = 'overview'"
    />
    <ResultView
      v-else-if="view === 'result'"
      :freed-bytes="freedBytes"
      :count="eatenCount"
      :failed="failedCount"
      @again="goScan"
      @advanced="goAdvanced"
      @home="goHome"
    />
    <AdvancedView v-else-if="view === 'advanced'" :drive="currentDrive" @back="goHome" />
  </div>
</template>
