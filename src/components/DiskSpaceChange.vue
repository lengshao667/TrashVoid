<script setup>
import { formatBytes } from '../utils/space-summary.mjs'
defineProps({ value: { type: Object, default: null } })
</script>

<template>
  <section v-if="value && value.status !== 'not-applicable'" class="disk-space-change" aria-label="磁盘可用空间变化" aria-live="polite">
    <strong>磁盘可用空间变化</strong>
    <p v-for="row in value.drives" :key="row.drive">
      {{ row.drive }}
      <template v-if="row.changeBytes === null">本次未能读取，不能确认空间变化。</template>
      <template v-else-if="row.changeBytes > 0">增加 {{ formatBytes(row.changeBytes) }}</template>
      <template v-else-if="row.changeBytes < 0">减少 {{ formatBytes(-row.changeBytes) }}</template>
      <template v-else>没有变化</template>
    </p>
    <small>对比操作前后的磁盘读数，其他软件的下载或写入也会影响结果，不等于 TV 单独释放的空间。</small>
  </section>
</template>

<style scoped>
.disk-space-change{width:100%;max-width:720px;text-align:left;padding:12px 16px;margin:8px 0 18px;border-left:2px solid var(--accent);background:var(--panel-2);box-sizing:border-box;overflow-wrap:anywhere}
.disk-space-change strong{font-size:13px}.disk-space-change p{font-size:13px;line-height:1.6;margin:4px 0}.disk-space-change small{display:block;color:var(--muted);font-size:12px;line-height:1.6}
</style>
