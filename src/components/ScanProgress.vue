<script setup>
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import LoadingRunner from './LoadingRunner.vue'
import { waitingGameEnabled } from '../utils/waiting-game-preference.mjs'
const props = defineProps({ label: { type: String, default: '' }, detail: { type: String, default: '' }, percentage: { type: Number, default: null }, playable: Boolean })
const value = computed(() => Number.isFinite(props.percentage) ? Math.min(100, Math.max(0, props.percentage)) : null)
const showGame = ref(false)
let gameDelay
watch(() => props.playable && waitingGameEnabled.value, enabled => {
  clearTimeout(gameDelay); showGame.value = false
  if (enabled) gameDelay = setTimeout(() => { showGame.value = props.playable && waitingGameEnabled.value }, 1000)
}, { immediate: true })
onBeforeUnmount(() => clearTimeout(gameDelay))
</script>

<template>
  <div class="scan-progress">
    <LoadingRunner v-if="showGame" />
    <div role="status" aria-live="polite">
    <div v-if="label" class="scan-progress-heading"><span>{{ label }}</span><span v-if="value != null" class="scan-progress-percent">{{ Math.round(value) }}%</span></div>
    <div class="scan-progress-track" :class="{ 'is-indeterminate': value == null }" role="progressbar" :aria-label="label || '扫描进度'" aria-valuemin="0" aria-valuemax="100" :aria-valuenow="value == null ? undefined : Math.round(value)">
      <span class="scan-progress-fill" :style="value == null ? undefined : { width: value + '%' }"></span>
    </div>
    <p v-if="detail" class="scan-progress-detail">{{ detail }}</p>
    </div>
  </div>
</template>

<style scoped>
.scan-progress{min-width:0;margin:12px 0;color:var(--muted);font-size:12px;line-height:1.65}
.scan-progress-heading{display:flex;align-items:baseline;justify-content:space-between;gap:12px;margin-bottom:8px}
.scan-progress-heading>span:first-child{min-width:0;overflow-wrap:anywhere}
.scan-progress-percent{flex-shrink:0;color:var(--accent);font-variant-numeric:tabular-nums}
.scan-progress-track{height:5px;position:relative;overflow:hidden;border-radius:999px;background:#e7eef6}
.scan-progress-fill{display:block;height:100%;border-radius:inherit;background:var(--accent);transition:width .2s ease}
.is-indeterminate .scan-progress-fill{position:absolute;left:0;width:32%;animation:scan-progress-travel 1.8s ease-in-out infinite alternate}
.scan-progress-detail{margin:7px 0 0;font-size:12px;line-height:1.65;overflow-wrap:anywhere}
@keyframes scan-progress-travel{from{transform:translateX(0)}to{transform:translateX(210%)}}
@media(prefers-reduced-motion:reduce){.scan-progress-fill{transition:none}.is-indeterminate .scan-progress-fill{animation:none;left:34%}}
</style>
