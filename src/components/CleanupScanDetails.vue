<script setup>
import { computed } from 'vue'
import { cleanupScanReport } from '../utils/cleanup-scan-summary.mjs'
const props = defineProps({
  rows: { type: Array, default: () => [] }, truncations: { type: Array, default: () => [] },
  readStatus: { type: Object, default: null }, ruleAudit: { type: Object, default: null },
  partial: Boolean, candidateCount: { type: Number, default: null }, selectedCount: { type: Number, default: null }
})
const report = computed(() => cleanupScanReport(props))
</script>

<template>
  <details v-if="report.sections.length" class="cleanup-scan-details">
    <summary>扫描说明<span v-if="report.hasUnreadable">（有未读取的位置）</span></summary>
    <div class="scan-reasons" role="region" aria-label="扫描范围与保留原因" tabindex="0">
      <p>只处理已选且列在本次清单中的文件。未选择的候选可在“调整项目”中查看。</p>
      <section v-for="section in report.sections" :key="section.key" :data-reason="section.key">
        <h3>{{ section.title }}</h3>
        <ul><li v-for="item in section.items" :key="item">{{ item }}</li></ul>
      </section>
      <p class="scan-count-note">同一文件可能有多个保留原因，这里的检查记录不相加当作文件总数。</p>
    </div>
  </details>
</template>

<style scoped>
.cleanup-scan-details{margin:0 0 14px;font-size:12px;line-height:1.7;color:var(--muted)}
summary{width:fit-content;max-width:100%;color:var(--accent);cursor:pointer;overflow-wrap:anywhere}
.scan-reasons{max-height:min(320px,45vh);overflow:auto;padding:8px 6px 0 0}
.scan-reasons p{margin:0 0 7px}.scan-reasons section+section{margin-top:9px}
h3{margin:0 0 3px;font-size:12px;font-weight:600;color:var(--text)}
ul{margin:0;padding-left:18px}li{overflow-wrap:anywhere}.scan-count-note{font-size:11px}
summary:focus-visible,.scan-reasons:focus-visible{outline:2px solid var(--accent);outline-offset:3px}
</style>
