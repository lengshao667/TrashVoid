<script setup>
import { computed, ref, watch } from 'vue'
import { formatBytes } from '../utils/space-summary.mjs'
const props = defineProps({ rows: { type: Array, default: () => [] }, ready: Boolean, busy: Boolean })
const emit = defineEmits(['select'])
const hovered = ref(null)
const positive = computed(() => props.rows.filter(row => Number.isFinite(Number(row.bytes)) && Number(row.bytes) > 0).slice().sort((a, b) => b.bytes - a.bytes))
const total = computed(() => positive.value.reduce((sum, row) => sum + Number(row.bytes), 0))
const colors = ['#002fa7', '#476dc2', '#7895d3', '#a7bce6', '#b8c9e9', '#cedaf0', '#e6ecf7']
const segments = computed(() => {
  const items = positive.value.slice(0, 6)
  if (positive.value.length > 6) items.push({ name: '其余 ' + (positive.value.length - 6) + ' 项', bytes: positive.value.slice(6).reduce((sum, row) => sum + Number(row.bytes), 0), rest: true })
  let angle = -90
  const point = (radius, degrees) => { const radians = degrees * Math.PI / 180; return [160 + radius * Math.cos(radians), 160 + radius * Math.sin(radians)].join(' ') }
  return items.map((row, i) => {
    const span = Number(row.bytes) / total.value * 360, start = angle, end = start + span - Math.min(2, span / 5)
    angle += span
    return { ...row, color: colors[i], percent: Number(row.bytes) / total.value * 100,
      d: `M ${point(137, start)} A 137 137 0 ${end - start > 180 ? 1 : 0} 1 ${point(137, end)} L ${point(99, end)} A 99 99 0 ${end - start > 180 ? 1 : 0} 0 ${point(99, start)} Z` }
  })
})
watch(() => props.rows, () => { hovered.value = null })
function open(row) { if (!props.busy && !row.rest) emit('select', row) }
function label(row) { return `${row.name}，${formatBytes(row.bytes)}，占本页 ${row.percent.toFixed(1)}%${row.rest ? '，请在清单中查看' : '，点击查看'}` }
</script>
<template>
  <section class="space-map" aria-label="本页文件大小分布">
    <header class="map-heading"><h2>空间分布</h2><span>{{ ready ? rows.length + ' 项 · 当前页' : '等你开始统计' }}</span></header>
    <div class="map-canvas">
      <svg viewBox="0 0 320 320" class="map-sectors" role="group" aria-label="点击图块查看对应项目">
        <circle v-if="!segments.length" cx="160" cy="160" r="118" fill="none" stroke="var(--panel-2)" stroke-width="38" />
        <path v-for="(row, i) in segments" :key="row.path || row.name" :d="row.d" :fill="row.color" :class="{ highlighted: hovered === i }" role="button" :tabindex="busy ? -1 : 0" :aria-disabled="busy || row.rest" :aria-label="label(row)" @mouseenter="hovered = i" @mouseleave="hovered = null" @focus="hovered = i" @blur="hovered = null" @click="open(row)" @keydown.enter.prevent="open(row)" @keydown.space.prevent="open(row)"><title>{{ label(row) }}</title></path>
      </svg>
      <div class="map-center" aria-live="polite"><span class="map-center-label">{{ hovered !== null && segments[hovered] ? segments[hovered].name : '本页文件大小' }}</span><strong>{{ hovered !== null && segments[hovered] ? formatBytes(segments[hovered].bytes) : ready ? formatBytes(total) : '—' }}</strong><span v-if="hovered !== null && segments[hovered]">占本页 {{ segments[hovered].percent.toFixed(1) }}%</span><span v-if="hovered === null">{{ ready ? '点一块，继续查看' : '先统计，再看分布' }}</span></div>
    </div>
    <p class="map-hint">点图块查看文件，沿顶部路径返回。{{ positive.length > 6 ? '其余项目合并显示。' : '' }}</p>
  </section>
</template>
<style scoped>
.space-map{min-width:0;color:var(--text)}.map-heading{display:flex;align-items:baseline;justify-content:space-between;gap:12px;margin:0 0 6px}.map-heading h2{margin:0;font-size:15px;font-weight:600}.map-heading>span{font-size:11px;color:var(--muted);white-space:nowrap}.map-canvas{position:relative;aspect-ratio:1;width:100%;max-width:340px;margin:0 auto}.map-sectors{display:block;width:100%;height:100%;overflow:visible}.map-sectors path{cursor:pointer;transition:opacity .18s,filter .18s}.map-sectors path:hover,.map-sectors path.highlighted{filter:brightness(1.12)}.map-sectors path:focus-visible{outline:none;stroke:var(--text);stroke-width:2}.map-sectors path[aria-disabled="true"]{cursor:default}.map-center{position:absolute;inset:29%;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:7px;text-align:center;pointer-events:none}.map-center-label{max-width:100%;overflow-wrap:anywhere;font-size:12px;line-height:1.4;color:var(--muted);display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}.map-center strong{font-size:26px;font-weight:500;line-height:1.2;font-variant-numeric:tabular-nums;white-space:nowrap}.map-center>span:last-child{font-size:11px;color:var(--muted)}.map-center button{pointer-events:auto;border:0;background:none;padding:3px;color:var(--accent);font:inherit;font-size:11px;cursor:pointer}.map-center button:focus-visible,.map-legend button:focus-visible{outline:2px solid var(--accent);outline-offset:2px}.map-legend{display:grid;gap:2px}.map-legend button{display:flex;align-items:center;gap:9px;padding:10px 0;width:100%;border:0;border-bottom:1px solid var(--line);background:none;color:var(--text);font:inherit;font-size:12px;text-align:left;cursor:pointer}.map-legend button:disabled{cursor:default}.map-legend i{width:8px;height:8px;flex-shrink:0;border-radius:3px}.map-legend button>span{flex:1;min-width:0;overflow-wrap:anywhere}.map-legend strong{font-size:12px;font-weight:500;white-space:nowrap;font-variant-numeric:tabular-nums}.map-hint{margin:12px 0 0;color:var(--muted);font-size:11px;line-height:1.7}@media(prefers-reduced-motion:reduce){.map-sectors path{transition:none}}
</style>
