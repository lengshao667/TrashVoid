<script setup>
import { computed } from 'vue'
import { Files, Document, Picture, MagicStick } from '@element-plus/icons-vue'
const props = defineProps({ mode: String, value: String, detail: String, rows: { type: Array, default: () => [] }, busy: Boolean, cleaning: Boolean })
const emit = defineEmits(['select'])
const items = computed(() => props.rows.filter(row => Number.isFinite(Number(row.bytes ?? row.added)) && Number(row.bytes ?? row.added) > 0).slice(0, 6))
const total = computed(() => items.value.reduce((n, row) => n + Number(row.bytes ?? row.added), 0))
const palette = ['#002fa7', '#476dc2', '#7895d3', '#a7bce6', '#cedaf0', '#e6ecf7']
const segments = computed(() => {
  let position = 0
  return items.value.map((row, i) => { const start = position; position += Number(row.bytes ?? row.added) / total.value * 100; return `${palette[i]} ${start}% ${position}%` }).join(',')
})
function size(value) {
  const n = Number(value) || 0
  return n >= 1024 ** 3 ? (n / 1024 ** 3).toFixed(1) + ' GB' : n >= 1024 ** 2 ? (n / 1024 ** 2).toFixed(1) + ' MB' : n.toLocaleString() + ' B'
}
</script>
<template>
  <section class="feature-graphic" :class="[mode, { cleaning }]" :aria-label="mode === 'clean' ? '已选清理内容' : mode === 'space' ? '当前页主要目录容量分布' : '当前结果中的目录增长'">
    <template v-if="mode === 'clean'">
      <div class="collect-art" aria-hidden="true"><el-icon class="paper one"><Document /></el-icon><el-icon class="paper two"><Picture /></el-icon><el-icon class="paper three"><Files /></el-icon><el-icon class="collector"><MagicStick /></el-icon></div>
      <span class="graphic-label">已选可清理</span><strong class="graphic-value">{{ value }}</strong><span class="graphic-detail">{{ detail }}</span>
    </template>
    <template v-else-if="mode === 'space'">
      <div class="capacity-ring" :style="{ background: segments ? `conic-gradient(${segments})` : 'var(--panel-2)' }" role="img" :aria-label="items.length ? items.map(row => `${row.name} ${size(row.bytes)}`).join('，') : '暂无目录容量数据'"><div><span class="graphic-label">图示目录合计</span><strong class="graphic-value">{{ size(total) }}</strong><span class="graphic-detail">{{ items.length }} 个目录</span></div></div>
      <div class="map-key"><button v-for="(row, i) in items" :key="row.path || row.name" type="button" :disabled="busy" @click="emit('select', row)"><i :style="{ background: palette[i] }" aria-hidden="true"></i><span>{{ row.name }}</span><strong>{{ size(row.bytes) }}</strong></button><p v-if="!items.length" class="graphic-detail">统计后显示目录分布</p></div>
    </template>
    <template v-else>
      <div class="growth-heading"><span class="graphic-label">当前结果中的增长分布</span><span class="graphic-detail">按目录 · {{ items.length }} 组</span></div>
      <div v-for="row in items" :key="row.path || row.name" class="growth-row"><span>{{ row.name }}</span><div class="growth-track"><i :style="{ width: `${Number(row.added ?? row.bytes) / Math.max(...items.map(item => Number(item.added ?? item.bytes))) * 100}%` }"></i></div><strong>+{{ size(row.added ?? row.bytes) }}</strong></div>
      <p v-if="!items.length" class="graphic-detail">检查后显示增长分布；首次记录用于建立基准。</p>
    </template>
  </section>
</template>
<style scoped>
.feature-graphic{min-width:0;margin:12px 0 26px;padding:22px 0;color:var(--text)}.clean{display:flex;flex-direction:column;align-items:center;justify-content:center;text-align:center;gap:9px}.graphic-label,.graphic-detail{font-size:12px;color:var(--muted);line-height:1.6}.graphic-value{font-size:32px;line-height:1.2;font-weight:500;letter-spacing:-1px;font-variant-numeric:tabular-nums}.collect-art{position:relative;width:230px;max-width:100%;height:190px;margin:0 0 20px}.collector{position:absolute;left:calc(50% - 51px);top:64px;width:102px;height:102px;border-radius:28px;background:linear-gradient(145deg,#476dc2,var(--accent));color:#fff;font-size:42px;box-shadow:0 18px 36px #002fa722}.paper{position:absolute;width:42px;height:51px;background:var(--panel);border:1px solid var(--line);border-radius:9px;font-size:24px;color:var(--accent);box-shadow:0 8px 20px #2433490c}.one{left:6px;top:25px;transform:rotate(-14deg)}.two{left:98px;top:-8px;transform:rotate(8deg)}.three{right:4px;top:36px;transform:rotate(18deg)}.cleaning .paper{animation:collect 1.8s ease-in-out infinite}.cleaning .two{animation-delay:-1.2s}.cleaning .three{animation-delay:-.6s}.space{display:grid;grid-template-columns:minmax(160px,280px) minmax(0,1fr);align-items:center;gap:42px;max-width:880px;margin:12px auto 26px}.capacity-ring{border-radius:50%;aspect-ratio:1;display:grid;place-items:center;padding:24px}.capacity-ring>div{background:var(--panel);width:100%;height:100%;border-radius:50%;display:flex;flex-direction:column;justify-content:center;align-items:center;gap:7px}.capacity-ring .graphic-value{font-size:26px}.map-key{min-width:0}.map-key button{display:flex;align-items:center;gap:12px;width:100%;border:0;border-bottom:1px solid var(--line);background:none;padding:15px 0;text-align:left;font:inherit;color:var(--text);cursor:pointer}.map-key button:focus-visible{outline:2px solid var(--accent);outline-offset:3px}.map-key button span{flex:1;overflow-wrap:anywhere}.map-key i{width:8px;height:8px;border-radius:3px;flex-shrink:0}.map-key strong{font-size:12px;font-weight:500;white-space:nowrap}.growth-heading{display:flex;justify-content:space-between;gap:12px;margin-bottom:20px}.growth-row{display:grid;grid-template-columns:minmax(90px,180px) minmax(0,1fr) 95px;align-items:center;gap:20px;margin:16px 0;font-size:12px}.growth-row>span{overflow-wrap:anywhere}.growth-row strong{text-align:right;font-weight:500;font-variant-numeric:tabular-nums}.growth-track{height:9px;background:var(--panel-2);border-radius:5px}.growth-track i{display:block;height:100%;background:var(--accent);border-radius:5px;transition:width .25s ease}.growth{border-bottom:1px solid var(--line)}@keyframes collect{50%{translate:0 -5px}}@media(prefers-reduced-motion:reduce){.cleaning .paper{animation:none}.growth-track i{transition:none}}@media(max-width:700px){.space{grid-template-columns:1fr;gap:14px}.capacity-ring{width:230px;max-width:100%;margin:auto}.growth-row{grid-template-columns:minmax(65px,1fr) minmax(0,1fr) 80px;gap:10px}.graphic-value{font-size:27px}}
</style>
