<script setup>
import { onBeforeUnmount, onMounted, ref } from 'vue'
import { ElMessageBox } from 'element-plus'
import FileActionMenu from './FileActionMenu.vue'
const emit = defineEmits(['changed'])
const api = window.trashVoidAPI
const visible = ref(false), loading = ref(false), restoring = ref(''), records = ref([]), warnings = ref([]), error = ref(''), result = ref(null), selectedId = ref('')
let request = 0
const statusText = { restored: '已恢复', partial: '文件已恢复，回收站列表还未更新完', 'already-present': '原设置记录已存在，未覆盖', conflict: '原位置已有内容，已跳过', missing: '回收站中未找到备份', changed: '备份内容已变化，已跳过', 'unsafe-path': '原目录或路径已变化，已跳过', error: '未能恢复，请保留记录后重试' }
function message(e) { return String(e.message || '恢复记录暂时无法读取。').replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '') }
async function load() {
  const current = ++request
  loading.value = true; error.value = ''
  try { const data = await api.uninstallRecoveryHistory(); if (current === request) { records.value = data.records; warnings.value = data.warnings || [] } }
  catch (e) { if (current === request) error.value = message(e) }
  finally { if (current === request) loading.value = false }
}
function open(event) { if (restoring.value) { visible.value = true; return }; visible.value = true; selectedId.value = event.detail?.id || ''; result.value = null; load() }
async function restore(item) {
  if (restoring.value) return
  try { await ElMessageBox.confirm('只还原这次残留处理，不会重新安装应用。文件需仍在回收站；已有文件和设置记录会跳过，不会覆盖。', '恢复 ' + item.name, { confirmButtonText: '开始恢复', cancelButtonText: '取消', type: 'warning' }) } catch { return }
  restoring.value = item.id; error.value = ''; result.value = null
  try {
    result.value = await api.restoreUninstallResidue(item.id)
    emit('changed'); window.dispatchEvent(new CustomEvent('trashvoid-applications-changed', { detail: { status: 'restored', reference: { source: 'recovery' } } }))
    await load()
  } catch (e) { error.value = message(e) }
  finally { restoring.value = '' }
}
onMounted(() => window.addEventListener('trashvoid-open-recovery', open))
onBeforeUnmount(() => { request++; window.removeEventListener('trashvoid-open-recovery', open) })
</script>

<template>
  <el-dialog v-model="visible" title="清理恢复记录" width="min(820px, 96vw)" :close-on-click-modal="false" :close-on-press-escape="!restoring" :show-close="!restoring">
    <p class="recovery-note">文件备份位于系统回收站，软件设置的备份已加密保存在这台电脑上。这里只还原 TV 清理的残留。</p>
    <el-skeleton v-if="loading" :rows="3" animated />
    <div v-else class="recovery-table data-table">
      <div class="data-head"><span>应用 / 时间</span><span>文件</span><span>设置记录</span><span>待确认或恢复</span><span>操作</span></div>
      <div v-for="item in records" :key="item.id" class="data-row" :class="{ selected: item.id === selectedId }">
        <div class="data-cell"><strong class="data-title">{{ item.name }}</strong><span class="data-subtitle">{{ new Date(item.createdAt).toLocaleString('zh-CN', { hour12: false }) }}</span></div>
        <span>{{ item.files }}</span><span>{{ item.registry }}</span><span>{{ item.pending }} 项{{ item.incomplete ? '（未完成记录）' : '' }}</span>
        <div class="data-actions"><FileActionMenu :context="item.name"><el-button size="small" :disabled="!item.pending || !!restoring" :loading="restoring === item.id" @click="restore(item)">{{ item.pending ? '恢复' : '已恢复' }}</el-button></FileActionMenu></div>
      </div>
      <p v-if="!records.length" class="data-empty">还没有残留清理恢复记录。</p>
    </div>
    <p v-for="warning in warnings" :key="warning" class="recovery-warning">{{ warning }}</p>
    <p v-if="error" class="recovery-warning" role="alert">{{ error }}</p>
    <div v-if="result" class="recovery-result"><p>已恢复 {{ result.restored }} 项，{{ result.skipped }} 项已跳过。</p><details><summary>查看逐项结果</summary><p v-for="(item, index) in result.results" :key="index">{{ item.name }}：{{ statusText[item.status] || item.status }}</p></details></div>
    <template #footer><el-button :disabled="!!restoring" @click="load">刷新记录</el-button><el-button :disabled="!!restoring" @click="visible = false">关闭</el-button></template>
  </el-dialog>
</template>

<style scoped>
.recovery-note{font-size:13px;line-height:1.6;color:var(--muted)}.recovery-table{--data-columns:minmax(240px,1fr) 60px 65px 130px 75px;--data-min-width:650px;max-height:400px;overflow:auto}.recovery-table .selected{background:#edf9f3}.recovery-warning{color:#ae4653;font-size:13px}.recovery-result{margin-top:14px;line-height:1.6;font-size:13px}.recovery-result summary{cursor:pointer}
</style>
