<script setup>
import { onBeforeUnmount, ref, watch } from 'vue'
import { ElMessageBox } from 'element-plus'
import AiExplanationSwitch from './AiExplanationSwitch.vue'
const props = defineProps({ item: { type: Object, required: true }, disabled: Boolean })
const emit = defineEmits(['answer'])
const api = window.trashVoidAPI
const config = ref({ enabled: false, autoExplain: false })
const busy = ref(false)
const error = ref('')
const searchTerm = ref('')
let lastItemId
let epoch = 0
async function analyze() {
  const token = ++epoch, id = props.item.id
  if (lastItemId !== id) { lastItemId = id; searchTerm.value = '' }
  const requestedTerm = searchTerm.value
  emit('answer', null); error.value = ''; busy.value = false
  if (props.disabled || !config.value.enabled || !config.value.autoExplain) return
  busy.value = true
  try {
    if (!api?.aiAutoExplain) throw new Error('桌面接口不可用，请更新后重试。')
    const answer = await api.aiAutoExplain(id, { searchTerm: requestedTerm })
    if (token === epoch) emit('answer', { id, text: answer.text })
  } catch (e) {
    if (token === epoch && !/请求已被新的请求替换/.test(e.message || '')) error.value = e.message || 'AI 暂未完成，本地说明仍可使用。'
  } finally {
    if (token === epoch) busy.value = false
  }
}
async function refineSearch() {
  const id = props.item.id
  try {
    const { value } = await ElMessageBox.prompt('填写软件名或关键词。只有你确认的搜索词会发送给所选服务，请不要填完整路径或个人资料。', '补充搜索词', {
      inputValue: props.item.name || '', inputPlaceholder: '例如 ImHex、Lumion、着色器缓存',
      inputValidator: value => value && value.trim().length <= 100 && !/[\\/:\x00-\x1f]/.test(value) || '请输入100字以内的关键词，不要填完整路径',
      confirmButtonText: '按此关键词查找', cancelButtonText: '取消'
    })
    if (id !== props.item.id) return
    lastItemId = id; searchTerm.value = value.trim(); analyze()
  } catch (e) { if (e !== 'cancel' && e !== 'close') error.value = '未能开始查找，请重试。' }
}
function retry() {
  if (/搜索词|关键词|相关网页/.test(error.value)) return refineSearch()
  analyze()
}
watch([() => props.item.id, () => props.disabled, () => config.value.enabled, () => config.value.autoExplain], analyze)
onBeforeUnmount(() => { epoch++ })
</script>
<template>
  <div class="inline-ai">
    <AiExplanationSwitch @change="config = $event" />
    <p v-if="busy" class="inline-ai-status" role="status">正在解释…</p>
    <p v-if="error" class="inline-ai-error" role="alert">{{ error }} <button type="button" :disabled="disabled || busy" @click="retry">{{ /搜索词|关键词|相关网页/.test(error) ? '补充关键词' : '重试' }}</button></p>
    <template v-if="config.enabled && config.autoExplain && (item.roleKind === 'unknown' || /搜索词|关键词|相关网页/.test(error))">
      <button class="refine-search" :disabled="busy || disabled" @click="refineSearch">补充搜索词</button>
      <span class="refine-search-hint">找不到时试试去掉后缀再搜</span>
    </template>
  </div>
</template>
<style scoped>
.inline-ai{margin-top:14px;padding-top:12px;border-top:1px solid #e6edf5;display:flex;align-items:center;flex-wrap:wrap;gap:12px}.inline-ai-status{font-size:12px;color:#63758b;margin:0}.inline-ai-error{width:100%;font-size:12px;color:#b93349;overflow-wrap:anywhere}.inline-ai button{border:0;background:none;color:#176e9e;font:inherit;font-size:12px;cursor:pointer}.inline-ai button:focus-visible{outline:3px solid #86c5ea;outline-offset:2px}.refine-search-hint{font-size:12px;color:#8190a2}
</style>
