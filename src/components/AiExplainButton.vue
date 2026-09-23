<script setup>
import { h, ref } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
const props = defineProps({ path: { type: String, default: '' }, label: { type: String, default: 'AI 进一步识别' } })
const busy = ref(false)
const api = window.trashVoidAPI
async function explain() {
  if (!api) return ElMessage.info('请在桌面版使用')
  if (busy.value) return
  const target = props.path
  busy.value = true
  try {
    const config = await api.aiSettings()
    if (!config.enabled) return ElMessage.info('请在设置 → 智能解释中配置并启用 API')
    const features = await api.aiPreview(target)
    if (target !== props.path) return
    const operation = features.objectType === '文件夹'
      ? '会分析文件夹名称、类型和目录概览，补充它的用途说明。'
      : '会根据文件名、扩展名和本地识别结果，补充它的用途说明。'
    const impact = '只进行分析，不会删除、移动或修改文件；可能消耗 API 额度。'
    const previewText = `${operation}\n\n${impact}`
    await ElMessageBox.confirm(h('div', { style: { whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' } }, previewText), 'AI 分析', { confirmButtonText: '开始分析', cancelButtonText: '取消' })
    if (target !== props.path) return
    window.dispatchEvent(new CustomEvent('trashvoid-ai-analysis-start', { detail: { path: target } }))
    const result = await api.aiAnalyze(target)
    if (target !== props.path) return
    const content = [h('p', { style: { whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', lineHeight: '1.8' } }, result.text)]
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
    await ElMessageBox.alert(h('div', { style: { overflowWrap: 'anywhere' } }, content), '联网资料与简单解释', { confirmButtonText: '知道了' })
  } catch (e) { if (e !== 'cancel' && e !== 'close') ElMessage.error(e.message || '识别失败') }
  finally { busy.value = false }
}
</script>
<template>
  <el-button size="small" :loading="busy" @click="explain">{{ label }}</el-button>
</template>
