const https = require('node:https')

const SEARCH_PROVIDERS = new Set(['deepseek', 'tavily', 'bocha', 'none'])
const MAX_QUERY = 320
const MAX_RESULTS = 5
const FORMAT_SEARCH_HINTS = new Map([
  ['.pyc', 'Python bytecode __pycache__'], ['.material', 'material effect'], ['.xshader', 'shader effect']
])
const GENERIC_CLUES = new Set(['builtins', 'resources', 'data', 'scripts', 'startup', 'pycache', 'cache', 'asset', 'assets', 'package', 'node'])
const SOFTWARE_ALIASES = new Map([
  ['剪映专业版', ['剪映', 'CapCut', 'JianyingPro']], ['CapCut', ['剪映', '剪映专业版', 'JianyingPro']],
  ['《霍格沃茨之遗》', ['Hogwarts Legacy']], ['Microsoft Edge', ['Edge']], ['Visual Studio Code', ['VS Code']],
  ['FlashCenter', ['Flash Center', 'Flash中心', 'Flash 中心']]
])

function softwareNames(value) {
  const normalize = text => String(text || '').toLowerCase().replace(/[\s._-]/g, '')
  const name = normalize(value)
  for (const [canonical, aliases] of SOFTWARE_ALIASES) {
    if ([canonical, ...aliases].some(alias => normalize(alias) === name)) return [...new Set([value, canonical, ...aliases])]
  }
  return value ? [value] : []
}

function validateSearchTerm(value = '') {
  if (typeof value !== 'string') throw new Error('搜索关键词格式无效')
  const text = value.trim()
  if (text.length > 100 || /[\\/:\x00-\x1f]/.test(text)) throw new Error('请填写100字以内的软件名或关键词，不要填写完整路径')
  return text
}
function hasConflictingSearchFormat(features) {
  return ['.material', '.xshader'].includes(features.extension) &&
    ['media-file', 'archive', 'executable', 'program-resource'].includes(features.formatKind)
}

function productIdentityQuery(features, includePublisher = true) {
  if (features.recognitionTier !== 'self-reported-product' || features.identityConflict) return ''
  const quote = value => {
    const text = String(value || '').replace(/[\r\n<>"'\x60]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 100)
    return text ? '"' + text + '"' : ''
  }
  const name = quote(features.productIdentity?.name)
  const publisher = includePublisher && quote(features.productIdentity?.publisher)
  return name ? [name, publisher].filter(Boolean).join(' ') : ''
}

function searchQuery(features = {}, searchTerm = '') {
  const custom = validateSearchTerm(searchTerm)
  if (custom) return custom
  if (hasConflictingSearchFormat(features)) return ''
  const focused = productIdentityQuery(features)
  if (focused) return focused
  const parts = []
  const add = value => {
    const text = String(value || '').replace(/[\r\n<>"'`]/g, ' ').replace(/\s+/g, ' ').trim()
    if (text && text !== '未确定' && text !== '未知' && text !== '不适用（文件夹）') parts.push(text.slice(0, 100))
  }
  add(features.software)
  if (features.productIdentity && !features.identityConflict) add(features.productIdentity.publisher)
  if (features.objectType === '应用') {
    softwareNames(features.software).slice(1, 3).forEach(add)
    add(features.applicationPublisher)
    return `${[...new Set(parts)].join(' ')} 官方 主要功能 用途`.slice(0, MAX_QUERY)
  }
  if (Array.isArray(features.publicNameClues)) features.publicNameClues.filter(clue => !GENERIC_CLUES.has(String(clue).toLowerCase())).forEach(add)
  if (Array.isArray(features.publicContextClues)) features.publicContextClues.filter(clue => !GENERIC_CLUES.has(String(clue).toLowerCase())).forEach(add)
  // A phrase like "unknown local file" cannot identify a directory on the web.
  const hasIdentity = parts.length > 0
  const specificFormat = features.extension && !['未知', '不适用（文件夹）', '.bin', '.dat', '.tmp', '.exe', '.log'].includes(features.extension)
  if (!hasIdentity && !specificFormat) return ''
  if (features.extension && features.extension !== '未知') {
    add(features.extension)
    const blenderModule = features.extension === '.pyc' && (features.publicNameClues || []).includes('nodeitems_builtins')
    add(blenderModule ? 'Blender nodeitems_builtins.py source code' : FORMAT_SEARCH_HINTS.get(features.extension))
    if (features.extension === '.pyc' && !blenderModule && ['未确定', '未知', 'Python'].includes(features.software)) add('site:docs.python.org')
  }
  if (hasIdentity && features.category && features.category !== '未确定') add(features.category)
  const query = [...new Set(parts)].join(' ')
  return `${query} 文件是什么 主要作用`.slice(0, MAX_QUERY)
}

function cleanText(value, limit = 1200) {
  return String(value || '').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, limit)
}
function searchClues(features = {}, searchTerm = '') {
  const clean = values => [...new Set(values.map(value => String(value || '').trim().toLowerCase())
    .filter(value => value.length > 1 && !['未确定', '未知', 'windows', '软件', '文件', '文件夹', '用途', '应用'].includes(value)))].slice(0, 12)
  return {
    identity: clean([searchTerm, ...(features.objectType === '应用' ? softwareNames(features.software) : []), ...(features.publicNameClues || []).filter(clue => !GENERIC_CLUES.has(String(clue).toLowerCase())), ...(features.translatedNameClues || []).map(item => item.meaning)]),
    software: clean(softwareNames(features.software)),
    context: clean((features.publicContextClues || []).filter(clue => !GENERIC_CLUES.has(String(clue).toLowerCase()))),
    format: clean(features.extension && !['未知', '不适用（文件夹）', '.bin', '.dat', '.tmp', '.exe', '.log'].includes(features.extension) ? [features.extension] : [])
  }
}
function clueMatches(text, clues) {
  return clues.filter(clue => {
    if (clue.startsWith('.')) return text.includes(clue)
    if (/^[a-z0-9]{1,4}$/i.test(clue)) return text.split(/[^a-z0-9]+/i).includes(clue)
    return text.includes(clue)
  })
}
function isOfficialSource(row, features = {}) {
  const domain = String(row.domain || '').toLowerCase()
  const url = String(row.url || '').toLowerCase()
  const hostIs = host => domain === host || domain.endsWith(`.${host}`)
  if (features.extension === '.pyc' && hostIs('python.org')) return true
  if (features.software === 'Blender' && (hostIs('blender.org') || (hostIs('github.com') && /github\.com\/blender\/blender(?:\/|$)/i.test(url)))) return true
  if (features.software === 'Jupyter' && (hostIs('jupyter.org') || ['jupyter-notebook.readthedocs.io', 'jupyter-server.readthedocs.io'].some(hostIs) ||
      (hostIs('github.com') && /github\.com\/(?:jupyter\/notebook|jupyter-server\/jupyter_server)(?:\/|$)/i.test(url)))) return true
  if (softwareNames(features.software).includes('FlashCenter') && hostIs('flash.cn')) return true
  if (['剪映专业版', 'CapCut'].includes(features.software) && ['jianying.com', 'capcut.com', 'bytedance.com', 'douyin.com'].some(hostIs)) return true
  return false
}
function rankSearchResults(rows = [], features = {}, searchTerm = '') {
  const clues = searchClues(features, searchTerm)
  return rows.map((row, index) => {
    const title = String(row.title || '').toLowerCase()
    let domain = String(row.domain || '').toLowerCase()
    if (!domain) { try { domain = new URL(row.url).hostname.toLowerCase() } catch {} }
    const snippet = String(row.snippet || '').toLowerCase()
    const searchable = `${title} ${domain} ${snippet}`
    const matches = Object.fromEntries(Object.entries(clues).map(([type, values]) => [type, clueMatches(searchable, values)]))
    const officialSource = isOfficialSource(row, features)
    const titleScore = type => clueMatches(`${title} ${domain}`, clues[type]).length
    const relevance = matches.identity.length ? 'identity-match' : matches.format.length ? 'format-match' : matches.software.length ? 'product-match' : matches.context.length ? 'context-match' : 'unverified'
    const relevanceScore = (officialSource ? 100 : 0) + titleScore('identity') * 8 + matches.identity.length * 6 + titleScore('format') * 4 + matches.format.length * 3 + titleScore('software') * 2 + matches.software.length + matches.context.length
    return { ...row, domain, matchedClues: [...new Set(Object.values(matches).flat())], matches, relevance, officialSource, relevanceScore, sourceOrder: index }
  }).sort((a, b) => b.relevanceScore - a.relevanceScore || a.sourceOrder - b.sourceOrder)
    .map(({ sourceOrder, ...row }) => row)
}
function normalizeResults(provider, data) {
  const rows = provider === 'tavily' ? data?.results : provider === 'bocha' ? data?.data?.webPages?.value : data?.web?.results
  if (!Array.isArray(rows)) return []
  const results = rows.filter(row => row && typeof row === 'object').map(row => {
    let url = ''
    try {
      const parsed = new URL(row.url)
      if (parsed.protocol === 'https:' && !parsed.username && !parsed.password) url = parsed.href
    } catch {}
    let domain = ''
    try { domain = new URL(url).hostname.toLowerCase() } catch {}
    return { title: cleanText(row.title || row.name || '搜索结果', 180), url, domain, snippet: cleanText(row.content || row.description || row.snippet || row.summary, 1000) }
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
  if (!['tavily', 'bocha'].includes(provider)) throw new Error('未选择外部搜索服务')
  if (!key) throw new Error(`请填写 ${provider === 'tavily' ? 'Tavily' : '博查'} 搜索 API Key`)
  if (typeof query !== 'string' || !query.trim() || query.length > MAX_QUERY) throw new Error('没有可用于联网查找的关键词')
  if (provider === 'tavily') {
    const data = await transport(new URL('https://api.tavily.com/search'), {
      method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
      body: { query, search_depth: 'basic', max_results: MAX_RESULTS, include_answer: false, include_raw_content: false },
      signal: requestSignal
    })
    return normalizeResults(provider, data)
  }
  // 博查（国内可直连），与 Tavily 一样是 JSON POST，返回 webPages.value。
  const data = await transport(new URL('https://api.bochaai.com/v1/web-search'), {
    method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
    body: { query, count: MAX_RESULTS, summary: true, freshness: 'noLimit' },
    signal: requestSignal
  })
  return normalizeResults(provider, data)
}

module.exports = { SEARCH_PROVIDERS, searchQuery, hasConflictingSearchFormat, productIdentityQuery, searchWeb, normalizeResults, rankSearchResults, softwareNames, validateSearchTerm, MAX_QUERY, MAX_RESULTS }
