// Parse locally; never execute pasted commands or infer a provider from a secret.
export function parseAiConnection(input) {
  const text = String(input || '').trim()
  if (!text) return { error: '没有可识别的内容。' }
  let data
  try { data = JSON.parse(text) } catch {}
  if (!data || typeof data !== 'object' || Array.isArray(data)) data = {}
  const value = (...names) => names.map(name => data[name]).find(item => typeof item === 'string' && item.trim())?.trim() || ''
  const line = pattern => text.match(pattern)?.[1]?.trim().replace(/^['"]|['"]$/g, '') || ''
  const urls = [...text.matchAll(/https?:\/\/[^\s'"<>]+/gi)].map(match => match[0].replace(/[),;]+$/, ''))
  const uniqueUrls = [...new Set(urls)]
  let baseUrl = value('base_url', 'baseUrl', 'api_url', 'apiUrl', 'endpoint', 'url') || line(/^(?:export\s+)?(?:OPENAI_)?(?:BASE_URL|API_URL|ENDPOINT)\s*[:=]\s*(.+)$/im)
  if (!baseUrl && uniqueUrls.length === 1) baseUrl = uniqueUrls[0]
  if (!baseUrl && uniqueUrls.length > 1) return { error: '发现多个地址，请单独粘贴 API 配置。' }
  if (baseUrl) {
    try {
      const url = new URL(baseUrl)
      if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) throw Error()
    } catch { return { error: 'API 地址无效，或地址中包含账号、参数。请填写不含密钥的服务地址。' } }
  }
  let key = value('api_key', 'apiKey', 'key', 'token') || line(/^(?:export\s+)?(?:OPENAI_)?(?:API_KEY|TOKEN)\s*[:=]\s*(.+)$/im)
  if (!key) key = text.match(/\bBearer\s+([^\s'"\\]+)/i)?.[1] || ''
  const model = value('model', 'model_id', 'modelId') || line(/^(?:export\s+)?(?:OPENAI_)?MODEL(?:_ID)?\s*[:=]\s*(.+)$/im)
  if (!key && !baseUrl && !model && !/[\r\n\s{}]/.test(text)) key = text
  if (key && /[\r\n\s]/.test(key)) return { error: '密钥格式无法识别，请检查后重试。' }
  if (!key && !baseUrl && !model) return { error: '没有识别到 API 地址、模型名或密钥，请检查格式。' }
  return { baseUrl, key, model }
}
