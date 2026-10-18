<script setup>
import { h, onBeforeUnmount, ref, watch } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import { aiExplanationParts, coreAdvice, cleaningConclusion } from '../utils/core-explanation.mjs'
import { aiRequestScope, aiTargetKey } from '../utils/ai-request-scope.mjs'
const props = defineProps({ path: { type: String, default: '' }, applicationId: { type: String, default: '' }, item: { type: Object, default: null }, label: { type: String, default: 'AI 进一步识别' } })
const busy = ref(false)
const api = window.trashVoidAPI
let ticket, alive = true
onBeforeUnmount(() => { alive = false; aiRequestScope.detach(ticket) })
watch(() => [props.applicationId, props.path], () => aiRequestScope.finish(ticket), { flush: 'sync' })
defineExpose({ cancel: () => aiRequestScope.finish(ticket) })
async function explain() {
  if (!api) return ElMessage.info('请在桌面版使用')
  if (busy.value) return
  const applicationId = props.applicationId
  const target = props.path
  const requestKey = applicationId || target
  if (!requestKey) return
  const request = ticket = aiRequestScope.start(aiTargetKey(applicationId, target))
  const current = () => aiRequestScope.isCurrent(request) && (alive || request.transferred) && requestKey === (props.applicationId || props.path)
  busy.value = true
  try {
    const config = await api.aiSettings()
    if (!current()) return
    if (!config.enabled) return ElMessage.info('请在设置 → 智能解释中填写服务密钥并开启 AI')
    const features = applicationId ? await api.aiPreviewApplication(applicationId) : await api.aiPreview(target)
    if (!current()) return
    const operation = features.objectType === '应用'
      ? '会根据电脑记录的应用名称、版本和发布者，查找公开资料并解释用途。'
      : features.objectType === '文件夹'
        ? '会结合文件夹类型、本地识别结果和路径结构解释用途。只补充少量产品身份字段，不上传文件正文、完整配置或目录清单。'
        : '会结合文件类型、本地识别结果和路径结构解释用途。只补充少量产品身份字段，不发送原始文件名，也不上传文件正文、完整配置或目录清单。'
    const impact = '只解释用途，不会删除、移动或修改文件。所选 AI 或搜索服务可能收费。'
    const applicationDetails = features.objectType === '应用'
      ? `\n\n应用：${features.software}${features.applicationVersion ? `\n版本：${features.applicationVersion}` : ''}${features.applicationPublisher ? `\n发布者：${features.applicationPublisher}` : ''}`
      : ''
    const pathDetail = !applicationDetails && features.pathShape
      ? `\n\n本次会发送的路径结构：\n${features.pathShape}\n（盘符、账号和公开名单之外的目录名均为占位符，登记过的安装目录也不例外）${features.software && features.software !== '未确定' ? `\n识别的软件名称：${features.software}` : ''}`
      : ''
    const product = features.productIdentity
    const productDetails = !applicationDetails && product ? [
      product.name ? `产品名称：${product.name}${product.nameStatus === 'inferred' ? '（关联线索，尚未核实包内内容）' : ''}` : '',
      product.publisher ? `产品标注的厂家：${product.publisher}` : '',
      product.version ? `产品版本：${product.version}` : '',
      product.componentProducer ? `配套组件的制作方：${product.componentProducer}` : '',
      product.componentVersion ? `组件版本：${product.componentVersion}` : ''
    ].filter(Boolean).join('\n') : ''
    const previewText = `${operation}${applicationDetails}${pathDetail}${productDetails ? '\n\n本次补充的身份字段：\n' + productDetails : ''}\n\n${impact}`
    await ElMessageBox.confirm(h('div', { style: { whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' } }, previewText), 'AI 分析', { confirmButtonText: '开始分析', cancelButtonText: '取消' })
    if (!current()) return
    const result = applicationId ? await api.aiAnalyzeApplication(applicationId) : await api.aiAnalyze(target)
    if (!current()) return
    const localItem = { ...(props.item || {}), kind: features.objectType === '应用' ? 'application' : features.objectType === '文件夹' ? 'folder' : 'file',
      roleKind: features.kind || props.item?.roleKind, canDelete: !features.preserve && props.item?.canDelete === true,
      identityConflict: features.identityConflict || props.item?.identityConflict,
      formatConflict: features.recognitionTier === 'conflicting-evidence' || props.item?.formatConflict }
    const copy = aiExplanationParts(result.text, { fallbackAnalysis: features.localDescription || features.softwarePurposeSummary,
      fallbackAdvice: coreAdvice(localItem) })
    const content = [h('p', { class: 'ai-analysis-copy', style: { overflowWrap: 'anywhere', lineHeight: '1.7' } }, copy.analysis)]
    const advice = cleaningConclusion(localItem, copy.analysis + ' ' + copy.advice)
    if (advice) content.push(h('p', { class: 'ai-advice-copy', style: { marginTop: '10px', lineHeight: '1.7' } }, [h('b', '清理结论：'), advice]))
    content.push(h('p', { class: 'ai-reference-copy', style: { marginTop: '8px', color: 'var(--muted)', fontSize: '11px' } }, copy.note))
    const sources = (result.sources || []).filter(source => source.relevant && source.url).slice(0, 3)
    if (sources.length) {
      content.push(h('p', { style: { marginTop: '16px', color: '#63758b', fontSize: '12px' } }, '联网来源：'))
      for (const source of sources) content.push(h('button', {
        type: 'button',
        title: source.title,
        style: { display: 'block', padding: '3px 0', border: 0, background: 'none', color: '#176e9e', cursor: 'pointer' },
        onClick: () => api.openAiSource?.(source.url)
      }, source.domain || source.title))
    }
    await ElMessageBox.alert(h('div', { style: { overflowWrap: 'anywhere' } }, content), '文件用途说明', { confirmButtonText: '知道了' })
  } catch (e) { if (current() && e !== 'cancel' && e !== 'close') ElMessage.error(e.message || '识别失败') }
  finally { aiRequestScope.finish(request); busy.value = false }
}
</script>
<template>
  <el-button size="small" :loading="busy" @click="explain">{{ label }}</el-button>
</template>
