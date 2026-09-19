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
    api.aiAnalyze(target).catch((error) => ElMessage.error(error.message || 'AI 识别失败'))
  } catch (e) { if (e !== 'cancel' && e !== 'close') ElMessage.error(e.message || '识别失败') }
  finally { busy.value = false }
}
</script>
<template>
  <el-button size="small" :loading="busy" @click="explain">{{ label }}</el-button>
</template>
