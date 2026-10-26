<script setup>
import { onMounted, onBeforeUnmount, ref } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import { formatBytes } from '../utils/space-summary.mjs'
const info = ref({ bytes: 0, busy: false }), clearing = ref(false), error = ref('')
const api = window.trashVoidAPI
let timer, disposed = false
async function refresh() {
  clearTimeout(timer)
  if (!api?.scanRecordInfo) return
  try { info.value = await api.scanRecordInfo(); error.value = '' }
  catch (e) { error.value = e.message || '扫描记录占用未能读取。' }
  finally { if (!disposed) timer = setTimeout(refresh, info.value.busy ? 1000 : 5000) }
}
const stop = api?.onUnifiedScanProgress?.(() => refresh())
onMounted(refresh); onBeforeUnmount(() => { disposed = true; clearTimeout(timer); stop?.() })
async function clear() {
  if (info.value.busy || clearing.value) return
  try { await ElMessageBox.confirm('只清除新范围扫描的文件记录和分析结果。旧全盘记录、实际文件、应用、设置、磁盘检查历史和清理恢复记录都会保留。清除后不会自动扫描，下次由你选择范围并开始。', '清除扫描记录', { confirmButtonText: '清除记录', cancelButtonText: '取消', type: 'warning' }) }
  catch { return }
  clearing.value = true
  try { await api.clearScanRecords(); ElMessage.success('范围记录已清除，不会自动重建。'); await refresh() }
  catch (e) { ElMessage.error(e.message || '扫描记录未能全部清除，请稍后重试。') }
  finally { clearing.value = false }
}
</script>
<template>
  <section class="scan-record-settings" aria-label="扫描记录">
    <div><strong>扫描记录</strong><span>占用 {{ formatBytes(info.bytes) }}</span></div>
    <p>保存所选范围的文件位置和大小，不保存文件正文。只在你开始检查时扫描，清除记录也不会自动扫描。</p>
    <p v-if="info.legacyBytes > 0">旧全盘记录已停用并保留，占用 {{ formatBytes(info.legacyBytes) }}。此按钮不会清除旧记录。</p>
    <p v-if="info.legacyWarning" role="status">{{ info.legacyWarning }}</p>
    <el-button size="small" :disabled="info.busy || !api?.clearScanRecords || Boolean(error)" :loading="clearing" @click="clear">清除扫描记录</el-button>
    <small v-if="info.busy">请先停止扫描，或等待扫描结束。</small>
    <p v-if="error" role="alert">{{ error }}</p>
  </section>
</template>
<style scoped>
.scan-record-settings{padding:14px 0;border-block:1px solid var(--line);font-size:13px;margin:12px 0}.scan-record-settings>div{display:flex;justify-content:space-between;gap:12px;flex-wrap:wrap}.scan-record-settings p,.scan-record-settings small{font-size:12px;line-height:1.65;color:var(--muted)}.scan-record-settings small{display:block;margin-top:6px}.scan-record-settings [role=alert]{color:var(--red)}
</style>
