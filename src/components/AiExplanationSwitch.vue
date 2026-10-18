<script setup>
import { h, onBeforeUnmount, onMounted, ref } from 'vue'
import { ElMessageBox } from 'element-plus'
const props = defineProps({ disabled: Boolean })
const emit = defineEmits(['change'])
const api = window.trashVoidAPI
const config = ref({ enabled: false, autoExplain: false })
const busy = ref(false)
const error = ref('')
async function refresh() {
  try { if (api?.aiSettings) { config.value = await api.aiSettings(); emit('change', config.value) } }
  catch { error.value = '无法读取 AI 设置，请稍后重试。' }
}
async function toggle() {
  if (busy.value || props.disabled) return
  busy.value = true; error.value = ''
  try {
    if (!api?.aiSetEnabled) throw new Error('请在新版桌面软件中设置 AI。')
    const settings = await api.aiSettings()
    const enable = !(settings.enabled && settings.autoExplain)
    if (enable) {
      if (['unavailable', 'key-required'].includes(settings.searchStatus)) throw new Error(settings.searchMessage)
      const service = settings.provider === 'compatible' ? settings.baseUrl : '阿里云百炼'
      const searchDescription = settings.provider !== 'compatible' ? '百炼联网搜索' : settings.searchProvider === 'none' ? '不联网，使用模型已有知识' : settings.searchProvider === 'tavily' ? 'Tavily 网页搜索' : 'Brave Search 网页搜索'
      await ElMessageBox.confirm(h('div', { style: { whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' } },
        `查看文件用途时使用：\n${service}\n模型：${settings.model}\n${searchDescription}\n\n自动分析会发送本地识别的软件名称、类型线索、数量，以及脱敏后的路径结构。也会补充程序自带的产品名称、厂家、版本，以及从少量配套配置得到的产品身份线索。不会发送完整配置、目录清单或其他文件正文；私人项目名称和回收站原名只在本机使用。盘符和账号文件夹使用 <系统盘>、<数据盘>、<用户> 等占位符；目录名只有列入软件公开名单的通用名称和产品词才保留，其余改成 <目录>。安装记录不会让私人目录名自动变成公开信息。原始文件名和完整路径不会发送。手动补充的搜索词会发送给所选服务，请勿填写隐私信息。\n\nAI 和搜索服务可能收费。关闭此开关后，不再发送新的分析请求。`),
      '开启 AI 解释', { confirmButtonText: '开启', cancelButtonText: '暂不开启' })
    }
    config.value = await api.aiSetEnabled(enable, settings.consentScope)
    emit('change', config.value)
    window.dispatchEvent(new Event('trashvoid-ai-settings-changed'))
  } catch (e) { if (e !== 'cancel' && e !== 'close') error.value = e.message || 'AI 开关未保存，请重试。' }
  finally { busy.value = false }
}
onMounted(() => { refresh(); window.addEventListener('trashvoid-ai-settings-changed', refresh) })
onBeforeUnmount(() => window.removeEventListener('trashvoid-ai-settings-changed', refresh))
</script>
<template>
  <div class="ai-toggle-control">
    <button type="button" class="ai-toggle" role="switch" aria-label="AI 解释" :aria-checked="config.enabled && config.autoExplain" :disabled="busy || disabled" @click="toggle">
      <span class="ai-track" aria-hidden="true"><span /></span><span>AI 解释{{ busy ? '…' : '' }}</span>
    </button>
    <p v-if="error" class="ai-toggle-error" role="alert">{{ error }}</p>
    <p v-else-if="config.consentRequired" class="ai-toggle-hint" role="status">发送的信息范围已更新，请重新开启并确认；原来的模型和密钥仍保留。</p>
  </div>
</template>
<style scoped>
.ai-toggle-control{display:flex;align-items:center;flex-wrap:wrap;gap:9px}.ai-toggle{display:inline-flex;align-items:center;gap:8px;padding:5px 0;border:0;background:none;color:#285575;cursor:pointer;font:inherit;font-size:13px}.ai-track{width:32px;height:18px;border-radius:12px;background:#8696a6;padding:2px;box-sizing:border-box}.ai-track span{display:block;width:14px;height:14px;border-radius:50%;background:white;transition:transform .16s}.ai-toggle[aria-checked="true"] .ai-track{background:#16779e}.ai-toggle[aria-checked="true"] .ai-track span{transform:translateX(14px)}.ai-toggle:focus-visible{outline:3px solid #86c5ea;outline-offset:4px}.ai-toggle:disabled{opacity:.6;cursor:default}.ai-toggle-hint{font-size:11px;color:#63758b}.ai-toggle-error{width:100%;margin:0;color:#b93349;font-size:12px;overflow-wrap:anywhere}@media(prefers-reduced-motion:reduce){.ai-track span{transition:none}}
</style>
