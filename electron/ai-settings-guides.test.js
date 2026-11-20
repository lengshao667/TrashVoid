const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const path = require('node:path')

test('AI and search guides link to their own official providers and disclose separate search costs', async () => {
  const { GLM_RECOMMENDATION, QWEN_GUIDE, SEARCH_GUIDES } = await import('../src/data/ai-services.mjs')
  for (const [guide, domains] of [[GLM_RECOMMENDATION, ['bigmodel.cn']], [QWEN_GUIDE, ['aliyun.com']],
    [SEARCH_GUIDES.tavily, ['tavily.com']], [SEARCH_GUIDES.bocha, ['bochaai.com']]]) {
    assert.equal(guide.steps.length, 3)
    for (const link of guide.links) {
      const url = new URL(link.url)
      assert.equal(url.protocol, 'https:')
      assert.ok(domains.some(domain => url.hostname === domain || url.hostname.endsWith(`.${domain}`)))
    }
  }
  assert.match(GLM_RECOMMENDATION.note, /联网搜索另算/)
  assert.match(GLM_RECOMMENDATION.note, /以官方为准/)
  const settings = await fs.readFile(path.join(__dirname, '../src/components/AiSettings.vue'), 'utf8')
  assert.match(settings, /label="模型"/)
  // 服务商下拉加“导入并保存”：能认出的密钥自动补齐地址与模型，认不出就要求先选服务商。
  assert.match(settings, /服务商/)
  assert.match(settings, /导入并保存/)
  assert.match(settings, /detectProvider/)
  assert.match(settings, /可以去智谱免费申请/)
  assert.doesNotMatch(settings, /glm-5\.2|provider: 'qwen', baseUrl: 'https:\/\/api\.deepseek/)
})
