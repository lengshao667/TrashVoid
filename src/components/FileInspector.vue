<script setup>
import { locatePath, confirmFileTrash, notifyTrashed } from '../utils/file-actions.mjs'
import { FILE_TRASH_LABEL, actionError } from '../utils/file-action-copy.mjs'
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import InlineAiExplanation from './InlineAiExplanation.vue'
import FileActionMenu from './FileActionMenu.vue'
import ScanProgress from './ScanProgress.vue'
import { corePurpose, aiExplanationParts, coreAdvice, cleaningConclusion } from '../utils/core-explanation.mjs'
import { aiRequestScope, aiTargetKey } from '../utils/ai-request-scope.mjs'
const props = defineProps({ disabled: Boolean, initialPath: { type: String, default: '' } })
const emit = defineEmits(['changed', 'started'])
const target = ref('')
const item = ref(null)
const busy = ref(false)
const inspecting = ref(false)
const inspectionCancelling = ref(false)
let inspectionRevision = 0, activeInspectionId = ''
const error = ref('')
const moved = ref(false)
const folderSizeBusy = ref(false)
const folderSizeCancelling = ref(false)
const folderSizeProgress = ref(null)
const aiAnswer = ref(null)
const aiCopy = computed(() => aiExplanationParts(aiAnswer.value?.id === item.value?.id ? aiAnswer.value?.text : '', { fallbackAnalysis: item.value?.what, fallbackAdvice: item.value ? coreAdvice(item.value) : '' }))
const aiPurpose = computed(() => aiCopy.value.analysis)
const purpose = computed(() => aiPurpose.value || corePurpose(item.value?.what) || '具体用途暂未确认。')
const api = window.trashVoidAPI
const stopFolderSizeProgress = api?.onFolderSizeProgress?.(progress => {
  if (progress.id === item.value?.id) folderSizeProgress.value = progress
})
function size(bytes) {
  if (bytes == null) return '大小未知'
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  let value = bytes, i = 0
  while (value >= 1024 && i < 4) { value /= 1024; i++ }
  return `${value.toFixed(i ? 1 : 0)} ${units[i]}`
}
function itemSize(item) {
  const isFolder = item.kind === 'folder' || !!item.folderOverview
  if (!isFolder) return size(item.bytes)
  if (item.fullFolderBytes != null) {
    const state = item.fullFolderCancelled ? '已取消' : item.fullFolderPartial ? '部分统计' : '完整统计'
    return `${item.fullFolderPartial ? '至少 ' : ''}${size(item.fullFolderBytes)} · ${state}`
  }
  const bytes = item.folderBytes ?? item.folderOverview?.bytes
  if (bytes == null) return '文件夹 · 大小未统计'
  const partial = item.folderBytesPartial ?? item.folderOverview?.partial
  return `${size(bytes)} · 当前层${partial ? '至少' : ''}`
}
function resetFolderSizeScan() {
  const id = item.value?.id
  if (folderSizeBusy.value && id && api?.cancelFolderSize) Promise.resolve(api.cancelFolderSize(id)).catch(() => {})
  folderSizeBusy.value = false
  folderSizeCancelling.value = false
  folderSizeProgress.value = null
}
function folderProgressText(progress) {
  return `已检查 ${Number(progress?.examined || 0).toLocaleString()} 项（${Number(progress?.files || 0).toLocaleString()} 个文件、${Number(progress?.folders || 0).toLocaleString()} 个文件夹），累计 ${size(progress?.bytes || 0)}`
}
async function measureFolderSize() {
  const id = item.value?.id
  if (!id || item.value?.kind !== 'folder' || folderSizeBusy.value || busy.value || props.disabled) return
  if (!api?.measureInspectedFolder) { error.value = '当前版本不支持完整统计，请重启软件后重试。'; return }
  error.value = ''
  folderSizeBusy.value = true
  folderSizeCancelling.value = false
  folderSizeProgress.value = { id, bytes: 0, files: 0, folders: 0, examined: 0 }
  item.value = { ...item.value, fullFolderBytes: null, fullFolderPartial: false, fullFolderCancelled: false }
  try {
    const result = await api.measureInspectedFolder(id)
    if (item.value?.id === id) item.value = {
      ...item.value, fullFolderBytes: result.bytes, fullFolderPartial: result.partial,
      fullFolderCancelled: result.cancelled, fullFolderUnreadableCount: result.unreadableCount,
      fullFolderSkippedCount: result.skipped
    }
  } catch (e) {
    if (item.value?.id === id) error.value = e.message || '文件夹大小统计失败。'
  } finally {
    if (item.value?.id === id) {
      folderSizeBusy.value = false
      folderSizeCancelling.value = false
      folderSizeProgress.value = null
    }
  }
}
async function cancelFolderSizeScan() {
  if (!folderSizeBusy.value || !item.value?.id || folderSizeCancelling.value) return
  folderSizeCancelling.value = true
  try { await api?.cancelFolderSize?.(item.value.id) } catch {}
}
onBeforeUnmount(() => {
  inspectionRevision++
  if (activeInspectionId) Promise.resolve(api?.cancelInspection?.(activeInspectionId)).catch(() => {})
  resetFolderSizeScan()
  stopFolderSizeProgress?.()
})
async function analyze(mode = 'path') {
  if (busy.value || props.disabled) return
  const revision = ++inspectionRevision, requestId = crypto.randomUUID()
  activeInspectionId = requestId
  aiRequestScope.inspectionStarted(mode === 'path' ? aiTargetKey('', target.value) : '')
  emit('started')
  resetFolderSizeScan()
  error.value = ''; item.value = null; aiAnswer.value = null
  busy.value = true; inspecting.value = true; inspectionCancelling.value = false
  try {
    if (!api?.inspectFile) throw new Error('请在桌面版选择本地文件。')
    const result = mode === 'path' ? await api.inspectFile(target.value, requestId) : await api.selectInspectionTarget(mode === 'folder', requestId)
    if (revision !== inspectionRevision) return
    if (result) { item.value = result; target.value = result.path; moved.value = false }
  } catch (e) { if (revision === inspectionRevision) { item.value = null; error.value = e.message || '分析没有完成，请重试。' } }
  finally { if (revision === inspectionRevision) { activeInspectionId = ''; busy.value = false; inspecting.value = false; inspectionCancelling.value = false } }
}
async function cancelInspection() {
  if (!activeInspectionId || inspectionCancelling.value) return
  const revision = inspectionRevision
  inspectionCancelling.value = true
  try {
    await api.cancelInspection(activeInspectionId)
    if (revision !== inspectionRevision) return
    inspectionRevision++; activeInspectionId = ''
    item.value = null; aiAnswer.value = null; error.value = '已取消识别。'
    busy.value = false; inspecting.value = false
  } catch (e) { if (revision === inspectionRevision) error.value = e.message || '取消未完成，请重试。' }
  finally { if (revision === inspectionRevision || !activeInspectionId) inspectionCancelling.value = false }
}
async function drop(event) {
  if (busy.value) return
  const file = event.dataTransfer?.files?.[0]
  if (!file?.path) { error.value = '请使用“选择文件”或粘贴完整路径。'; return }
  target.value = file.path
  await analyze()
}
function locate() { return locatePath(item.value?.path, message => { error.value = message }) }
async function remove() {
  if (busy.value || props.disabled || folderSizeBusy.value || !item.value?.canDelete || moved.value) return
  const selectedItem = item.value
  const selectedId = selectedItem.id, selectedPath = selectedItem.path
  if (!await confirmFileTrash(selectedItem)) return
  if (item.value?.id !== selectedId || item.value.path !== selectedPath || !item.value.canDelete || busy.value || props.disabled || folderSizeBusy.value || moved.value) return
  busy.value = true; error.value = ''
  try { await api.trashInspectedFile(selectedId); moved.value = true; emit('changed'); notifyTrashed() }
  catch (e) { error.value = actionError(e, '文件没有被移动，请重新查看后再试。') }
  finally { busy.value = false }
}
watch(() => props.initialPath, value => {
  if (value) { target.value = value; analyze() }
}, { immediate: true })
</script>

<template>
  <section class="file-inspector" :class="{ 'has-result': !!item, 'is-active': busy || !!item || !!error }" aria-labelledby="inspector-title" @dragover.prevent @drop.prevent="!disabled && drop($event)">
    <div class="inspector-entry" data-guide="inspect">
    <div class="inspector-heading"><div>
      <h2 id="inspector-title">这个文件是什么？</h2>
    </div></div>
    <div class="inspector-inputs">
    <form @submit.prevent="analyze()">
      <input v-model="target" aria-label="文件或文件夹完整路径" placeholder="粘贴文件或文件夹的完整路径" :disabled="busy || disabled" />
      <button type="submit" :disabled="busy || disabled || !target.trim()">{{ busy ? '分析中…' : '看用途' }}</button>
    </form>
    <div class="inspector-picker">
      <button type="button" :disabled="busy || disabled" @click="analyze('file')">选择文件</button>
      <button type="button" :disabled="busy || disabled" @click="analyze('folder')">选择文件夹</button>
      <span>本地分析 · 不限文件大小</span>
    </div>
    <p v-if="error" class="inspector-error" role="alert">{{ error }}</p>
    <ScanProgress v-if="inspecting" label="正在读取文件信息…" />
    <button v-if="inspecting && api?.cancelInspection" type="button" :disabled="inspectionCancelling" @click="cancelInspection">{{ inspectionCancelling ? '正在取消…' : '取消识别' }}</button>
    </div>
    <p v-if="!item" class="inspector-hint">看不懂的缓存、安装包、游戏文件，都可以从这里开始。分析会说明已知用途，无法确认的内容会明确标出。</p>
    </div>
    <div v-if="item" class="inspector-result" aria-live="polite">
      <div class="inspector-item-title"><strong :title="item.name">{{ item.name }}</strong><span class="inspector-size-badge">{{ itemSize(item) }}</span></div>
      <small v-if="item.kind === 'folder'" class="inspector-size-note">{{ item.sizeNote }}</small>
      <div v-if="item.kind === 'folder'" class="folder-size-controls">
        <ScanProgress v-if="folderSizeBusy" class="folder-size-progress" :label="folderSizeCancelling ? '正在停止统计…' : '正在统计文件夹大小…'" :detail="folderProgressText(folderSizeProgress)" />
        <p v-else-if="item.fullFolderBytes != null && (item.fullFolderUnreadableCount || item.fullFolderSkippedCount)" class="folder-size-status" role="status">
          <span v-if="item.fullFolderUnreadableCount">无法读取 {{ item.fullFolderUnreadableCount }} 项</span>
          <span v-if="item.fullFolderSkippedCount">{{ item.fullFolderUnreadableCount ? '，' : '' }}跳过 {{ item.fullFolderSkippedCount }} 个链接或特殊项目</span>
        </p>
        <button v-if="!folderSizeBusy" type="button" :disabled="busy || disabled || moved" @click="measureFolderSize">{{ item.fullFolderBytes != null ? '重新统计文件夹大小' : '完整统计文件夹大小' }}</button>
        <button v-else type="button" :disabled="folderSizeCancelling" @click="cancelFolderSizeScan">{{ folderSizeCancelling ? '正在停止…' : '取消统计' }}</button>
      </div>
      <p class="inspector-purpose" :class="{ 'is-ai': !!aiPurpose }">{{ purpose }}</p>
      <p v-if="aiPurpose && !moved" class="inspector-advice is-ai"><b>清理结论：</b>{{ cleaningConclusion(item, aiCopy.analysis + ' ' + aiCopy.advice) }}</p>
      <p v-else class="inspector-advice"><b>{{ moved ? '已放入回收站' : '清理结论' }}</b> · {{ moved ? '需要时可从回收站恢复。' : coreAdvice(item) }}</p>
      <p v-if="aiPurpose" class="inspector-ai-reference">{{ aiCopy.note }}</p>
      <p class="inspector-path" :title="item.path">{{ item.path }}</p>
      <div class="inspector-actions">
        <FileActionMenu :context="item.name">
        <button type="button" :disabled="busy || disabled || moved" @click="locate">打开位置</button>
        <button v-if="!moved" type="button" class="advice-action--danger" :disabled="busy || disabled || folderSizeBusy || !item.canDelete" :title="item.canDelete ? '确认后移入回收站' : coreAdvice(item)" @click="remove">{{ FILE_TRASH_LABEL }}</button>
        <span v-if="!item.canDelete && !moved" class="data-action-note">{{ item.actionReason || coreAdvice(item) || '此项目受保护，建议保留。' }}</span>
        </FileActionMenu>
      </div>
      <InlineAiExplanation :item="item" :disabled="busy || disabled || moved" @answer="aiAnswer = $event" />
    </div>
  </section>
</template>

<style scoped>
.file-inspector{padding:23px;border:1px solid #eceff3;border-radius:7px;background:#fff;text-align:left;color:var(--text);min-width:0}
.inspector-heading{display:flex;align-items:flex-start;gap:12px}
h2{margin:0 0 6px;font-size:18px;font-weight:600}p{font-size:12px;line-height:1.8;margin:6px 0;color:var(--muted)}
form{display:flex;gap:8px;margin-top:18px}input{min-width:0;flex:1;border:1px solid #d4e1ee;border-radius:9px;padding:11px;font:inherit;font-size:13px}
button{border:1px solid var(--line);background:#fff;color:var(--text);border-radius:4px;padding:8px 12px;cursor:pointer;font:inherit;font-size:12px}form button{background:var(--accent);border-color:var(--accent);color:#fff;font-weight:600}
button:disabled{opacity:.55;cursor:default}.inspector-picker,.inspector-actions{display:flex;align-items:center;flex-wrap:wrap;gap:8px;margin-top:10px}.inspector-picker span,small{font-size:11px;color:#6f8196}
.inspector-hint{margin-top:18px}.inspector-result{margin-top:18px;padding-top:16px;border-top:1px solid #e6edf5}.inspector-item-title{display:flex;gap:12px;justify-content:space-between;align-items:baseline}.inspector-item-title strong{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.inspector-item-title span{white-space:nowrap;font-size:12px;color:#63758b}.inspector-purpose{font-size:15px;color:#17243a}.inspector-result b{color:#8b6519}.inspector-error{color:#b93349}.inspector-path{overflow-wrap:anywhere}details{margin-top:12px}summary{font-size:12px;color:#28668e;cursor:pointer}button:focus-visible,input:focus-visible,summary:focus-visible{outline:3px solid #86c5ea;outline-offset:2px}
@media(max-width:650px){.file-inspector{padding:18px}form{flex-wrap:wrap}}
.inspector-purpose{line-height:1.7;margin:12px 0 8px;overflow-wrap:anywhere}.inspector-advice{margin:0 0 12px}.inspector-path{font-size:11px;white-space:normal;overflow:visible;text-overflow:clip;color:#7b8b9c}.inspector-size-note{display:block;margin-top:4px;color:#6f8196}.folder-size-controls{margin-top:8px}.folder-size-controls button{padding:6px 10px}.folder-size-progress,.folder-size-status{margin:4px 0 8px;color:#63758b;font-size:12px;overflow-wrap:anywhere}
.inspector-item-title strong{white-space:normal;overflow:visible;text-overflow:clip;overflow-wrap:anywhere}.inspector-item-title .inspector-size-badge{flex:0 0 auto;background:var(--accent-soft);border-radius:5px;padding:3px 7px;color:var(--accent);font-weight:600}
.inspector-advice.is-ai{font-size:13px;line-height:1.7;margin-bottom:6px}.inspector-advice.is-ai b{color:var(--text);font-weight:600}.inspector-ai-reference{font-size:11px;color:var(--muted);margin:0 0 12px}
</style>
