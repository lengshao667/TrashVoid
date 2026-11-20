<script setup>
import { locatePath } from '../utils/file-actions.mjs'
import { plainLanguage } from '../utils/plain-language.mjs'
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { formatBytes } from '../utils/space-summary.mjs'
import UninstallResiduePanel from './UninstallResiduePanel.vue'
import FileActionMenu from './FileActionMenu.vue'
import ScanProgress from './ScanProgress.vue'
import { applicationReference } from '../utils/ipc-payloads.mjs'
const emit = defineEmits(['changed'])
const api = window.trashVoidAPI
const visible = ref(false), state = ref('idle'), selection = ref(null), preview = ref(null), job = ref(null), error = ref(''), remainder = ref(null), checkingRemainder = ref(false)
const residueBusy = ref(false)
const inspectedJobId = ref('')
const stoppingPreparation = ref(false)
let timer, request = 0
const busy = computed(() => residueBusy.value || ['preparing', 'starting', 'running'].includes(state.value))
const title = computed(() => { const name = preview.value?.name || selection.value?.name; const base = name ? ' · ' + name : ' 应用'; return job.value?.state === 'removed' ? `卸载完成${base}` : `卸载${base}` })
function clearTimer() { clearTimeout(timer); timer = null }
function errorText(error, fallback) { return String(error?.message || fallback).replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '') }
async function begin(event) {
  if (job.value?.state === 'running') { visible.value = true; poll(); return }
  if (busy.value) return
  const current = ++request
  clearTimer()
  selection.value = event.detail
  visible.value = true; state.value = 'preparing'; preview.value = job.value = remainder.value = null; error.value = ''; checkingRemainder.value = false
  inspectedJobId.value = ''
  try {
    if (!api?.prepareApplicationUninstall) throw new Error('请在更新后的桌面版使用卸载功能。')
    const result = await api.prepareApplicationUninstall(applicationReference(selection.value.reference))
    if (current !== request) return
    preview.value = result; state.value = result.available === false ? 'unavailable' : 'ready'
  } catch (e) { if (current === request) { error.value = errorText(e, '无法准备卸载。'); state.value = 'error' } }
}
function updateJob(result) {
  job.value = result; state.value = result.state
  if (result.canInspectRemainder && inspectedJobId.value !== result.id) { inspectedJobId.value = result.id; inspectRemainder() }
  if (result.state !== 'running') {
    const detail = { reference: selection.value.reference, status: result.state }
    emit('changed', detail)
    window.dispatchEvent(new CustomEvent('trashvoid-applications-changed', { detail }))
  }
}
async function poll(recheck = false) {
  clearTimer()
  const current = request
  try {
    const result = await api.applicationUninstallStatus(job.value.id, recheck)
    if (current !== request) return
    error.value = ''; updateJob(result)
    if (result.state === 'running') timer = setTimeout(() => poll(), 1200)
  } catch (e) { if (current === request) { state.value = 'poll-error'; error.value = errorText(e, '无法读取卸载结果，请重新检查。') } }
}
async function execute() {
  if (state.value !== 'ready') return
  state.value = 'starting'; error.value = ''
  try {
    updateJob(await api.executeApplicationUninstall(preview.value.token))
    if (job.value.state === 'running') timer = setTimeout(() => poll(), 800)
  } catch (e) { error.value = errorText(e, '未能启动卸载。'); state.value = 'error' }
  finally { stoppingPreparation.value = false }
}
async function stopPreparation() {
  if (stoppingPreparation.value || state.value !== 'starting') return
  stoppingPreparation.value = true
  try {
    const result = await api.cancelUninstallPreparation()
    if (!result.stopped) error.value = '卸载程序已经启动，请等待程序完成。'
  } catch (e) { stoppingPreparation.value = false; error.value = errorText(e, '停止请求没有成功，请重试。') }
}
function stopRemainder() { api?.cancelAdvancedScan?.('residue') }
async function inspectRemainder() {
  if (checkingRemainder.value || residueBusy.value || !job.value?.canInspectRemainder) return
  const current = request
  checkingRemainder.value = true
  try { const result = await api.applicationUninstallRemainder(job.value.id); if (current === request) remainder.value = result }
  catch (e) { if (current === request) remainder.value = { state: 'skipped', message: errorText(e, '未能读取原安装目录。') } }
  finally { if (current === request) checkingRemainder.value = false }
}
function openResiduePage() {
  const historyId = job.value?.historyId
  close()
  window.dispatchEvent(new CustomEvent('trashvoid-open-leftovers', { detail: { historyId } }))
}
function close() { if (!busy.value) { stopRemainder(); request++; clearTimer(); visible.value = false } }
function retryPreparation() { begin({ detail: selection.value }) }
function residueChanged() { emit('changed'); window.dispatchEvent(new CustomEvent('trashvoid-applications-changed', { detail: { status: 'residue-cleaned' } })) }
onMounted(() => window.addEventListener('trashvoid-uninstall-request', begin))
onBeforeUnmount(() => { stopRemainder(); request++; clearTimer(); window.removeEventListener('trashvoid-uninstall-request', begin) })
</script>

<template>
  <el-dialog :model-value="visible" :title="title" :width="remainder?.items?.length ? 'min(1000px, 96vw)' : '510px'" :close-on-click-modal="false" :close-on-press-escape="!busy" :show-close="!busy" @close="close">
    <div class="uninstall-body">
      <p v-if="state === 'preparing'">正在确认应用的安装信息…</p>
      <template v-if="preview">
        <p class="uninstall-meta">{{ [preview.publisher, preview.version].filter(Boolean).join(' · ') }}</p>
        <p v-if="state === 'ready'">{{ plainLanguage(preview.description) }}</p>
        <p v-if="preview.kind !== 'appx' && preview.scopePath" class="uninstall-path">卸载前只核对这个应用目录：{{ preview.scopePath }}。不会扫描整个磁盘。</p>
      </template>
      <el-progress v-if="busy" :percentage="100" indeterminate :show-text="false" />
      <p v-if="state === 'starting'">正在核对原安装目录，完成后再启动卸载程序…</p>
      <el-button v-if="state === 'starting'" size="small" :disabled="stoppingPreparation" @click="stopPreparation">{{ stoppingPreparation ? '正在停止检查…' : '停止检查，不启动卸载' }}</el-button>
      <p v-else-if="job" :class="{ 'uninstall-success': job.state === 'removed' }">{{ plainLanguage(job.message) }}</p>
      <p v-if="job?.historyWarning" class="uninstall-error" role="status">{{ job.historyWarning }}</p>
      <ScanProgress v-if="checkingRemainder" label="正在检查卸载后留下的文件，不会自动删除…" />
      <el-button v-if="checkingRemainder" size="small" @click="stopRemainder">停止残留检查</el-button>
      <p v-if="error" class="uninstall-error" role="alert">{{ error }}</p>
      <div v-if="state === 'unavailable'" class="uninstall-remainder" role="status">
        <p><strong>{{ preview.diagnostic.title }}</strong></p>
        <p>{{ plainLanguage(preview.diagnostic.message) }}</p>
        <p v-if="preview.diagnostic.nextStep">{{ plainLanguage(preview.diagnostic.nextStep) }}</p>
        <details v-if="preview.diagnostic.evidence?.length"><summary>查看位置详情</summary><p v-for="item in preview.diagnostic.evidence" :key="item" class="uninstall-path">{{ item }}</p></details>
        <FileActionMenu v-if="preview.diagnostic.openPath" :context="preview.name"><el-button size="small" @click="locatePath(preview.diagnostic.openPath)">查看原位置</el-button></FileActionMenu>
      </div>
      <UninstallResiduePanel v-if="remainder?.items" :preview="remainder" @busy="residueBusy = $event" @changed="residueChanged" @rescan="inspectRemainder" />
      <div v-else-if="remainder" class="uninstall-remainder">
        <p>{{ remainder.message }}</p>
        <template v-if="remainder.state === 'found'">
          <p>{{ remainder.partial ? '已检查至少 ' : '包含 ' }}{{ remainder.files }} 个文件，{{ formatBytes(remainder.bytes) }}</p>
          <p class="uninstall-path">{{ remainder.path }}</p>
          <FileActionMenu :context="remainder.name"><el-button size="small" @click="locatePath(remainder.path)">打开位置</el-button></FileActionMenu>
        </template>
      </div>
    </div>
    <template #footer>
      <el-button v-if="!busy" @click="close">{{ state === 'ready' ? '取消' : '关闭' }}</el-button>
      <el-button v-if="state === 'ready'" type="danger" @click="execute">开始卸载</el-button>
      <el-button v-if="job && !busy && state !== 'removed'" :disabled="state === 'starting'" @click="poll(true)">重新检查</el-button>
      <el-button v-if="job?.canInspectRemainder && !remainder?.items?.length" :disabled="residueBusy" :loading="checkingRemainder" @click="inspectRemainder">扫描卸载残留</el-button>
      <el-button v-if="job?.historyId" type="primary" :disabled="residueBusy || checkingRemainder" @click="openResiduePage">在卸载残留页查看</el-button>
      <el-button v-if="state === 'unavailable'" @click="retryPreparation">重新检查入口</el-button>
    </template>
  </el-dialog>
</template>

<style scoped>
.uninstall-body{color:var(--text);line-height:1.65;font-size:14px}.uninstall-meta{color:var(--muted);font-size:12px;margin-top:0;overflow-wrap:anywhere}.uninstall-error{color:#b13e4d}.uninstall-success{color:var(--green-soft);font-weight:700}.uninstall-remainder{margin-top:18px;padding:12px;border:1px solid var(--line);background:#f5f9fc;border-radius:6px}.uninstall-remainder p{margin:0 0 8px}.uninstall-path{font-size:12px;overflow-wrap:anywhere;color:var(--muted)}
</style>
