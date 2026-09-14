<script setup>
import { h, ref, watch } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
const props = defineProps({ path: { type: String, default: '' } })
const busy = ref(false)
const opened = ref(false)
const result = ref(null)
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
    const service = config.provider === 'compatible' ? config.baseUrl : '阿里云百炼'
    const previewText = `将发送给 ${service}：\n对象：${features.objectType || '文件'}\n软件：${features.software}（${features.softwarePurpose || '用途未确定'}）\n扩展名：${features.extension}\n文件头识别格式：${features.verifiedFormat || '尚未核实'}\n本地分类：${features.category}\n本地说明：${features.localDescription || features.category}\n目录概览：${features.folderOverview?.summary || '未展开'}\n处理影响：${features.impact || '未确定'}\n判断依据：${(features.evidence || []).join('；')}\n\n不发送完整路径、个人文件名、文件头原始字节或文件内容。可能消耗 API 额度，是否继续？`
    await ElMessageBox.confirm(h('div', { style: { whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' } }, previewText), 'AI 分析', { confirmButtonText: '开始分析', cancelButtonText: '取消' })
    if (target !== props.path) return
    const answer = await api.aiAnalyze(target)
    if (target !== props.path) return
    result.value = answer
    opened.value = true
  } catch (e) { if (e !== 'cancel' && e !== 'close') ElMessage.error(e.message || '识别失败') }
  finally { busy.value = false }
}
watch(() => props.path, () => { result.value = null; opened.value = false })
async function source(url) { try { await api.openAiSource(url) } catch { ElMessage.error('无法打开来源') } }
</script>
<template>
  <el-button size="small" :loading="busy" @click="explain">AI 进一步识别</el-button>
  <el-dialog v-model="opened" title="AI 文件用途分析" width="min(620px, 90vw)" append-to-body>
    <template v-if="result">
      <p>{{ result.grounded ? '服务返回了联网参考来源' : '未返回联网来源，以下仅为模型解释' }}{{ result.cached ? '（复用此文件近期的分析）' : '' }}</p>
      <p style="white-space:pre-wrap;overflow-wrap:anywhere">{{ result.text }}</p>
      <p v-for="(s,i) in result.sources" :key="s.url"><el-button link @click="source(s.url)">{{ i + 1 }}. {{ s.title }}</el-button></p>
      <p>这份说明用于了解文件用途，未验证完整内容，也不会改变删除权限。</p>
    </template>
  </el-dialog>
</template>
