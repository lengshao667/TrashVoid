<script setup>
import { defineAsyncComponent, onBeforeUnmount, ref, watch } from 'vue'
import { waitingGameEnabled } from '../utils/waiting-game-preference.mjs'
const LoadingRunner = defineAsyncComponent(() => import('./LoadingRunner.vue'))
const props = defineProps({ enabled: Boolean, compact: Boolean })
const shown = ref(false)
let delay
watch(() => props.enabled && waitingGameEnabled.value, enabled => {
  clearTimeout(delay); shown.value = false
  if (enabled) delay = setTimeout(() => { shown.value = props.enabled && waitingGameEnabled.value }, 1000)
}, { immediate: true })
onBeforeUnmount(() => clearTimeout(delay))
</script>

<template>
  <LoadingRunner v-if="shown" :compact="compact" />
</template>
