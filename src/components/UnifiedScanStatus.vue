<script setup>
import { computed } from 'vue'
const props = defineProps({ value: { type: Object, default: null } })
defineEmits(['stop', 'retry'])
const label = computed(() => {
  const row = props.value
  if (!row) return ''
  const disk = row.root?.slice(0, 2) || ''
  if (row.state === 'scanning') return `${disk} ${row.updating ? '正在更新扫描记录' : '正在完整扫描'}，已检查 ${Number(row.files || 0).toLocaleString()} 个文件`
  if (row.state === 'complete') return `${disk} 完整扫描已完成，共 ${Number(row.files || 0).toLocaleString()} 个文件`
  if (row.state === 'partial') return `${disk} 已完成可读范围检查，${row.unreadable || 0} 个位置未读取`
  return row.message || '扫描已停止，原记录保持不变。'
})
</script>
<template>
  <section v-if="value" class="unified-scan-status" aria-label="统一扫描进度" role="status">
    <span>{{ label }}</span>
    <small v-if="value.state === 'partial' && value.message" role="alert">{{ value.message }}</small>
    <el-button v-if="value.state === 'scanning'" size="small" text @click="$emit('stop')">停止扫描</el-button>
    <el-button v-else size="small" text @click="$emit('retry')">重新完整扫描</el-button>
    <el-progress v-if="value.state === 'scanning'" :percentage="100" :indeterminate="true" :show-text="false" :stroke-width="3" />
  </section>
</template>
<style scoped>
.unified-scan-status{padding:8px var(--page-gutter);display:flex;align-items:center;flex-wrap:wrap;gap:6px 14px;background:var(--panel-2);border-bottom:1px solid var(--line);font-size:12px;color:var(--text)}.unified-scan-status>span{flex:1;min-width:180px;overflow-wrap:anywhere}.unified-scan-status .el-progress{width:100%}
</style>
