<script setup>
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import AiExplainButton from './AiExplainButton.vue'
import ScanProgress from './ScanProgress.vue'
import { coreAdvice, corePurpose, purposeText } from '../utils/core-explanation.mjs'
import { actionError } from '../utils/file-action-copy.mjs'
import { formatBytes } from '../utils/space-summary.mjs'
import { aiRequestScope, aiTargetKey } from '../utils/ai-request-scope.mjs'
const props = defineProps({ path: { type: String, default: '' }, applicationId: { type: String, default: '' }, label: { type: String, default: '识别' }, disabled: Boolean, asTitle: Boolean })
defineOptions({ inheritAttrs: false })
const visible = ref(false), busy = ref(false), item = ref(null), error = ref(''), aiButton = ref(null)
let revision = 0, alive = true
const purpose = computed(() => corePurpose(item.value?.what) || purposeText(item.value || {}))
const advice = computed(() => coreAdvice(item.value || {}))
const size = computed(() => {
  if (!item.value || item.value.kind === 'application') return ''
  if (item.value.kind === 'folder') {
    const bytes = item.value.folderBytes ?? item.value.folderOverview?.bytes
    return bytes == null ? '文件夹 · 大小未统计' : formatBytes(bytes) + ' · 当前层' + (item.value.folderBytesPartial || item.value.folderOverview?.partial ? '至少' : '')
  }
  return item.value.bytes == null ? '文件 · 大小未知' : formatBytes(item.value.bytes)
})
function close() { revision++; aiButton.value?.cancel(); item.value = null; busy.value = false; visible.value = false }
watch(() => [props.path, props.applicationId], close, { flush: 'sync' })
onBeforeUnmount(() => { alive = false; close() })
async function inspect() {
  if (busy.value || props.disabled) return
  aiButton.value?.cancel()
  const current = ++revision, api = window.trashVoidAPI
  visible.value = true; busy.value = true; item.value = null; error.value = ''
  aiRequestScope.inspectionStarted(aiTargetKey(props.applicationId, props.path))
  try {
    let result
    if (props.applicationId) {
      if (!api?.aiPreviewApplication) throw Error('当前桌面接口不可用，请更新后重新查看应用。')
      const features = await api.aiPreviewApplication(props.applicationId)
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
  <button v-if="asTitle" v-bind="$attrs" type="button" class="local-file-title" :disabled="disabled || busy" :aria-label="'查看用途：' + label" :aria-busy="busy" @click="inspect">{{ label }}</button>
  <el-button v-else v-bind="$attrs" size="small" :disabled="disabled" :loading="busy" @click="inspect">{{ label }}</el-button>
  <el-dialog v-if="visible" v-model="visible" append-to-body title="用途与处理影响" width="min(560px, 94vw)" :close-on-click-modal="false" destroy-on-close @close="close">
    <ScanProgress v-if="busy" :label="applicationId ? '正在读取应用文件信息…' : '正在读取文件信息…'" />
    <p v-else-if="error" class="local-error" role="alert">{{ error }}</p>
    <div v-else-if="item" class="local-explanation">
      <div class="local-heading"><h3>{{ item.name }}</h3><span v-if="size" class="local-size">{{ size }}</span></div>
      <p class="local-purpose">{{ purpose }}</p>
      <p class="local-advice"><b>清理结论：</b>{{ advice }}</p>
      <p v-if="item.path" class="local-path">{{ item.path }}</p>
      <p v-if="item.kind === 'application' && (item.version || item.publisher)" class="local-path">{{ [item.version, item.publisher].filter(Boolean).join(' · ') }}</p>
    </div>
    <template #footer>
      <el-button v-if="error && !busy" @click="inspect">重试</el-button>
      <AiExplainButton v-if="visible && item && (applicationId || item.path)" ref="aiButton" :path="item.path" :application-id="applicationId" :item="item" />
      <el-button @click="close">知道了</el-button>
    </template>
  </el-dialog>
</template>
<style scoped>
.local-file-title{display:block;max-width:100%;min-width:0;padding:0;border:0;border-radius:2px;background:none;color:inherit;font:inherit;font-weight:600;line-height:inherit;text-align:left;overflow-wrap:anywhere;white-space:normal;cursor:pointer}.local-file-title:hover:not(:disabled){color:var(--accent);text-decoration:underline;text-underline-offset:3px}.local-file-title:focus-visible{outline:2px solid var(--accent);outline-offset:3px}.local-file-title:disabled{cursor:default}
.local-explanation{color:var(--text);font-size:14px;line-height:1.75}.local-heading{display:flex;align-items:baseline;gap:12px;justify-content:space-between}.local-heading h3{margin:0;min-width:0;font-size:16px;line-height:1.6;overflow-wrap:anywhere}.local-size{flex:0 0 auto;font-size:12px;color:var(--accent);background:var(--accent-soft);padding:2px 6px;border-radius:4px}.local-purpose{margin:12px 0 8px;overflow-wrap:anywhere}.local-advice{margin:0 0 12px;overflow-wrap:anywhere;font-size:13px}.local-path{margin:6px 0;color:var(--muted);font-size:12px;overflow-wrap:anywhere}.local-error{color:var(--red);font-size:13px;line-height:1.7;overflow-wrap:anywhere}
</style>
