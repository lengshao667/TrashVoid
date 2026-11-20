const test = require('node:test')
const assert = require('node:assert')
const path = require('node:path')
const { pathToFileURL } = require('node:url')

const load = () => import(pathToFileURL(path.join(__dirname, '../src/data/ai-providers.mjs')).href)

test('Only an unambiguous key format picks a provider by itself', async () => {
  const { detectProvider } = await load()
  assert.equal(detectProvider('a'.repeat(32) + '.' + 'b'.repeat(16)).id, 'zhipu')
  assert.equal(detectProvider('sk-proj-abc123').id, 'openai')
  // sk- 开头的普通密钥多家长得一样，必须交给用户选。
  assert.equal(detectProvider('sk-abcdef123456'), null)
  assert.equal(detectProvider(''), null)
})

test('Saved addresses map back to a provider even with a path suffix', async () => {
  const { providerByBaseUrl, selectionForConfig } = await load()
  assert.equal(providerByBaseUrl('https://open.bigmodel.cn/api/paas/v4/chat/completions').id, 'zhipu')
  assert.equal(providerByBaseUrl('https://api.deepseek.com/v1').id, 'deepseek')
  assert.equal(providerByBaseUrl('https://api.moonshot.cn/v1/').id, 'kimi')
  assert.equal(providerByBaseUrl('https://ark.cn-beijing.volces.com/api/v3/chat/completions').id, 'doubao', '方舟地址带路径后缀也要能认回')
  assert.equal(selectionForConfig({ baseUrl: 'https://ark.cn-beijing.volces.com/api/v3', model: 'ep-2025xxxx' }), 'doubao')
  assert.equal(providerByBaseUrl('https://example.test/v1'), null)
  assert.equal(selectionForConfig({ baseUrl: 'https://open.bigmodel.cn/api/paas/v4/chat/completions', model: 'glm-5.2' }), 'zhipu')
  assert.equal(selectionForConfig({ provider: 'qwen', baseUrl: 'https://dashscope.aliyuncs.com/api/v1' }), 'dashscope')
  assert.equal(selectionForConfig({ baseUrl: 'https://example.test/v1' }), 'custom')
  assert.equal(selectionForConfig({}), 'auto')
})
