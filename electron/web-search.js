const https = require('node:https')

const SEARCH_PROVIDERS = new Set(['deepseek', 'tavily', 'brave', 'none'])
const MAX_QUERY = 320
const MAX_RESULTS = 5

function validateSearchTerm(value = '') {
  if (typeof value !== 'string') throw new Error('搜索关键词格式无效')
  const text = value.trim().replace(/\s+/g, ' ')
  if (text.length > 100 || /[\\/:\x00-\x1f]/.test(text)) throw new Error('请填写100字以内的软件名或关键词，不要填写完整路径')
  return text
}
function searchQuery(features = {}, searchTerm = '') {
  const parts = []
  const add = value => {
    const text = String(value || '').replace(/[\r\n<>"'`]/g, ' ').replace(/\s+/g, ' ').trim()
    if (text && text !== '未确定' && text !== '未知' && text !== '不适用（文件夹）') parts.push(text.slice(0, 100))
  }
  add(validateSearchTerm(searchTerm))
  add(features.software)
  if (Array.isArray(features.publicNameClues)) features.publicNameClues.forEach(add)
  // A phrase like "unknown local file" cannot identify a directory on the web.
  const hasIdentity = parts.length > 0
  const specificFormat = features.extension && !['未知', '不适用（文件夹）', '.bin', '.dat', '.tmp', '.exe', '.log'].includes(features.extension)
  if (!hasIdentity && !specificFormat) return ''
  if (features.extension && features.extension !== '未知') add(features.extension)
  if (hasIdentity && features.category && features.category !== '未确定') add(features.category)
  const query = [...new Set(parts)].join(' ')
  return `${query} 文件是什么 主要作用`.slice(0, MAX_QUERY)
}

function cleanText(value, limit = 1200) {
  return String(value || '').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, limit)
}
function searchClues(features = {}, searchTerm = '') {
  const raw = [searchTerm, features.software, ...(features.publicNameClues || []), ...(features.translatedNameClues || []).map(item => item.meaning)]
  const ignored = new Set(['未确定', '未知', 'windows', '软件', '文件', '文件夹', '用途', '应用'])
  return [...new Set(raw.map(value => String(value || '').trim().toLowerCase()).filter(value => value.length > 1 && !ignored.has(value)))].slice(0, 12)
}
function rankSearchResults(rows = [], features = {}, searchTerm = '') {
  const clues = searchClues(features, searchTerm)
  return rows.map((row, index) => {
    const title = String(row.title || '').toLowerCase()
    let domain = String(row.domain || '').toLowerCase()
    if (!domain) { try { domain = new URL(row.url).hostname.toLowerCase() } catch {} }
    const snippet = String(row.snippet || '').toLowerCase()
    const matchedClues = clues.filter(clue => title.includes(clue) || domain.includes(clue) || snippet.includes(clue))
    const titleMatches = clues.filter(clue => title.includes(clue) || domain.includes(clue)).length
    return { ...row, domain, matchedClues, relevance: matchedClues.length ? 'identity-match' : 'unverified', relevanceScore: titleMatches * 3 + matchedClues.length, sourceOrder: index }
  }).sort((a, b) => b.relevanceScore - a.relevanceScore || a.sourceOrder - b.sourceOrder)
    .map(({ sourceOrder, ...row }) => row)
}
function normalizeResults(provider, data) {
  const rows = provider === 'tavily' ? data?.results : data?.web?.results
  if (!Array.isArray(rows)) return []
  const results = rows.filter(row => row && typeof row === 'object').map(row => {
    let url = ''
    try {
      const parsed = new URL(row.url)
      if (parsed.protocol === 'https:' && !parsed.username && !parsed.password) url = parsed.href
    } catch {}
    let domain = ''
    try { domain = new URL(url).hostname.toLowerCase() } catch {}
    return { title: cleanText(row.title || '搜索结果', 180), url, domain, snippet: cleanText(row.content || row.description || row.snippet, 1000) }
  }).filter(row => row.url && row.snippet)
  return [...new Map(results.map(row => [row.url, row])).values()].slice(0, MAX_RESULTS)
}

function requestCancelledError(signal) {
  if (['AI_REQUEST_TIMEOUT', 'AI_SETTINGS_CHANGED'].includes(signal?.reason?.code)) return signal.reason
  const error = new Error('搜索请求已被新的请求替换')
  error.code = 'AI_REQUEST_REPLACED'
  return error
}

function requestJson(url, { method = 'GET', headers = {}, body, signal } = {}) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(requestCancelledError(signal))
    const request = https.request(url, { method, headers: { Accept: 'application/json', ...headers } }, response => {
      let raw = ''
      response.setEncoding('utf8')
      response.on('data', chunk => { raw += chunk; if (raw.length > 1024 * 1024) request.destroy(new Error('搜索结果过大')) })
      response.on('error', () => reject(signal?.aborted ? requestCancelledError(signal) : new Error('搜索响应中断')))
      response.on('end', () => {
        if (response.statusCode < 200 || response.statusCode >= 300) return reject(new Error(`搜索服务失败（HTTP ${response.statusCode}）`))
        try { resolve(JSON.parse(raw)) } catch { reject(new Error('搜索服务返回格式无效')) }
      })
    })
    const abort = () => request.destroy(requestCancelledError(signal))
    signal?.addEventListener('abort', abort, { once: true })
    const timer = setTimeout(() => request.destroy(new Error('搜索请求超时')), 20000)
    request.on('close', () => { clearTimeout(timer); signal?.removeEventListener('abort', abort) })
    request.on('error', error => reject(error?.code === 'AI_REQUEST_REPLACED' || error.message.includes('搜索') ? error : new Error('搜索网络请求失败')))
    if (body) request.write(JSON.stringify(body))
    request.end()
  })
}

async function searchWeb(provider, key, query, transportOrSignal = requestJson, signal) {
  const transport = typeof transportOrSignal === 'function' ? transportOrSignal : requestJson
  const requestSignal = typeof transportOrSignal === 'function' ? signal : transportOrSignal
  if (!['tavily', 'brave'].includes(provider)) throw new Error('未选择外部搜索服务')
  if (!key) throw new Error(`请填写 ${provider === 'tavily' ? 'Tavily' : 'Brave Search'} 搜索 API Key`)
  if (typeof query !== 'string' || !query.trim() || query.length > MAX_QUERY) throw new Error('没有可用于联网查找的关键词')
  if (provider === 'tavily') {
    const data = await transport(new URL('https://api.tavily.com/search'), {
      method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
      body: { query, search_depth: 'basic', max_results: MAX_RESULTS, include_answer: false, include_raw_content: false },
      signal: requestSignal
    })
    return normalizeResults(provider, data)
  }
  const url = new URL('https://api.search.brave.com/res/v1/web/search')
  url.searchParams.set('q', query); url.searchParams.set('count', String(MAX_RESULTS)); url.searchParams.set('safesearch', 'moderate')
  const data = await transport(url, { headers: { 'X-Subscription-Token': key }, signal: requestSignal })
  return normalizeResults(provider, data)
}

module.exports = { SEARCH_PROVIDERS, searchQuery, searchWeb, normalizeResults, rankSearchResults, validateSearchTerm, MAX_QUERY, MAX_RESULTS }
