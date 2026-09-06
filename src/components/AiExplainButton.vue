<script setup>
import { ref } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
const props = defineProps({ path: { type: String, default: '' } })
const busy = ref(false)
const opened = ref(false)
const result = ref(null)
const api = window.trashVoidAPI
async function explain() {
  if (!api) return ElMessage.info('请在桌面版使用')
  busy.value = true
  try {
    const config = await api.aiSettings()
    if (!config.enabled) return ElMessage.info('请在设置 → 智能解释中配置并启用 API')
    const features = await api.aiPreview(props.path)
    const service = config.provider === 'compatible' ? config.baseUrl : '阿里云百炼'
    await ElMessageBox.confirm(`将发送给 ${service}：软件「${features.software}」、格式「${features.extension}」、类别「${features.category}」。可能消耗 API 额度，是否继续？`, 'AI 分析', { confirmButtonText: '开始分析', cancelButtonText: '取消' })
    result.value = await api.aiAnalyze(props.path)
    opened.value = true
  } catch (e) { if (e !== 'cancel' && e !== 'close') ElMessage.error(e.message || '识别失败') }
  finally { busy.value = false }
}
async function source(url) { try { await api.openAiSource(url) } catch { ElMessage.error('无法打开来源') } }
</script>
<template>
  <el-button size="small" :loading="busy" @click="explain">AI 进一步识别</el-button>
  <el-dialog v-model="opened" title="AI 文件用途分析" width="min(620px, 90vw)" append-to-body>
    <template v-if="result">
      <p>{{ result.grounded ? '服务返回了联网参考来源' : '未返回联网来源，以下仅为模型解释' }}{{ result.cached ? '（复用本次运行中的分析）' : '' }}</p>
      <p style="white-space:pre-wrap;overflow-wrap:anywhere">{{ result.text }}</p>
      <p v-for="(s,i) in result.sources" :key="s.url"><el-button link @click="source(s.url)">{{ i + 1 }}. {{ s.title }}</el-button></p>
      <p>这份说明用于了解文件用途，未验证文件内容，也不会改变删除权限。</p>
    </template>
  </el-dialog>
</template>
