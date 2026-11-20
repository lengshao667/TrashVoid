// 常见大模型的接入信息。地址与默认模型只做“省事”用途，用户随时可以改模型名。
// 密钥格式只用于“唯一可判断”的情况；sk- 开头的密钥多家长得一样，必须让用户选服务商。
export const CUSTOM_PROVIDER = 'custom'
export const AUTO_PROVIDER = 'auto'

export const AI_PROVIDERS = [
  {
    id: 'zhipu',
    label: '智谱 GLM',
    provider: 'compatible',
    baseUrl: 'https://open.bigmodel.cn/api/paas/v4',
    model: 'glm-4.7-flash',
    keyPattern: /^[0-9a-f]{32}\.[A-Za-z0-9]{16}$/i,
    builtinSearch: false,
    freeHint: true
  },
  {
    id: 'deepseek',
    label: 'DeepSeek',
    provider: 'compatible',
    baseUrl: 'https://api.deepseek.com',
    model: 'deepseek-chat',
    builtinSearch: false
  },
  {
    id: 'kimi',
    label: 'Kimi（Moonshot）',
    provider: 'compatible',
    baseUrl: 'https://api.moonshot.cn/v1',
    model: 'moonshot-v1-8k',
    builtinSearch: false
  },
  {
    id: 'openai',
    label: 'OpenAI',
    provider: 'compatible',
    baseUrl: 'https://api.openai.com/v1',
    model: 'gpt-4o-mini',
    keyPattern: /^sk-(?:proj|svcacct)-/,
    builtinSearch: false
  },
  {
    id: 'doubao',
    label: '豆包（火山方舟）',
    provider: 'compatible',
    baseUrl: 'https://ark.cn-beijing.volces.com/api/v3',
    // 方舟要求填控制台里的“接入点 ID”，不是模型名本身，所以这里不预设。
    model: '',
    modelPlaceholder: '填控制台里的接入点 ID，例如 ep-2025xxxx-xxxxx',
    builtinSearch: false
  },
  {
    id: 'dashscope',
    label: '通义百炼（自带联网）',
    provider: 'qwen',
    baseUrl: '',
    model: 'qwen-plus',
    // 百炼原生接口会带 enable_search，不需要另外的搜索密钥。
    builtinSearch: true
  }
]

export function providerById(id) {
  return AI_PROVIDERS.find(item => item.id === id) || null
}

// 只返回唯一确定的匹配；sk- 这类共用前缀一律返回 null，交给用户选。
export function detectProvider(key) {
  const text = String(key || '').trim()
  if (!text) return null
  const matches = AI_PROVIDERS.filter(item => item.keyPattern && item.keyPattern.test(text))
  return matches.length === 1 ? matches[0] : null
}

// 旧配置里的地址常带后缀（…/v4/chat/completions），所以先按域名认，再按前缀认。
const PROVIDER_HOSTS = [
  ['open.bigmodel.cn', 'zhipu'],
  ['api.deepseek.com', 'deepseek'],
  ['api.moonshot.cn', 'kimi'],
  ['api.openai.com', 'openai'],
  ['ark.cn-beijing.volces.com', 'doubao'],
  ['dashscope.aliyuncs.com', 'dashscope']
]

export function providerByBaseUrl(baseUrl) {
  const value = String(baseUrl || '').trim().toLowerCase()
  if (!value) return null
  const byHost = PROVIDER_HOSTS.find(([host]) => value.includes(host))
  if (byHost) return providerById(byHost[1])
  return AI_PROVIDERS.find(item => item.baseUrl && value.startsWith(item.baseUrl.replace(/\/+$/, '').toLowerCase())) || null
}

// 已保存的配置要能回到下拉：先按地址认，再按原生接口认。
export function selectionForConfig(config = {}) {
  if (config.provider === 'qwen') return 'dashscope'
  const matched = providerByBaseUrl(config.baseUrl)
  if (matched) return matched.id
  return config.baseUrl ? CUSTOM_PROVIDER : AUTO_PROVIDER
}
