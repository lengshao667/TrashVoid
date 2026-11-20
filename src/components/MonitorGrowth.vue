<script setup>
import { computed } from 'vue'
import { formatBytes } from '../utils/space-summary.mjs'
const props = defineProps({ rows: { type: Array, default: () => [] }, busy: Boolean })
defineEmits(['select'])
const largest = computed(() => props.rows.filter(row => Number.isFinite(Number(row.added)) && Number(row.added) > 0).slice().sort((a,b) => b.added-a.added).slice(0,5))
const maximum = computed(() => Math.max(1, ...largest.value.map(row => Number(row.added))))
</script>
<template>
  <section class="monitor-growth-chart" aria-label="本页增长最多的项目">
    <header><h2>哪里增长最多</h2><span>本页前 {{ largest.length }} 项</span></header>
    <button v-for="row in largest" :key="row.path + (row.dateCategory || '')" type="button" class="growth-row" :disabled="busy" :aria-label="`${row.name}，增加${formatBytes(row.added)}，查看清单`" @click="$emit('select', row)"><span class="growth-name">{{ row.name }}<small v-if="row.dateCategory === 'uncertain'">日期待确认</small></span><span class="growth-track" aria-hidden="true"><i :style="{ width: `${Number(row.added) / maximum * 100}%` }"></i></span><strong>+{{ formatBytes(row.added) }}</strong></button>
    <p v-if="!largest.length">{{ busy ? '正在读取增长记录…' : '完成两次检查后，就能看到哪些位置增长了。' }}</p>
    <p v-else>点一项，查看增加了哪些文件。</p>
  </section>
</template>
<style scoped>
.monitor-growth-chart{min-width:0;color:var(--text)}header{display:flex;justify-content:space-between;align-items:baseline;gap:12px;margin-bottom:20px}h2{font-size:15px;font-weight:600;margin:0}header>span,p{font-size:11px;color:var(--muted);line-height:1.7}.growth-row{display:grid;grid-template-columns:minmax(90px,1fr) minmax(50px,1.3fr) 90px;align-items:center;gap:18px;width:100%;padding:13px 0;border:0;background:none;text-align:left;font:inherit;font-size:12px;color:var(--text);cursor:pointer;border-radius:6px}.growth-row:hover:not(:disabled){background:var(--accent-soft)}.growth-row:focus-visible{outline:2px solid var(--accent);outline-offset:3px}.growth-row:disabled{cursor:default}.growth-name{min-width:0;overflow-wrap:anywhere}.growth-name small{display:block;color:var(--muted);font-size:11px;margin-top:4px}.growth-track{height:9px;background:var(--panel-2);border-radius:5px}.growth-track i{display:block;height:100%;background:var(--accent);border-radius:5px;transition:width .2s ease}.growth-row strong{text-align:right;font-weight:500;font-variant-numeric:tabular-nums;white-space:nowrap}p{margin:15px 0 0}@media(prefers-reduced-motion:reduce){.growth-track i{transition:none}}@media(max-width:700px){.growth-row{grid-template-columns:minmax(80px,1fr) minmax(35px,1fr) 80px;gap:10px}}
</style>
