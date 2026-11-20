<script setup>
import { computed, ref, watch } from 'vue'
import { formatBytes } from '../utils/space-summary.mjs'
const props = defineProps({ samples: { type: Array, default: () => [] }, busy: Boolean, truncated: Boolean })
const active = ref(null)
const samples = computed(() => props.samples.filter(p => Number.isFinite(p.at)).slice().sort((a,b) => a.at-b.at))
const measured = computed(() => samples.value.filter(p => Number.isFinite(p.usedBytes) && p.usedBytes >= 0))
const extent = computed(() => { const values = measured.value.map(p => p.usedBytes); const low = Math.min(...values), high = Math.max(...values), pad = Math.max((high-low)*.12, 1024 ** 3); return { low: Math.max(0,low-pad), high: high+pad } })
const points = computed(() => samples.value.map(p => ({ ...p, x: samples.value.length === 1 ? 320 : 8 + (p.at-samples.value[0].at)/Math.max(1,samples.value.at(-1).at-samples.value[0].at)*624,
  y: Number.isFinite(p.usedBytes) && p.usedBytes >= 0 ? 170-(p.usedBytes-extent.value.low)/Math.max(1,extent.value.high-extent.value.low)*156 : null })))
const line = computed(() => { let gap = true; return points.value.map(p => { if(p.y === null){gap=true;return ''}const command=gap?'M':'L';gap=false;return `${command}${p.x},${p.y}` }).join(' ') })
const shown = computed(() => active.value === null ? measured.value.at(-1) : points.value[active.value])
const stamp = at => new Date(at).toLocaleString('zh-CN', { month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit',hour12:false })
watch(() => props.samples, () => { active.value = null })
</script>
<template>
  <section class="monitor-trend" aria-label="磁盘已用空间历史折线图">
    <header><h2>占用变化</h2><span v-if="shown" aria-live="polite">{{ stamp(shown.at) }} · {{ formatBytes(shown.usedBytes) }}</span><span v-else>{{ busy ? '正在读取记录…' : '暂无容量记录' }}</span></header>
    <div v-if="measured.length" class="trend-stage"><div class="trend-y"><span>{{ formatBytes(extent.high) }}</span><span>{{ formatBytes(extent.low) }}</span></div><div class="trend-plot"><svg viewBox="0 0 640 190" preserveAspectRatio="none" role="group" aria-label="按实际检查时间连接的已用容量"><path d="M0 14H640M0 92H640M0 170H640" fill="none" stroke="var(--line)" stroke-width="1"/><path :d="line" fill="none" stroke="var(--accent)" stroke-width="2.5" vector-effect="non-scaling-stroke"/><template v-for="(p,i) in points" :key="p.at + ':' + i"><g v-if="p.y !== null" role="button" tabindex="0" :aria-label="stamp(p.at) + '，已用' + formatBytes(p.usedBytes)" @mouseenter="active=i" @mouseleave="active=null" @focus="active=i" @blur="active=null" @click="active=i" @keydown.enter.prevent="active=i" @keydown.space.prevent="active=i"><circle :cx="p.x" :cy="p.y" r="10" fill="transparent"/><circle :cx="p.x" :cy="p.y" :r="active===i?5:3" fill="var(--accent)"/></g></template></svg><div class="trend-x"><span>{{ stamp(samples[0].at) }}</span><span v-if="samples.length>1">{{ stamp(samples.at(-1).at) }}</span></div></div></div>
    <div v-else class="trend-empty">完成检查后，这里会留下真实的容量记录。</div>
    <p>{{ measured.length === 1 ? '已有 1 次记录，下次检查后连接成线。' : truncated ? '仅显示最近 512 次检查；记录缺失处不连线。' : '按检查时间记录磁盘已用空间；记录缺失处不连线。' }}</p>
  </section>
</template>
<style scoped>
.monitor-trend{min-width:0;color:var(--text)}header{display:flex;justify-content:space-between;align-items:baseline;gap:12px;flex-wrap:wrap;margin-bottom:14px}h2{font-size:15px;font-weight:600;margin:0}header span,p,.trend-y,.trend-x{font-size:11px;color:var(--muted);line-height:1.6}.trend-stage{display:flex;gap:12px}.trend-y{width:65px;flex-shrink:0;display:flex;flex-direction:column;justify-content:space-between;padding:8px 0 26px;font-variant-numeric:tabular-nums}.trend-plot{flex:1;min-width:0}.trend-plot svg{display:block;width:100%;height:176px;overflow:visible}.trend-plot g{cursor:crosshair}.trend-plot g:focus-visible{outline:none}.trend-plot g:focus-visible circle:last-child{stroke:var(--text);stroke-width:2}.trend-x{display:flex;justify-content:space-between;gap:12px;margin-top:3px}.trend-empty{display:flex;align-items:center;justify-content:center;min-height:176px;background:var(--panel-2);border-radius:8px;font-size:12px;color:var(--muted);padding:18px}p{margin:10px 0 0}@media(max-width:700px){.trend-y{width:58px}.trend-stage{gap:8px}}
</style>
