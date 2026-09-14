<script setup>
import { onMounted, ref } from 'vue'
import { ElMessage } from 'element-plus'
import AiExplanationSwitch from './AiExplanationSwitch.vue'
import SearchSettings from './SearchSettings.vue'
const api = window.trashVoidAPI
const config = ref({ enabled: false, provider: 'compatible', baseUrl: 'https://api.deepseek.com', model: 'deepseek-v4-flash', workspace: '', hasKey: false })
const key = ref('')
const busy = ref(false)
const status = ref('')
const preset = ref('')
function applyPreset(value) {
  if (value === 'zhipu') {
    config.value.provider = 'compatible'
    config.value.baseUrl = 'https://open.bigmodel.cn/api/paas/v4'
    config.value.model = 'glm-5.2'
    status.value = '已填入智谱 GLM 兼容接口预设；保存前请填写智谱 API Key。'
  }
  if (value === 'deepseek') {
    config.value.provider = 'compatible'
    config.value.baseUrl = 'https://api.deepseek.com'
    config.value.model = 'deepseek-v4-flash'
    status.value = '已填入 DeepSeek 官方接口预设。'
  }
  preset.value = ''
}
async function openOfficial(url) {
  try { await api.openAiSource(url) } catch { status.value = '无法打开官网，请检查浏览器。' }
}
onMounted(async () => { try { if (api) config.value = await api.aiSettings() } catch { status.value = '设置读取失败' } })
async function save(clearKey = false) {
  busy.value = true
  try {
    const { provider, baseUrl, model, workspace, enabled } = config.value
    config.value = await api.aiSave({ provider, baseUrl, model, workspace, enabled: clearKey ? false : enabled, key: clearKey ? '' : key.value, clearKey })
    window.dispatchEvent(new Event('trashvoid-ai-settings-changed'))
    key.value = ''; ElMessage.success(clearKey ? '已移除密钥并关闭 AI' : '设置已保存')
  } catch (e) { ElMessage.error(e.message || '保存失败') }
  finally { busy.value = false }
}
async function test() {
  busy.value = true; status.value = '正在使用已保存设置测试 API…'
  try { const r = await api.aiTest(); status.value = r.grounded ? '连接成功，已返回联网来源。' : '模型连接成功，但未返回联网来源。' }
  catch(e) { status.value = e.message }
  finally { busy.value = false }
}
</script>
<template>
  <section>
    <h3>本地分析与可选 AI</h3>
    <p>本地识别软件名称、存档、配置、插件、数据库和程序资源，扫描时自动生效。</p>
    <el-form label-position="top" style="max-width:620px">
      <el-form-item label="AI 解释"><AiExplanationSwitch :disabled="busy" @change="config.enabled = $event.enabled; config.autoExplain = $event.autoExplain" /></el-form-item>
      <el-form-item label="接口类型"><el-select v-model="config.provider"><el-option label="通用 OpenAI 兼容接口" value="compatible" /><el-option label="通义千问 DashScope（联网搜索）" value="qwen" /></el-select></el-form-item>
      <el-form-item v-if="config.provider === 'compatible'" label="国产模型预设">
        <el-select v-model="preset" placeholder="选择后自动填入接口地址和模型" style="width:100%" @change="applyPreset">
          <el-option label="智谱 GLM（OpenAI 兼容）" value="zhipu" />
          <el-option label="DeepSeek 官方接口" value="deepseek" />
        </el-select>
      </el-form-item>
      <el-form-item v-if="config.provider === 'compatible'" label="API 地址（Base URL 或完整 chat/completions 地址）"><el-input v-model="config.baseUrl" placeholder="例如 https://api.deepseek.com" /></el-form-item>
      <el-form-item label="API Key（更换服务后请重新填写；本机接口可留空）"><el-input v-model="key" type="password" show-password autocomplete="off" :placeholder="config.hasKey ? '密钥已保存；同一服务留空保持原值' : '粘贴自己的 API Key'" /></el-form-item>
      <el-form-item label="模型"><el-input v-model="config.model" placeholder="qwen-plus" /></el-form-item>
      <el-form-item v-if="config.provider === 'qwen'" label="业务空间 ID（北京地域；旧接口可留空）"><el-input v-model="config.workspace" /></el-form-item>
      <el-button type="primary" :disabled="busy || !api" @click="save(false)">保存</el-button>
      <el-button :disabled="busy || !api" @click="test">测试已保存设置</el-button>
      <el-button :disabled="busy || !config.hasKey" @click="save(true)">移除密钥</el-button>
      <el-button v-if="config.provider === 'compatible'" link :disabled="busy || !api" @click="openOfficial('https://open.bigmodel.cn/')">打开智谱官网</el-button>
      <el-button v-if="config.provider === 'qwen'" link :disabled="busy || !api" @click="openOfficial('https://bailian.console.aliyun.com/')">打开阿里云百炼</el-button>
    </el-form>
    <p role="status">{{ status }}</p>
    <SearchSettings v-if="config.provider === 'compatible'" />
    <p class="domestic-note">日常使用建议：通义千问部分模型有地区和限时免费额度；智谱标准 API 兼容性好，但通常按量计费。免费额度、模型名称和活动以官网当前页面为准。</p>
    <p>自动识别只发送公开软件线索和类型统计。陌生名称可主动补充搜索词，不会自动上传完整路径或正文。搜索和识别可能产生服务商费用。</p>
  </section>
</template>
