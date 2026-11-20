<script setup>
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue'
import { ElMessage } from 'element-plus'
import { aiExplanationParts, coreAdvice, cleaningConclusion } from '../utils/core-explanation.mjs'
import { aiRequestScope, aiTargetKey } from '../utils/ai-request-scope.mjs'
const props = defineProps({ path: { type: String, default: '' }, applicationId: { type: String, default: '' }, item: { type: Object, default: null }, label: { type: String, default: 'AI 进一步识别' } })
const api = window.trashVoidAPI
const open = ref(false), busy = ref(false)
const target = ref(''), result = ref(null), error = ref(''), hint = ref(null), features = ref(null)
const input = ref(null)
let ticket, alive = true
onBeforeUnmount(() => { alive = false; aiRequestScope.detach(ticket) })
watch(() => [props.applicationId, props.path], () => aiRequestScope.finish(ticket), { flush: 'sync' })
defineExpose({ cancel: () => aiRequestScope.finish(ticket) })

const objectLabel = computed(() => features.value?.objectType || (props.applicationId ? '应用' : '文件'))
const canRetarget = computed(() => !props.applicationId)
const parts = computed(() => result.value?.copy || null)

function disclose(shape) {
  if (!shape) return '只发送路径结构和少量产品身份字段，不发送文件名、文件正文或目录清单。'
  return `只发送路径结构（盘符、账号和公开名单之外的目录名都是占位符），不发送文件名、正文或目录清单。本次会发送：${shape}`
}

async function analyze() {
  const request = ticket = aiRequestScope.start(aiTargetKey(props.applicationId, target.value))
  const current = () => aiRequestScope.isCurrent(request) && (alive || request.transferred)
  busy.value = true; error.value = ''; result.value = null; features.value = null
  try {
    const config = await api.aiSettings()
    if (!current()) return
    if (!config.enabled) { error.value = '请在设置 → 智能解释中填写服务密钥并开启 AI；不开启也能看本地说明。'; return }
    const featuresValue = props.applicationId ? await api.aiPreviewApplication(props.applicationId) : await api.aiPreview(target.value.trim())
    if (!current()) return
    features.value = featuresValue
    hint.value = disclose(!props.applicationId && featuresValue.pathShape ? featuresValue.pathShape : '')
    const text = props.applicationId ? await api.aiAnalyzeApplication(props.applicationId) : await api.aiAnalyze(target.value.trim())
    if (!current()) return
    const localItem = { ...(props.item || {}), kind: featuresValue.objectType === '应用' ? 'application' : featuresValue.objectType === '文件夹' ? 'folder' : 'file',
      roleKind: featuresValue.kind || props.item?.roleKind, canDelete: !featuresValue.preserve && props.item?.canDelete === true,
      identityConflict: featuresValue.identityConflict || props.item?.identityConflict,
      formatConflict: featuresValue.recognitionTier === 'conflicting-evidence' || props.item?.formatConflict }
    const copy = aiExplanationParts(text.text, { fallbackAnalysis: featuresValue.localDescription || featuresValue.softwarePurposeSummary,
      fallbackAdvice: coreAdvice(localItem) })
    result.value = {
      copy: {
        analysis: copy.analysis, impact: copy.impact,
        advice: copy.impact ? copy.advice : cleaningConclusion(localItem, copy.analysis + ' ' + copy.advice) || copy.advice,
        note: copy.note
      },
      sources: (text.sources || []).filter(source => source.relevant && source.url).slice(0, 3),
      shape: featuresValue.pathShape || ''
    }
  } catch (e) { if (current() && e !== 'cancel' && e !== 'close') error.value = e.message || '识别失败' }
  finally { if (current()) aiRequestScope.finish(request); busy.value = false }
}

async function start() {
  if (!api) return ElMessage.info('请在桌面版使用')
  if (props.applicationId || props.path) target.value = props.path || ''
  open.value = true
  hint.value = ''
  await nextTick()
  await analyze()
}

function close() { aiRequestScope.finish(ticket); open.value = false }
function rerun() { if (!busy.value && target.value.trim()) analyze() }
</script>

<template>
  <span class="ai-explain">
    <el-button size="small" :loading="busy" @click="start">{{ label }}</el-button>
    <el-dialog v-model="open" :title="`AI 识别 · ${objectLabel}`" width="min(560px, 94vw)" top="8vh" append-to-body :close-on-click-modal="!busy" @closed="close">
      <div class="ai-workbench">
        <div v-if="canRetarget" class="ai-target">
          <el-input ref="input" v-model="target" size="small" placeholder="粘贴文件或文件夹的完整路径" :disabled="busy" @keyup.enter="rerun">
            <template #append><el-button :loading="busy" :disabled="!target.trim()" @click="rerun">重新识别</el-button></template>
          </el-input>
        </div>
        <p class="ai-disclose">{{ hint || '会结合本地识别结果和路径结构解释用途。只发送少量身份字段，不发送文件名、文件正文或目录清单。' }}</p>
        <p class="ai-disclose">只解释用途，不会删除、移动或修改文件。所选 AI 或搜索服务可能收费。</p>
        <p v-if="error" class="ai-error" role="alert">{{ error }}</p>
        <p v-else-if="busy" class="ai-status" role="status">正在请求说明…</p>
        <template v-else-if="parts">
          <section class="ai-part"><b>是什么</b><p>{{ parts.analysis }}</p></section>
          <section v-if="parts.impact" class="ai-part"><b>删了会怎样</b><p>{{ parts.impact }}</p></section>
          <section v-if="parts.advice" class="ai-part"><b>建议</b><p>{{ parts.advice }}</p></section>
          <p class="ai-note">{{ parts.note }}</p>
          <div v-if="result?.sources?.length" class="ai-sources">
            <span>联网来源：</span>
            <button v-for="source in result.sources" :key="source.url" type="button" :title="source.title" @click="api.openAiSource?.(source.url)">{{ source.domain || source.title }}</button>
          </div>
        </template>
      </div>
      <template #footer><el-button @click="close">关闭</el-button></template>
    </el-dialog>
  </span>
</template>

<style scoped>
.ai-workbench{max-height:60vh;overflow-y:auto;font-size:13px;line-height:1.7;color:var(--text)}
.ai-target{margin-bottom:10px}
.ai-disclose{margin:0 0 6px;color:var(--muted);font-size:12px;line-height:1.65;overflow-wrap:anywhere}
.ai-status{margin:14px 0 0;color:var(--muted)}
.ai-error{margin:14px 0 0;color:#ae4653}
.ai-part{margin-top:14px}
.ai-part b{display:block;margin-bottom:2px;color:var(--label);font-size:13px;font-weight:700;line-height:1.5}
.ai-part p{margin:0;overflow-wrap:anywhere}
.ai-note{margin:12px 0 0;color:var(--muted);font-size:11px}
.ai-sources{margin-top:14px;color:#63758b;font-size:12px}
.ai-sources button{display:block;padding:3px 0;border:0;background:none;color:#176e9e;font:inherit;text-align:left;cursor:pointer}
</style>
