<script setup>
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { ElMessageBox } from 'element-plus'
import InlineAiExplanation from './InlineAiExplanation.vue'
import { corePurpose, coreAdvice } from '../utils/core-explanation.mjs'
const props = defineProps({ disabled: Boolean, initialPath: { type: String, default: '' } })
const emit = defineEmits(['changed', 'started'])
const target = ref('')
const item = ref(null)
const busy = ref(false)
const error = ref('')
const moved = ref(false)
const folderSizeBusy = ref(false)
const folderSizeCancelling = ref(false)
const folderSizeProgress = ref(null)
const aiAnswer = ref(null)
const aiPurpose = computed(() => corePurpose(aiAnswer.value?.id === item.value?.id ? aiAnswer.value?.text : ''))
const purpose = computed(() => aiPurpose.value || corePurpose(item.value?.what) || '具体用途暂不明确，建议保留。')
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
  resetFolderSizeScan()
  stopFolderSizeProgress?.()
})
async function analyze(mode = 'path') {
  if (busy.value || props.disabled) return
  resetFolderSizeScan()
  error.value = ''; busy.value = true
  try {
    if (!api?.inspectFile) throw new Error('请在桌面版选择本地文件。')
    const result = mode === 'path' ? await api.inspectFile(target.value) : await api.selectInspectionTarget(mode === 'folder')
    if (result) { item.value = result; target.value = result.path; moved.value = false }
  } catch (e) { item.value = null; error.value = e.message || '分析没有完成，请重试。' }
  finally { busy.value = false }
}
async function drop(event) {
  if (busy.value) return
  const file = event.dataTransfer?.files?.[0]
  if (!file?.path) { error.value = '请使用“选择文件”或粘贴完整路径。'; return }
  target.value = file.path
  await analyze()
}
async function locate() {
  try { await api.showItemInFolder(item.value.path) }
  catch { error.value = '无法打开位置，请检查文件是否已移动。' }
}
async function remove() {
  if (busy.value || !item.value?.canDelete || moved.value) return
  try {
    await ElMessageBox.confirm(`${item.value.name}\n${item.value.impact}\n确认不再需要后，放入回收站？`, '确认处理文件', {
      type: 'warning', confirmButtonText: '移入回收站', cancelButtonText: '保留'
    })
  } catch { return }
  busy.value = true; error.value = ''
  try { await api.trashInspectedFile(item.value.id); moved.value = true; emit('changed') }
  catch (e) { error.value = e.message || '文件没有被移动。' }
  finally { busy.value = false }
}
watch(() => props.initialPath, value => {
  if (value) { target.value = value; analyze(); emit('started') }
}, { immediate: true })
</script>

<template>
  <section class="file-inspector" data-guide="inspect" aria-labelledby="inspector-title" @dragover.prevent @drop.prevent="!disabled && drop($event)">
    <div class="inspector-heading"><span class="explain-symbol" aria-hidden="true">?</span><div>
      <h2 id="inspector-title">这个文件是什么？</h2>
      <p>拖入文件、选择文件夹或粘贴路径，马上了解用途和处理影响。</p>
    </div></div>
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
    <div v-if="item" class="inspector-result" aria-live="polite">
      <div class="inspector-item-title"><strong :title="item.name">{{ item.name }}</strong><span class="inspector-size-badge">{{ itemSize(item) }}</span></div>
      <small v-if="item.kind === 'folder'" class="inspector-size-note">{{ item.sizeNote }}</small>
      <div v-if="item.kind === 'folder'" class="folder-size-controls">
        <p v-if="folderSizeBusy" class="folder-size-progress" role="status" aria-live="polite">
          {{ folderSizeCancelling ? '正在停止。' : '' }}{{ folderProgressText(folderSizeProgress) }}
        </p>
        <p v-else-if="item.fullFolderBytes != null" class="folder-size-status" role="status">
          {{ item.fullFolderCancelled ? '已取消' : item.fullFolderPartial ? '部分统计' : '完整统计' }}：{{ item.fullFolderPartial ? '至少 ' : '' }}{{ size(item.fullFolderBytes) }}
          <span v-if="item.fullFolderUnreadableCount">，无法读取 {{ item.fullFolderUnreadableCount }} 项</span>
          <span v-if="item.fullFolderSkippedCount">，跳过 {{ item.fullFolderSkippedCount }} 个链接或特殊项目</span>
        </p>
        <button v-if="!folderSizeBusy" type="button" :disabled="busy || disabled || moved" @click="measureFolderSize">完整统计文件夹大小</button>
        <button v-else type="button" :disabled="folderSizeCancelling" @click="cancelFolderSizeScan">{{ folderSizeCancelling ? '正在停止…' : '取消统计' }}</button>
      </div>
      <p class="inspector-purpose" :class="{ 'is-ai': !!aiPurpose }">{{ purpose }}</p>
      <p class="inspector-advice"><b>{{ moved ? '已放入回收站' : item.canDelete ? '确认后再处理' : '建议保留' }}</b> · {{ moved ? '需要时可从回收站恢复。' : coreAdvice(item) }}</p>
      <p class="inspector-path" :title="item.path">{{ item.path }}</p>
      <div class="inspector-actions">
        <button type="button" :disabled="busy || disabled || moved" @click="locate">打开位置</button>
        <button v-if="item.canDelete && !moved" type="button" :disabled="busy || disabled" @click="remove">移入回收站</button>
      </div>
      <InlineAiExplanation :item="item" :disabled="busy || disabled || moved" @answer="aiAnswer = $event" />
    </div>
    <p v-else class="inspector-hint">看不懂的缓存、安装包、游戏文件，都可以从这里开始。分析会说明已知用途，无法确认的内容会明确标出。</p>
  </section>
</template>

<style scoped>
.file-inspector{padding:25px;border:1px solid #cce3f1;border-radius:20px;background:#fff;text-align:left;color:#17243a;min-width:0}
.inspector-heading{display:flex;align-items:flex-start;gap:12px}.explain-symbol{display:grid;place-items:center;background:#e8f8fc;color:#1685a1;border-radius:12px;width:40px;height:40px;flex-shrink:0;font-size:25px;font-weight:700}
h2{margin:0 0 6px;font-size:22px}p{font-size:13px;line-height:1.65;margin:6px 0;color:#63758b}
form{display:flex;gap:8px;margin-top:18px}input{min-width:0;flex:1;border:1px solid #d4e1ee;border-radius:9px;padding:11px;font:inherit;font-size:13px}
button{border:1px solid #d4e1ee;background:#fff;color:#285575;border-radius:8px;padding:8px 12px;cursor:pointer;font:inherit;font-size:12px}form button{background:#176e9e;border-color:#176e9e;color:#fff;font-weight:700}
button:disabled{opacity:.55;cursor:default}.inspector-picker,.inspector-actions{display:flex;align-items:center;flex-wrap:wrap;gap:8px;margin-top:10px}.inspector-picker span,small{font-size:11px;color:#6f8196}
.inspector-hint{margin-top:18px}.inspector-result{margin-top:18px;padding-top:16px;border-top:1px solid #e6edf5}.inspector-item-title{display:flex;gap:12px;justify-content:space-between;align-items:baseline}.inspector-item-title strong{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.inspector-item-title span{white-space:nowrap;font-size:12px;color:#63758b}.inspector-purpose{font-size:15px;color:#17243a}.inspector-result b{color:#8b6519}.inspector-error{color:#b93349}.inspector-path{overflow-wrap:anywhere}details{margin-top:12px}summary{font-size:12px;color:#28668e;cursor:pointer}button:focus-visible,input:focus-visible,summary:focus-visible{outline:3px solid #86c5ea;outline-offset:2px}
@media(max-width:650px){.file-inspector{padding:18px}form{flex-wrap:wrap}}
.inspector-purpose{line-height:1.7;margin:12px 0 8px;overflow-wrap:anywhere}.inspector-advice{margin:0 0 12px}.inspector-path{font-size:11px;white-space:normal;overflow:visible;text-overflow:clip;color:#7b8b9c}.inspector-size-note{display:block;margin-top:4px;color:#6f8196}.folder-size-controls{margin-top:8px}.folder-size-controls button{padding:6px 10px}.folder-size-progress,.folder-size-status{margin:4px 0 8px;color:#63758b;font-size:12px;overflow-wrap:anywhere}
.inspector-item-title strong{white-space:normal;overflow:visible;text-overflow:clip;overflow-wrap:anywhere}.inspector-item-title .inspector-size-badge{flex:0 0 auto;background:#eef8f7;border-radius:6px;padding:3px 7px;color:#245f55;font-weight:700}
</style>
