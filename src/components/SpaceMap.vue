<script setup>
import { computed, ref, watch } from 'vue'
import { formatBytes } from '../utils/space-summary.mjs'
const props = defineProps({ rows: { type: Array, default: () => [] }, ready: Boolean, busy: Boolean })
const emit = defineEmits(['select'])
const hovered = ref(null)
const positive = computed(() => props.rows.filter(row => Number.isFinite(Number(row.bytes)) && Number(row.bytes) > 0).slice().sort((a, b) => b.bytes - a.bytes))
const total = computed(() => positive.value.reduce((sum, row) => sum + Number(row.bytes), 0))
const colors = ['#002fa7', '#2e5fd1', '#5a87e8', '#84a8f2', '#abc4f7', '#c5d6f9', '#dce6fb']

const segments = computed(() => {
  if (!total.value) return []
  const items = positive.value.slice(0, 6)
  if (positive.value.length > 6) {
    items.push({
      name: '其余 ' + (positive.value.length - 6) + ' 项',
      bytes: positive.value.slice(6).reduce((sum, row) => sum + Number(row.bytes), 0),
      rest: true
    })
  }
  const gap = items.length > 1 ? 6 : 0
  const usable = 1000 - gap * (items.length - 1)
  let x = 0
  return items.map((row, i) => {
    const ratio = Number(row.bytes) / total.value
    const width = i === items.length - 1 ? Math.max(0, 1000 - x) : Math.max(8, ratio * usable)
    const x1 = x
    const x2 = Math.min(1000, x1 + width)
    x = x2 + gap
    // Rounded-bar segment spanning y=16..304 so center y=160 is always inside the hit target.
    const d = `M ${x1.toFixed(2)} 16 H ${x2.toFixed(2)} V 304 H ${x1.toFixed(2)} Z`
    return { ...row, color: colors[i] || colors.at(-1), percent: ratio * 100, d }
  })
})

const activeSegment = computed(() => hovered.value !== null ? segments.value[hovered.value] || null : null)
watch(() => props.rows, () => { hovered.value = null })
function open(row) { if (!props.busy && !row.rest) emit('select', row) }
function label(row) { return `${row.name}，${formatBytes(row.bytes)}，占本页 ${row.percent.toFixed(1)}%${row.rest ? '，请在清单中查看' : '，点击查看'}` }
</script>
<template>
  <section class="space-map" aria-label="本页文件大小分布">
    <header class="map-heading">
      <h2>空间分布</h2>
      <span class="map-summary" aria-live="polite">
        <template v-if="activeSegment">
          <strong>{{ activeSegment.name }}</strong> · {{ formatBytes(activeSegment.bytes) }} · {{ activeSegment.percent.toFixed(1) }}%
        </template>
        <template v-else-if="ready">
          本页共 <strong>{{ formatBytes(total) }}</strong> · {{ rows.length }} 项
        </template>
        <template v-else>等你开始统计</template>
      </span>
    </header>
    <div class="map-bar-shell">
      <svg viewBox="0 0 1000 320" preserveAspectRatio="none" class="map-sectors" role="group" aria-label="点击图块查看对应项目">
        <rect v-if="!segments.length" x="0" y="16" width="1000" height="288" rx="48" fill="var(--panel-2)" />
        <path
          v-for="(row, i) in segments"
          :key="row.path || row.name"
          :d="row.d"
          :fill="row.color"
          :class="{ highlighted: hovered === i, dimmed: hovered !== null && hovered !== i }"
          role="button"
          :tabindex="busy ? -1 : 0"
          :aria-disabled="busy || row.rest"
          :aria-label="label(row)"
          @mouseenter="hovered = i"
          @mouseleave="hovered = null"
          @focus="hovered = i"
          @blur="hovered = null"
          @click="open(row)"
          @keydown.enter.prevent="open(row)"
          @keydown.space.prevent="open(row)"
        ><title>{{ label(row) }}</title></path>
      </svg>
    </div>
    <div v-if="segments.length" class="map-legend-inline" role="list">
      <button
        v-for="(row, i) in segments"
        :key="'leg-' + (row.path || row.name)"
        type="button"
        class="map-leg-chip"
        :class="{ active: hovered === i }"
        :disabled="busy || row.rest"
        @mouseenter="hovered = i"
        @mouseleave="hovered = null"
        @click="open(row)"
      >
        <i :style="{ background: row.color }" aria-hidden="true"></i>
        <span class="leg-name">{{ row.name }}</span>
        <span class="leg-size">{{ formatBytes(row.bytes) }}</span>
      </button>
    </div>
    <p v-else-if="ready" class="map-hint">点图块查看文件，沿顶部路径返回。</p>
  </section>
</template>
<style scoped>
.space-map{min-width:0;color:var(--text)}
.map-heading{display:flex;align-items:baseline;justify-content:space-between;gap:12px;flex-wrap:wrap;margin:0 0 5px}
.map-heading h2{margin:0;font-size:13px;font-weight:600;color:var(--text)}
.map-summary{font-size:11px;color:var(--muted);font-variant-numeric:tabular-nums}
.map-summary strong{color:var(--text);font-weight:600}
.map-bar-shell{height:18px;padding:2px;background:var(--panel-2);border-radius:7px;overflow:hidden}
.map-sectors{display:block;width:100%;height:100%;border-radius:5px;overflow:hidden}
.map-sectors path{cursor:pointer;transition:opacity .16s ease,filter .16s ease;outline:none}
.map-sectors path:hover,.map-sectors path.highlighted{filter:brightness(1.1)}
.map-sectors path.dimmed{opacity:.42}
.map-sectors path:focus{outline:none}
.map-sectors path:focus-visible{stroke:var(--text);stroke-width:2px;vector-effect:non-scaling-stroke}
.map-sectors path[aria-disabled="true"]{cursor:default}
.map-legend-inline{display:flex;flex-wrap:nowrap;overflow:hidden;gap:12px;margin-top:6px}
.map-leg-chip{display:inline-flex;align-items:center;gap:5px;padding:1px 4px;margin:-1px -4px;border:0;border-radius:6px;background:transparent;color:var(--text);font:inherit;font-size:11px;cursor:pointer;flex-shrink:0;transition:background .14s ease}
.map-leg-chip:hover:not(:disabled),.map-leg-chip.active:not(:disabled){background:var(--accent-soft)}
.map-leg-chip:disabled{cursor:default;opacity:.85}
.map-leg-chip:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
.map-leg-chip i{width:8px;height:8px;flex-shrink:0;border-radius:3px}
.leg-name{max-width:160px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-weight:500}
.leg-size{color:var(--muted);font-variant-numeric:tabular-nums;white-space:nowrap}
.map-hint{margin:9px 0 0;color:var(--muted);font-size:11px;line-height:1.6}
@media(prefers-reduced-motion:reduce){.map-sectors path,.map-leg-chip{transition:none}}
</style>
