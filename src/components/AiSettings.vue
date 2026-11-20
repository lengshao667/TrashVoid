<script setup>
import { onMounted, ref, watch } from 'vue'
import { ElForm, ElFormItem, ElMessage, ElSelect, ElOption } from 'element-plus'
import 'element-plus/es/components/form/style/css'
import 'element-plus/es/components/form-item/style/css'
import 'element-plus/es/components/select/style/css'
import AiExplanationSwitch from './AiExplanationSwitch.vue'
import SearchSettings from './SearchSettings.vue'
import { QWEN_GUIDE } from '../data/ai-services.mjs'
import { AI_PROVIDERS, AUTO_PROVIDER, CUSTOM_PROVIDER, detectProvider, providerById, selectionForConfig } from '../data/ai-providers.mjs'
import { parseAiConnection } from '../utils/parse-ai-connection.mjs'

const api = window.trashVoidAPI
const config = ref({ enabled: false, provider: 'compatible', baseUrl: '', model: '', workspace: '', hasKey: false })
const key = ref('')
const busy = ref(false)
const status = ref('')
const selection = ref(AUTO_PROVIDER)
// 打开设置时只是“还原已保存的选择”，不能借机把用户改过的模型名换回默认值。
const restoring = ref(false)

const ZHIPU_CREATE = 'https://bigmodel.cn/usercenter/proj-mgmt/apikeys'
const chosen = () => providerById(selection.value)
const showsAddress = () => selection.value === CUSTOM_PROVIDER

// 选服务商只改“待保存”的草稿，不落盘；点“导入并保存”才生效。
function applyProvider(id, { keepAddress = false } = {}) {
  selection.value = id
  const item = providerById(id)
  if (!item) return
  config.value.provider = item.provider
  config.value.workspace = ''
  if (item.baseUrl) config.value.baseUrl = item.baseUrl
  else if (!keepAddress) config.value.baseUrl = ''
  if (item.model) config.value.model = item.model
  // 有的服务商不预设模型（方舟要填接入点 ID），此时清空，免得留下上一家的模型名。
  else if (!keepAddress) config.value.model = ''
}

watch(selection, id => {
  if (restoring.value) return
  const item = providerById(id)
  if (item) applyProvider(id)
}, { flush: 'sync' })

// IPC 抛回来的错误会带上 Electron 的前缀，界面上只留人话。
function plainError(error) {
  const raw = String(error?.message || error || '连接失败')
  return raw.replace(/^Error invoking remote method '[^']+':\s*/i, '').replace(/^Error:\s*/i, '').trim() || '连接失败'
}

function pasteConnection(event) {
  const parsed = parseAiConnection(event.clipboardData?.getData('text/plain'))
  if (parsed.error) { status.value = parsed.error; return }
  if (parsed.baseUrl) {
    config.value.provider = 'compatible'
    config.value.baseUrl = parsed.baseUrl
    selection.value = CUSTOM_PROVIDER
  }
  if (parsed.model) config.value.model = parsed.model
  if (parsed.key) {
    key.value = parsed.key
    const detected = detectProvider(parsed.key)
    if (!parsed.baseUrl && detected) applyProvider(detected.id, { keepAddress: true })
  }
  status.value = '已填入，点“导入并保存”生效。'
}

// 导入并保存：先识别，再落盘，最后自动测试一次。
async function importAndSave() {
  const text = (key.value || '').trim()
  const parsed = text ? parseAiConnection(text) : {}
  if (parsed?.error && !config.value.hasKey) { status.value = parsed.error; return }
  if (text) {
    if (parsed.baseUrl) {
      config.value.provider = 'compatible'
      config.value.baseUrl = parsed.baseUrl
      selection.value = CUSTOM_PROVIDER
      if (parsed.model) config.value.model = parsed.model
      if (parsed.key) key.value = parsed.key
    } else if (parsed.key) {
      key.value = parsed.key
      const detected = detectProvider(parsed.key)
      if (detected) applyProvider(detected.id, { keepAddress: true })
      else if (!providerById(selection.value) && selection.value !== CUSTOM_PROVIDER) {
        status.value = '这把密钥看不出是哪家（可能是 DeepSeek / OpenAI / Kimi），请先在“服务商”里选一家。'
        return
      }
    }
  }
  if (!providerById(selection.value) && selection.value !== CUSTOM_PROVIDER) {
    status.value = '请先在“服务商”里选一家，或选“自定义地址”。'
    return
  }
  if (selection.value === CUSTOM_PROVIDER && !config.value.baseUrl.trim()) {
    status.value = '选“自定义地址”时要填服务地址（Base URL）。'
    return
  }
  if (!config.value.model.trim()) {
    status.value = providerById(selection.value)?.modelPlaceholder
      ? `还缺模型名：豆包要填控制台里的接入点 ID（ep- 开头）。`
      : '还缺模型名；选服务商会自动填，也可以自己写。'
    return
  }
  await save(false)
  await autoTest()
}

async function save(clearKey = false) {
  busy.value = true
  try {
    const { provider, baseUrl, model, workspace, enabled } = config.value
    config.value = await api.aiSave({ provider, baseUrl, model, workspace, enabled: clearKey ? false : enabled, key: clearKey ? '' : key.value, clearKey })
    window.dispatchEvent(new Event('trashvoid-ai-settings-changed'))
    key.value = ''
    if (clearKey) ElMessage.success('已移除密钥并关闭 AI')
  } catch (e) { status.value = plainError(e); throw e }
  finally { busy.value = false }
}

// 保存成功后自动验一次；失败就保持关闭并说明原因，不假装能用。
async function autoTest() {
  busy.value = true
  try {
    const result = await api.aiTest()
    if (!result || typeof result !== 'object' || !result.text) throw Error('没有返回结果')
    status.value = result.grounded ? '已保存并连上，能返回联网来源。' : '已保存并连上。'
    ElMessage.success('已保存并连接成功')
  } catch (error) {
    const message = plainError(error)
    // 联网搜索没查到东西，说明搜索服务没配好，模型本身是通的：保存成功即可用。
    if (/未找到相关网页|搜索|联网/.test(message)) {
      status.value = `已保存。联网搜索没返回结果（${message}），AI 识别不受影响；要用联网再检查下面的搜索密钥。`
      ElMessage.warning('已保存；联网搜索暂不可用')
      return
    }
    // 存下来的配置仍然有效，只是这次没连上；保持关闭，改好再点一次。
    if (config.value.enabled) await api.aiSetEnabled(false, 'ai').catch(() => {})
    status.value = `已保存，但测试没通过：${message}。AI 保持关闭。`
  } finally { busy.value = false }
}

async function test() {
  busy.value = true; status.value = '正在测试连接…'
  try {
    const r = await api.aiTest()
    status.value = r.grounded ? '连接成功，能返回联网来源。' : r.search?.status === 'disabled' ? '连接测试通过（测试不跑联网搜索，搜索是否可用请点下面的“测试联网搜索”）。' : '模型连接成功，但没有返回可核对的联网来源。'
  } catch (e) { status.value = plainError(e) }
  finally { busy.value = false }
}

async function openOfficial(url) {
  try { await api.openAiSource(url) } catch { status.value = '无法打开官网，请检查浏览器。' }
}

onMounted(async () => {
  busy.value = true
  try {
    if (api) config.value = await api.aiSettings()
    restoring.value = true
    selection.value = selectionForConfig(config.value)
    restoring.value = false
  } catch { status.value = '设置读取失败' }
  finally { busy.value = false }
})
</script>

<template>
  <section class="ai-settings">
    <h3>智能解释</h3>
    <p class="lead">配置好 AI 后，识别文件时可以让 AI 补充说明；粘上 API Key、选好服务商点“导入并保存”即可，能自动认出的密钥会填好地址和模型。</p>
    <p class="lead">如果模型不自带联网，还要同时配好下面的“联网搜索”，AI 才能查网页。</p>
    <el-form label-position="top" :disabled="busy">
      <h4 id="ai-explanation-heading" class="ai-option-heading" tabindex="-1">解释开关</h4>
      <el-form-item><AiExplanationSwitch :disabled="busy" @change="config.enabled = $event.enabled; config.autoExplain = $event.autoExplain" /></el-form-item>
      <h4 id="ai-connection-heading" class="ai-option-heading ai-connection-heading" tabindex="-1">服务连接</h4>
      <el-form-item label="API Key（服务密钥）">
        <el-input v-model="key" type="password" show-password autocomplete="off" :placeholder="config.hasKey ? '已保存；同一服务留空保持原值' : '粘贴 API Key，也可以粘贴完整配置'" @paste.prevent="pasteConnection" />
      </el-form-item>
      <el-form-item label="服务商">
        <el-select v-model="selection" placeholder="自动识别">
          <el-option label="自动识别（看密钥格式）" :value="AUTO_PROVIDER" />
          <el-option v-for="item in AI_PROVIDERS" :key="item.id" :label="item.label" :value="item.id" />
          <el-option label="自定义地址…" :value="CUSTOM_PROVIDER" />
        </el-select>
      </el-form-item>
      <el-form-item v-if="showsAddress()" label="服务地址（Base URL）">
        <el-input v-model="config.baseUrl" placeholder="例如 https://your-gateway/v1" />
      </el-form-item>
      <el-form-item label="模型">
        <el-input v-model="config.model" :placeholder="providerById(selection)?.modelPlaceholder || '选服务商会自动填，也可以自己写'" />
      </el-form-item>
      <div class="actions">
        <el-button type="primary" :disabled="busy || !api" @click="importAndSave">导入并保存</el-button>
        <el-button :disabled="busy || !api" @click="test">测试</el-button>
        <el-button :disabled="busy || !config.hasKey" @click="save(true)">移除密钥</el-button>
      </div>
      <p class="hint">没有 API？<el-button link type="primary" :disabled="!api" @click="openOfficial(ZHIPU_CREATE)">可以去智谱免费申请</el-button>（有免费额度，限速与价格以官网为准）。</p>
      <p v-if="chosen() && !chosen().builtinSearch" class="hint">要让 AI 查网页，请在下面的「联网搜索」里配置搜索服务。</p>
      <aside v-if="selection === 'dashscope'" class="setup-guide" aria-labelledby="qwen-guide-title">
        <h4 id="qwen-guide-title">百炼联网</h4>
        <ol><li v-for="step in QWEN_GUIDE.steps" :key="step">{{ step }}</li></ol>
        <div class="guide-links"><el-button v-for="link in QWEN_GUIDE.links" :key="link.url" link type="primary" :disabled="!api" @click="openOfficial(link.url)">{{ link.label }}</el-button></div>
      </aside>
    </el-form>
    <p role="status">{{ status }}</p>
    <div id="ai-web-section" class="ai-search-section" tabindex="-1">
      <SearchSettings v-if="!chosen() || !chosen().builtinSearch" />
      <template v-else><h3>联网搜索</h3><p class="hint">这家自带联网搜索，不用再填搜索密钥；百炼需要在北京地域开通并创建 API Key。</p></template>
    </div>
  </section>
</template>

<style scoped>
.ai-settings { max-width: 760px; }
.ai-option-heading { margin: 12px 0; font-size: 14px; font-weight: 600; }
.ai-connection-heading, .ai-search-section { border-top: 1px solid var(--line); padding-top: 16px; }
.ai-search-section { margin-top: 20px; }
.ai-settings p, .ai-settings li { font-size: 13px; line-height: 1.65; overflow-wrap: anywhere; }
.ai-settings :deep(.el-select) { width: 100%; }
.lead { margin: 4px 0 14px; color: #4b5b70; }
.actions { display: flex; flex-wrap: wrap; gap: 8px; margin: 6px 0 10px; }
.actions :deep(.el-button + .el-button) { margin-left: 0; }
.hint { margin: 0 0 12px; color: #63758b; }
.setup-guide { margin: 12px 0 8px; padding: 12px 14px; border: 1px solid #dce5f2; border-radius: 8px; background: #f7f9fe; }
.setup-guide h4 { margin: 0 0 6px; font-size: 14px; }
.setup-guide ol { padding-left: 18px; margin: 6px 0; }
.guide-links { display: flex; flex-wrap: wrap; gap: 10px; }
.guide-links :deep(.el-button + .el-button) { margin-left: 0; }
</style>
