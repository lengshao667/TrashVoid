<script setup>
import { onMounted, onBeforeUnmount, ref } from 'vue'
import { ElMessageBox } from 'element-plus'
import { formatBytes } from '../utils/space-summary.mjs'
const info = ref({ bytes: 0, busy: false }), running = ref(false), error = ref(''), message = ref('')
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
async function deleteAll() {
  if (info.value.busy || running.value || !api?.clearScanRecords) return
  try {
    await ElMessageBox.confirm(
      '将删除日常审查清单、扫描与分析缓存，以及审查与清理历史。磁盘监管、卸载恢复记录、你的文件、忽略项和设置会保留。',
      '全部删除',
      { confirmButtonText: '全部删除', cancelButtonText: '取消', type: 'warning' }
    )
  } catch { return }
  running.value = true
  message.value = ''
  try {
    await api.clearScanRecords(true)
    message.value = '审查清单、扫描缓存和审查与清理历史已删除。'
  } catch (e) {
    message.value = e.message || '记录未能全部删除，请稍后重试。'
  } finally {
    await refresh()
    running.value = false
  }
}
async function tidy() {
  if (info.value.busy || running.value) return
  try {
    await ElMessageBox.confirm(
      '会删除已扫过的文件清单和分析结果，并把退役的旧全盘索引与闲置超过30天的缓存移入回收站。你的文件、磁盘监管、卸载恢复记录、忽略项和设置会保留；清除后需要重新扫描才会有结果。',
      '整理记录',
      { confirmButtonText: '开始整理', cancelButtonText: '取消', type: 'warning' }
    )
  } catch { return }
  running.value = true
  message.value = ''
  const before = Number(info.value.recordBytes ?? info.value.bytes) || 0
  try {
    const parts = []
    if (api?.maintainRecords) {
      const result = await api.maintainRecords()
      // Saying "0 组记录，共 0 B" when nothing was old enough only adds noise.
      if (Number(result.recycledCount) > 0) parts.push(`已移入回收站 ${result.recycledCount} 组记录，共 ${formatBytes(result.recycledBytes)}`)
      if (result.warnings?.length) parts.push(`${result.warnings.length} 项无法确认或未能整理，已保留`)
    }
    if (api?.clearScanRecords) {
      await api.clearScanRecords()
      await refresh()
      const after = Number(info.value.recordBytes ?? info.value.bytes) || 0
      const freed = Math.max(0, before - after)
      // Nothing to free is normal: the current session keeps its own index open.
      parts.push(freed > 0 ? `范围记录已清除，释放 ${formatBytes(freed)}，不会自动重建` : '没有可以清除的记录；正在使用的部分会保留')
    }
    message.value = parts.join('；') + '。'
    await refresh()
  } catch (e) { message.value = e.message || '记录未能整理，请稍后重试。' }
  finally { running.value = false }
}
</script>
<template>
  <section class="scan-record-settings" aria-label="扫描记录">
    <div><strong>清单与记录</strong><span>已确认占用 {{ formatBytes(info.recordBytes ?? info.bytes) }}</span></div>
    <el-button size="small" :disabled="info.busy || Boolean(error) || (!api?.clearScanRecords && !api?.maintainRecords)" :loading="running" @click="tidy">整理记录</el-button>
    <el-button size="small" type="danger" plain :disabled="info.busy || running || Boolean(error) || !api?.clearScanRecords" @click="deleteAll">全部删除</el-button>
    <small v-if="info.busy">请先停止扫描，或等待扫描结束。</small>
    <p v-if="message" role="status">{{ message }}</p>
    <p v-if="error" role="alert">{{ error }}</p>
  </section>
</template>
<style scoped>
.scan-record-settings{padding:14px 0;border-block:1px solid var(--line);font-size:13px;margin:12px 0}
.scan-record-settings>div{display:flex;justify-content:space-between;gap:12px;flex-wrap:wrap;margin-bottom:10px}
.scan-record-settings :deep(.el-button){margin-top:2px}
.scan-record-settings p,.scan-record-settings small{font-size:12px;line-height:1.65;color:var(--muted)}
.scan-record-settings small{display:block;margin-top:6px}
.scan-record-settings [role=alert]{color:var(--red)}
</style>
