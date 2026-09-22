<script setup>
import { computed, ref, watch } from 'vue'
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
const aiAnswer = ref(null)
const feedback = ref({ purpose: '', impact: '' })
const aiPurpose = computed(() => corePurpose(aiAnswer.value?.id === item.value?.id ? aiAnswer.value?.text : ''))
const purpose = computed(() => aiPurpose.value || corePurpose(item.value?.what) || '具体用途暂不明确，建议保留。')
const api = window.trashVoidAPI
function size(bytes) {
  if (bytes == null) return '文件夹'
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  let value = bytes, i = 0
  while (value >= 1024 && i < 4) { value /= 1024; i++ }
  return `${value.toFixed(i ? 1 : 0)} ${units[i]}`
}
async function analyze(mode = 'path') {
  if (busy.value || props.disabled) return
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
async function rate(dimension, verdict) {
  if (!item.value || !api?.saveExplanationFeedback) return
  try {
    await api.saveExplanationFeedback(item.value, dimension, verdict)
    feedback.value = { ...feedback.value, [dimension]: verdict }
  } catch (e) { error.value = e.message || '反馈没有保存。' }
}
watch(() => props.initialPath, value => {
  if (value) { target.value = value; feedback.value = { purpose: '', impact: '' }; analyze(); emit('started') }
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
      <div class="inspector-item-title"><strong :title="item.name">{{ item.name }}</strong><span>{{ size(item.bytes) }}</span></div>
      <p class="inspector-purpose" :class="{ 'is-ai': !!aiPurpose }">{{ purpose }}</p>
      <p class="inspector-advice"><b>{{ moved ? '已放入回收站' : item.canDelete ? '确认后再处理' : '建议保留' }}</b> · {{ moved ? '需要时可从回收站恢复。' : coreAdvice(item) }}</p>
      <p class="inspector-path" :title="item.path">{{ item.path }}</p>
      <div class="inspector-actions">
        <button type="button" :disabled="busy || disabled || moved" @click="locate">打开位置</button>
        <button v-if="item.canDelete && !moved" type="button" :disabled="busy || disabled" @click="remove">移入回收站</button>
      </div>
      <InlineAiExplanation :item="item" :disabled="busy || disabled || moved" @answer="aiAnswer = $event" />
      <div v-if="api?.saveExplanationFeedback" class="explanation-feedback" aria-label="反馈本地解释">
        <div><span>用途说明：</span><button type="button" :class="{ selected: feedback.purpose === 'accurate' }" @click="rate('purpose', 'accurate')">准确</button><button type="button" :class="{ selected: feedback.purpose === 'inaccurate' }" @click="rate('purpose', 'inaccurate')">不准确</button><button type="button" :class="{ selected: feedback.purpose === 'unsure' }" @click="rate('purpose', 'unsure')">不确定</button></div>
        <div><span>处理影响：</span><button type="button" :class="{ selected: feedback.impact === 'accurate' }" @click="rate('impact', 'accurate')">准确</button><button type="button" :class="{ selected: feedback.impact === 'inaccurate' }" @click="rate('impact', 'inaccurate')">不准确</button><button type="button" :class="{ selected: feedback.impact === 'unsure' }" @click="rate('impact', 'unsure')">不确定</button></div>
      </div>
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
.inspector-purpose{line-height:1.7;margin:12px 0 8px;overflow-wrap:anywhere}.inspector-advice{margin:0 0 12px}.inspector-path{font-size:11px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;color:#7b8b9c}
.explanation-feedback{margin-top:14px;padding-top:12px;border-top:1px solid #e6edf5;color:#63758b;font-size:12px;line-height:2}.explanation-feedback>div{display:flex;align-items:center;gap:5px;flex-wrap:wrap}.explanation-feedback span{min-width:68px}.explanation-feedback button{padding:2px 7px;font-size:11px;color:#63758b}.explanation-feedback button.selected{border-color:#2bbd91;background:#e8faf3;color:#177d69}
</style>
