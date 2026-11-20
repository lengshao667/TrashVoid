<script setup>
import { formatBytes } from '../utils/space-summary.mjs'
defineProps({ value: { type: Object, default: null } })
</script>

<template>
  <section v-if="value && value.status !== 'not-applicable'" class="disk-space-change" aria-label="磁盘可用空间变化" aria-live="polite">
    <strong>磁盘可用空间变化</strong>
    <p v-for="row in value.drives" :key="row.drive">
      {{ row.drive }}
      <template v-if="row.changeBytes === null">本次未能读取，不能确认可用空间是否变化。</template>
      <template v-else-if="row.changeBytes > 0">可用空间多出 {{ formatBytes(row.changeBytes) }}</template>
      <template v-else-if="row.changeBytes < 0">可用空间少了 {{ formatBytes(-row.changeBytes) }}</template>
      <template v-else>可用空间没有变化</template>
    </p>
    <small>文件先进入回收站，清空回收站后才真正腾出空间；这里的读数是整块磁盘的前后对比，其他软件的下载或写入也会影响结果。</small>
  </section>
</template>

<style scoped>
.disk-space-change{width:100%;max-width:720px;text-align:left;padding:12px 16px;margin:8px 0 18px;border-left:2px solid var(--accent);background:var(--panel-2);box-sizing:border-box;overflow-wrap:anywhere}
.disk-space-change strong{font-size:13px}.disk-space-change p{font-size:13px;line-height:1.6;margin:4px 0}.disk-space-change small{display:block;color:var(--muted);font-size:12px;line-height:1.6}
</style>
