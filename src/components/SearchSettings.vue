<script setup>
import { computed, onMounted, ref, watch } from 'vue'
import { ElForm, ElFormItem } from 'element-plus'
import 'element-plus/es/components/form/style/css'
import 'element-plus/es/components/form-item/style/css'
import { SEARCH_GUIDES } from '../data/ai-services.mjs'
const api = window.trashVoidAPI
const config = ref({ searchProvider: 'none', searchHasKey: false, searchMessage: '正在读取搜索设置…' })
const provider = ref('tavily')
const key = ref('')
const busy = ref(false)
const status = ref('')
const failed = ref(false)
const guide = computed(() => SEARCH_GUIDES[provider.value])
watch(provider, () => { key.value = ''; status.value = '' })
async function load() {
  config.value = await api.aiSettings()
  provider.value = ['tavily', 'bocha', 'none'].includes(config.value.searchProvider) ? config.value.searchProvider : 'tavily'
}
onMounted(async () => { try { if (api) await load() } catch { failed.value = true; status.value = '无法读取搜索设置，请重试。' } })
async function save(clearSearchKey = false) {
  busy.value = true; failed.value = false; status.value = ''
  try {
    if (!api?.aiSaveSearch) throw new Error('请在新版桌面软件中保存搜索设置。')
    config.value = await api.aiSaveSearch({ searchProvider: provider.value, searchKey: clearSearchKey ? '' : key.value, clearSearchKey })
    key.value = ''
    status.value = clearSearchKey ? '已移除搜索密钥，AI 模型配置保留。' : config.value.searchMessage
    window.dispatchEvent(new Event('trashvoid-ai-settings-changed'))
  } catch (e) { failed.value = true; status.value = e.message || '搜索设置未保存。' }
  finally { busy.value = false }
}
async function test() {
  busy.value = true; failed.value = false; status.value = '正在用公开样例测试网页检索…'
  try {
    const result = await api.aiTestSearch()
    status.value = `检索成功，返回 ${result.sourceCount} 个网页结果。可开启 AI 解释使用。`
  } catch (e) { failed.value = true; status.value = e.message || '检索未完成，请检查密钥和网络。' }
  finally { busy.value = false }
}
async function openDocs(url) {
  try { await api.openAiSource(url) }
  catch { status.value = '无法打开服务网站。'; failed.value = true }
}
</script>
<template>
  <section class="search-settings" aria-labelledby="search-settings-title">
    <h3 id="search-settings-title">联网搜索</h3>
    <p :class="{ failed }" role="status">{{ status || config.searchMessage }}</p>
    <p class="lead">可选：让 AI 解释时能联网查网页。选服务、粘密钥、保存即可；不需要就选“关闭联网”。</p>
    <el-form label-position="top">
      <el-form-item label="搜索服务"><el-select v-model="provider" :disabled="busy" style="width:100%">
        <el-option label="Tavily" value="tavily" /><el-option label="博查（国内可直连）" value="bocha" /><el-option label="关闭联网，仅用 AI 已有知识" value="none" />
      </el-select></el-form-item>
      <el-form-item v-if="provider !== 'none'" label="搜索密钥（不是上面 AI 模型的密钥）">
        <el-input v-model="key" type="password" show-password autocomplete="off" :disabled="busy" :placeholder="config.searchHasKey && config.searchProvider === provider ? '已加密保存，留空保留' : '粘贴搜索服务提供的 API Key'" />
      </el-form-item>
      <div class="search-settings-actions">
        <el-button type="primary" :disabled="busy || !api" @click="save(false)">保存搜索设置</el-button>
        <el-button :disabled="busy || !api || !config.searchHasKey || provider !== config.searchProvider" @click="test">测试联网搜索</el-button>
        <el-button v-if="config.searchHasKey" :disabled="busy || provider !== config.searchProvider" @click="save(true)">移除搜索密钥</el-button>
      </div>
    </el-form>
    <div v-if="guide" class="search-setup-guide">
      <p class="hint">没有密钥？到下面网站登录后找 API 文档申请。</p>
      <div class="search-settings-actions"><el-button v-for="link in guide.links" :key="link.url" link type="primary" :disabled="!api" @click="openDocs(link.url)">{{ link.label }}</el-button></div>
    </div>
    <small>测试只检索公开样例，不调用 AI 功能；搜索服务可能计费。</small>
  </section>
</template>
<style scoped>
.search-settings{max-width:620px;margin-top:24px;padding-top:16px;border-top:1px solid #e6edf5}.search-settings h3{font-size:17px}.search-settings p{font-size:13px;line-height:1.6;overflow-wrap:anywhere}.search-settings small{font-size:12px;color:#63758b}.search-settings .tie-in{color:#2f6fb5;background:#f2f7fd;border-radius:6px;padding:8px 10px}.search-settings-actions{display:flex;flex-wrap:wrap;gap:8px}.search-settings-actions :deep(.el-button+.el-button){margin-left:0}.search-settings .failed{color:#b93349}
.search-setup-guide { margin: 14px 0; font-size: 13px; line-height: 1.65; }
.search-setup-guide ol { padding-left: 20px; }
</style>
