<script setup>
import { onMounted, ref, watch } from 'vue'
import { ElMessage } from 'element-plus'
import AiExplanationSwitch from './AiExplanationSwitch.vue'
import SearchSettings from './SearchSettings.vue'
import { GLM_RECOMMENDATION, QWEN_GUIDE } from '../data/ai-services.mjs'
const api = window.trashVoidAPI
const config = ref({ enabled: false, provider: 'compatible', baseUrl: '', model: '', workspace: '', hasKey: false })
const key = ref('')
const busy = ref(false)
const status = ref('')
watch(() => config.value.provider, () => { key.value = ''; status.value = '' })
function applyGlmExample() {
  Object.assign(config.value, { provider: GLM_RECOMMENDATION.provider, baseUrl: GLM_RECOMMENDATION.baseUrl, model: GLM_RECOMMENDATION.model })
  key.value = ''
  status.value = '已填入免费 GLM 示例，尚未保存。请填写智谱密钥。'
}
async function openOfficial(url) {
  try { await api.openAiSource(url) } catch { status.value = '无法打开官网，请检查浏览器。' }
}
onMounted(async () => { busy.value = true; try { if (api) config.value = await api.aiSettings() } catch { status.value = '设置读取失败' } finally { busy.value = false } })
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
  busy.value = true; status.value = '正在测试已保存的连接设置…'
  try { const r = await api.aiTest(); status.value = r.grounded ? '连接成功，已返回联网来源。' : r.search?.status === 'disabled' ? '模型连接成功。当前未开启联网搜索，这是正常的。' : '模型连接成功，但没有返回可核对的联网来源。' }
  catch(e) { status.value = e.message }
  finally { busy.value = false }
}
</script>
<template>
  <section class="ai-settings">
    <h3>设置 AI 服务</h3>
    <aside v-if="config.provider === 'compatible'" class="setup-guide" aria-labelledby="glm-guide-title">
      <div class="setup-guide-heading"><h4 id="glm-guide-title">不知道选什么？先试免费 GLM</h4><el-button type="primary" plain :disabled="busy || !api" @click="applyGlmExample">填入免费 GLM 示例</el-button></div>
      <ol><li v-for="step in GLM_RECOMMENDATION.steps" :key="step">{{ step }}</li></ol>
      <p>{{ GLM_RECOMMENDATION.note }}</p>
      <div class="guide-links"><el-button v-for="link in GLM_RECOMMENDATION.links" :key="link.url" link type="primary" :disabled="!api" @click="openOfficial(link.url)">{{ link.label }}</el-button></div>
      <small>官方信息核对：{{ GLM_RECOMMENDATION.checkedAt }}。</small>
    </aside>
    <el-form label-position="top" :disabled="busy">
      <el-form-item><AiExplanationSwitch :disabled="busy" @change="config.enabled = $event.enabled; config.autoExplain = $event.autoExplain" /></el-form-item>
      <el-form-item label="接入方式">
        <el-select v-model="config.provider">
          <el-option label="通用模型 API（OpenAI 兼容，可填写各家模型）" value="compatible" />
          <el-option label="百炼原生接口（保留自带联网搜索）" value="qwen" />
        </el-select>
      </el-form-item>
      <p v-if="config.provider === 'compatible'" class="provider-hint">GLM、DeepSeek、其他服务商或本机模型都可以用兼容入口接入。这里填写 API 地址，不是聊天网页地址；只有专有格式、没有兼容入口的 API 不能直接混用。</p>
      <el-form-item v-if="config.provider === 'compatible'" label="服务地址（API 地址）"><el-input v-model="config.baseUrl" placeholder="填写官方文档给出的 Base URL；也支持完整 /chat/completions 地址" /></el-form-item>
      <el-form-item label="服务密钥（API Key；更换服务需重新填写，本机服务可留空）"><el-input v-model="key" type="password" show-password autocomplete="off" :placeholder="config.hasKey ? '密钥已保存；同一服务留空保持原值' : '粘贴从服务商获取的密钥'" /></el-form-item>
      <el-form-item label="模型名称（可自由填写）"><el-input v-model="config.model" :placeholder="config.provider === 'qwen' ? '填写支持百炼联网的模型，例如 qwen-plus' : '填写服务商文档中的模型 ID，不限 GLM'" /></el-form-item>
      <el-form-item v-if="config.provider === 'qwen'" label="业务空间 ID（北京地域；旧接口可留空）"><el-input v-model="config.workspace" /></el-form-item>
      <el-button type="primary" :disabled="busy || !api" @click="save(false)">保存</el-button>
      <el-button :disabled="busy || !api" @click="test">测试已保存设置</el-button>
      <el-button :disabled="busy || !config.hasKey" @click="save(true)">移除密钥</el-button>
      <p class="provider-hint">密钥加密保存在本机。连接测试只发送公开样例，不上传你的文件。</p>
    </el-form>
    <p role="status">{{ status }}</p>
    <aside v-if="config.provider === 'qwen'" class="setup-guide" aria-labelledby="qwen-guide-title">
      <h4 id="qwen-guide-title">百炼联网：沿用现有方式</h4>
      <ol><li v-for="step in QWEN_GUIDE.steps" :key="step">{{ step }}</li></ol>
      <p>{{ QWEN_GUIDE.note }}</p>
      <div class="guide-links"><el-button v-for="link in QWEN_GUIDE.links" :key="link.url" link type="primary" :disabled="!api" @click="openOfficial(link.url)">{{ link.label }}</el-button></div>
    </aside>
    <SearchSettings v-if="config.provider === 'compatible'" />
  </section>
</template>
<style scoped>
.ai-settings { max-width: 760px; }
.ai-settings p, .ai-settings li { font-size: 13px; line-height: 1.75; overflow-wrap: anywhere; }
.ai-settings :deep(.el-select) { width: 100%; }
.provider-hint { margin: 8px 0 14px; color: #63758b; }
.setup-guide { margin: 16px 0 22px; padding: 16px 18px; border: 1px solid #dce5f2; border-radius: 8px; background: #f7f9fe; }
.setup-guide-heading, .guide-links { display: flex; align-items: center; flex-wrap: wrap; gap: 10px; }
.setup-guide h4 { margin: 0; color: #172d48; font-size: 15px; }
.setup-guide ol { padding-left: 20px; margin: 10px 0; }
.setup-guide p { margin: 8px 0; }
.setup-guide small { display: block; margin-top: 10px; font-size: 12px; line-height: 1.6; color: #63758b; }
.guide-links :deep(.el-button + .el-button) { margin-left: 0; }
</style>
