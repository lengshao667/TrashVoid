<script setup>
import { onMounted, ref } from 'vue'
import { ElMessage } from 'element-plus'
const api = window.trashVoidAPI
const config = ref({ enabled: false, provider: 'compatible', baseUrl: 'https://api.deepseek.com', model: 'deepseek-v4-flash', workspace: '', hasKey: false })
const key = ref('')
const busy = ref(false)
const status = ref('')
onMounted(async () => { try { if (api) config.value = await api.aiSettings() } catch { status.value = '设置读取失败' } })
async function save(clearKey = false) {
  busy.value = true
  try {
    config.value = await api.aiSave({ ...config.value, enabled: clearKey ? false : config.value.enabled, key: clearKey ? '' : key.value, clearKey })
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
      <el-form-item label="启用 AI 分析"><el-switch v-model="config.enabled" :disabled="busy" /></el-form-item>
      <el-form-item label="接口类型"><el-select v-model="config.provider"><el-option label="通用 OpenAI 兼容接口" value="compatible" /><el-option label="通义千问 DashScope（联网搜索）" value="qwen" /></el-select></el-form-item>
      <el-form-item v-if="config.provider === 'compatible'" label="API 地址（Base URL 或完整 chat/completions 地址）"><el-input v-model="config.baseUrl" placeholder="例如 https://api.deepseek.com" /></el-form-item>
      <el-form-item label="API Key（更换服务后请重新填写；本机接口可留空）"><el-input v-model="key" type="password" show-password autocomplete="off" :placeholder="config.hasKey ? '密钥已保存；同一服务留空保持原值' : '粘贴自己的 API Key'" /></el-form-item>
      <el-form-item label="模型"><el-input v-model="config.model" placeholder="qwen-plus" /></el-form-item>
      <el-form-item v-if="config.provider === 'qwen'" label="业务空间 ID（北京地域；旧接口可留空）"><el-input v-model="config.workspace" /></el-form-item>
      <el-button type="primary" :disabled="busy || !api" @click="save(false)">保存</el-button>
      <el-button :disabled="busy || !api" @click="test">测试已保存设置</el-button>
      <el-button :disabled="busy || !config.hasKey" @click="save(true)">移除密钥</el-button>
    </el-form>
    <p role="status">{{ status }}</p>
    <p>分析仅在点击后调用，发送前展示目标服务及脱敏特征；不发送原文件名、完整路径或文件内容。密钥由 Windows 加密保存，测试和识别可能产生服务商费用。</p>
    <p>通用模式支持 Chat Completions 协议，例如 DeepSeek 及兼容服务；不自动联网。百炼模式支持联网搜索。Responses、Claude 和 Gemini 的原生协议需通过兼容网关使用，不能仅替换地址。AI 说明不改变清理权限。</p>
  </section>
</template>
