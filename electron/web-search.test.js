const test = require('node:test')
const assert = require('node:assert/strict')
const { searchQuery, normalizeResults, searchWeb } = require('./web-search')

test('Search query uses public clues and excludes local path and personal names', () => {
  const query = searchQuery({ software: '百度网盘', softwarePurpose: '下载与网盘', verifiedFormat: '不适用（文件夹）', localDescription: '百度网盘相关的本地下载文件夹', extension: '不适用（文件夹）', kind: 'personal-data' })
  assert.match(query, /百度网盘/); assert.match(query, /文件是什么/)
  assert.doesNotMatch(query, /Users|private|D:|\\/)
  assert.ok(query.length <= 320)
})

test('Search adapters keep only safe HTTPS results and bounded snippets', () => {
  const tavily = normalizeResults('tavily', { results: [
    { title: '百度网盘下载目录', url: 'https://example.com/a', content: '<b>说明</b> 资料 '.repeat(400) },
    { title: 'bad', url: 'http://example.com/b', content: 'skip' },
    { title: 'no url', content: 'skip' }
  ] })
  assert.equal(tavily.length, 1); assert.equal(tavily[0].title, '百度网盘下载目录'); assert.ok(tavily[0].snippet.length <= 1000)
  const brave = normalizeResults('brave', { web: { results: [{ title: '结果', url: 'https://example.com', description: '摘要' }] } })
  assert.deepEqual(brave, [{ title: '结果', url: 'https://example.com/', domain: 'example.com', snippet: '摘要' }])
})

test('Unknown directories require explicit useful terms; arbitrary paths cannot become queries', () => {
  assert.equal(searchQuery({ software: '未确定', extension: '不适用（文件夹）', kind: 'unknown' }), '')
  assert.match(searchQuery({}, 'ImHex'), /^ImHex/)
  assert.throws(() => searchQuery({}, 'C:\\Users\\private'), /完整路径/)
  const results = normalizeResults('tavily', { results: [null, { url: 'https://user:secret@example.com', content: 'no' }, { url: 'javascript:alert(1)', content: 'no' }, { url: 'https://example.com/a', content: 'yes' }, { url: 'https://example.com/a', content: 'duplicate' }] })
  assert.equal(results.length, 1)
})

test('Tavily and Brave requests follow their documented auth and response contracts', async () => {
  const tavily = await searchWeb('tavily', 'tavily-only', 'ImHex file purpose', async (url, options) => {
    assert.equal(url.href, 'https://api.tavily.com/search')
    assert.equal(options.headers.Authorization, 'Bearer tavily-only')
    assert.equal(options.body.query, 'ImHex file purpose'); assert.equal(options.body.include_raw_content, false)
    assert.doesNotMatch(JSON.stringify(options.body), /tavily-only/)
    return { results: [{ title: 'ImHex', url: 'https://example.com/imhex', content: 'Hex editor' }] }
  })
  assert.equal(tavily.length, 1)
  const brave = await searchWeb('brave', 'brave-only', 'D3DGraphics shader', async (url, options) => {
    assert.equal(url.hostname, 'api.search.brave.com'); assert.equal(url.searchParams.get('q'), 'D3DGraphics shader')
    assert.equal(options.headers['X-Subscription-Token'], 'brave-only'); assert.ok(!url.href.includes('brave-only'))
    return { web: { results: [{ title: 'Direct3D', url: 'https://example.com/d3d', description: 'Graphics' }] } }
  })
  assert.equal(brave.length, 1)
})

test('Search adapters forward cancellation to the active transport', async () => {
  const controller = new AbortController()
  const pending = searchWeb('tavily', 'search-key', 'ImHex file purpose', async (_url, options) => {
    assert.equal(options.signal, controller.signal)
    return new Promise((resolve, reject) => options.signal.addEventListener('abort', () => {
      const error = new Error('search replaced')
      error.code = 'AI_REQUEST_REPLACED'
      reject(error)
    }, { once: true }))
  }, controller.signal)
  controller.abort()
  await assert.rejects(pending, error => error.code === 'AI_REQUEST_REPLACED')
})
