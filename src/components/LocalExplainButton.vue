<script setup>
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import AssistantRecognition from './AssistantRecognition.vue'
import ScanProgress from './ScanProgress.vue'
import { locatePath } from '../utils/file-actions.mjs'
import { actionError } from '../utils/file-action-copy.mjs'
import { formatBytes } from '../utils/space-summary.mjs'
const props = defineProps({ path: { type: String, default: '' }, applicationId: { type: String, default: '' }, label: { type: String, default: '识别' }, disabled: Boolean, category: { type: Object, default: null }, bytes: { type: Number, default: null }, bytesPartial: Boolean, sizeUnknown: Boolean })
defineOptions({ inheritAttrs: false })
const visible = ref(false), busy = ref(false), item = ref(null), error = ref('')
let revision = 0, alive = true
const size = computed(() => {
  if (props.category) return formatBytes(props.category.bytes)
  if (!item.value || item.value.kind === 'application') return ''
  if (props.bytes != null && !props.sizeUnknown) {
    return (props.bytesPartial ? '至少 ' : '') + formatBytes(props.bytes)
  }
  if (item.value.kind === 'folder') {
    const bytes = item.value.folderBytes ?? item.value.folderOverview?.bytes
    const subdirs = item.value.folderOverview?.folderCount || 0
    if (bytes == null) return '文件夹 · 大小未统计'
    if (bytes === 0 && subdirs > 0) return `含 ${subdirs} 个子目录`
    return formatBytes(bytes) + ' · 当前层' + (item.value.folderBytesPartial || item.value.folderOverview?.partial ? '至少' : '')
  }
  return item.value.bytes == null ? '文件 · 大小未知' : formatBytes(item.value.bytes)
})
function close() { revision++; item.value = null; busy.value = false; visible.value = false }
watch(() => [props.path, props.applicationId], close, { flush: 'sync' })
onBeforeUnmount(() => { alive = false; close() })
async function inspect() {
  if (busy.value || props.disabled) return
  const current = ++revision, api = window.trashVoidAPI
  visible.value = true; busy.value = true; item.value = null; error.value = ''
  if (props.category) {
    item.value = { name: props.category.name, path: props.path }
    busy.value = false
    return
  }
  try {
    let result
    if (props.applicationId) {
      if (!api?.describeApplication) throw Error('当前桌面接口不可用，请更新后重新查看应用。')
      const features = await api.describeApplication(props.applicationId)
      result = { name: features.software, kind: 'application', path: props.path, what: features.softwarePurposeSummary || features.localDescription || '具体用途暂未确认。', version: features.applicationVersion, publisher: features.applicationPublisher }
    } else {
      if (!api?.inspectFile) throw Error('当前桌面接口不可用，请更新后重新识别文件。')
      result = await api.inspectFile(props.path)
      if (!result) throw Error('没有取得文件说明，请检查位置后重试。')
    }
    if (alive && current === revision) item.value = result
  } catch (e) { if (alive && current === revision) error.value = actionError(e, '未能识别，请检查文件是否已移动或当前账户是否有权限。') }
  finally { if (alive && current === revision) busy.value = false }
}
</script>
<template>
  <el-button v-bind="$attrs" size="small" :disabled="disabled" :loading="busy" title="使用 AI 助手识别" @click="inspect">{{ label }}</el-button>
  <el-dialog v-if="visible" v-model="visible" append-to-body title="文件识别" width="min(480px, 94vw)" top="12vh" :close-on-click-modal="false" destroy-on-close @close="close">
    <ScanProgress v-if="busy" :label="applicationId ? '正在读取应用文件信息…' : '正在读取文件信息…'" />
    <p v-else-if="error" class="local-error" role="alert">{{ error }}</p>
    <div v-else-if="item" class="local-explanation">
      <div class="local-heading"><h3>{{ item.name }}</h3><span v-if="size" class="local-size">{{ size }}</span></div>
      <p v-if="item.kind === 'application' && (item.version || item.publisher)" class="local-meta">{{ [item.version, item.publisher].filter(Boolean).join(' · ') }}</p>
      <AssistantRecognition v-if="applicationId || category || item.id" :application-id="applicationId" :item="item" :category="category" />
    </div>
    <template #footer>
      <el-button v-if="error && !busy" @click="inspect">重试</el-button>
      <el-button v-if="item?.path" size="small" @click="locatePath(item.path)">位置</el-button>
      <el-button @click="close">知道了</el-button>
    </template>
  </el-dialog>
</template>
<style scoped>
.local-explanation { max-height: 58vh; overflow: auto; color: var(--text); font-size: 13px; line-height: 1.7; }
.local-heading { display: flex; align-items: baseline; justify-content: space-between; gap: 12px; margin-bottom: 8px; }
.local-heading h3 { margin: 0; min-width: 0; font-size: 17px; overflow-wrap: anywhere; }
.local-size { flex: 0 0 auto; color: var(--muted); font-size: 12px; }
.local-part { margin-top: 12px; padding-top: 10px; border-top: 1px solid var(--line); }
.local-part b { color: var(--label); }
.local-text { margin: 0; overflow-wrap: anywhere; }
.local-meta { margin: 10px 0 0; color: var(--muted); font-size: 12px; overflow-wrap: anywhere; }
.local-error { margin: 0; color: var(--red); font-size: 13px; line-height: 1.7; overflow-wrap: anywhere; }
</style>
