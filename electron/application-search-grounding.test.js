const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { createAiService } = require('../scripts/fixtures/legacy-ai-service.cjs')
const { publicApplicationFeatures } = require('./ai-features')
const { normalizeResults, rankSearchResults, searchQuery } = require('./web-search')

const flash = { name: 'FlashCenter', publisher: '重庆重橙网络科技有限公司', identityVerified: true, source: 'installed-registry' }
const rows = values => normalizeResults('tavily', { results: values })
async function fixture(t, results, request) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'tv-application-search-'))
  t.after(() => fs.rm(directory, { recursive: true, force: true }))
  const service = createAiService({ directory,
    encryption: { isEncryptionAvailable: () => true, encryptString: value => Buffer.from(value), decryptString: value => value.toString() },
    search: async () => results, request })
  await service.save({ enabled: true, provider: 'compatible', baseUrl: 'https://example.com/v1', model: 'fixture', key: 'fake-model-key', searchProvider: 'tavily', searchKey: 'fake-search-key' })
  return service
}

test('A known product alias can match the Chinese official page without reclassifying generic Flash content', async t => {
  const results = rows([{ title: 'Flash中心功能介绍', url: 'https://www.flash.cn/product', content: 'Flash中心提供 Flash Player 安装、修复和 Flash 内容播放。' }])
  const features = publicApplicationFeatures(flash), ranked = rankSearchResults(results, features)
  assert.match(searchQuery(features), /Flash Center.*Flash中心/)
  assert.equal(ranked[0].relevance, 'identity-match'); assert.equal(ranked[0].officialSource, true)
  assert.equal(rankSearchResults(rows([{ title: 'Flash tutorial', url: 'https://example.com/flash', content: 'Learn flash photography.' }]), features)[0].relevance, 'unverified')
  const service = await fixture(t, results, async (_config, _key, body) => {
    assert.match(JSON.stringify(body), /Flash中心功能介绍/)
    return { choices: [{ message: { content: 'FlashCenter 是用来安装、修复 Flash 和播放 Flash 内容的软件。\n\n建议：不用时通过应用卸载，别直接删安装文件夹。' } }] }
  })
  const result = await service.analyzeApplication(flash)
  assert.equal(result.grounded, true); assert.equal(result.sources.length, 1)
  assert.match(result.text, /安装、修复 Flash/)
})

test('Similar product names without the target publisher cannot confirm one application', async t => {
  const service = await fixture(t, rows([
    { title: 'Blender', url: 'https://unrelated.example.com/product', content: 'Blender is a product with an unverified publisher.' },
    { title: 'Blender Foundation', url: 'https://publisher.example.com/company', content: 'Blender Foundation company details, not the target product.' }
  ]), async () => ({ choices: [{ message: { content: 'Unsupported externally verified claim.' } }] }))
  const result = await service.analyzeApplication({ name: 'Blender', publisher: 'Different Publisher Ltd', identityVerified: true, source: 'installed-registry' })
  assert.equal(result.grounded, false); assert.doesNotMatch(result.text, /Unsupported/)
})

test('No relevant sources means no model charge and a clearly unverified local answer', async t => {
  let requests = 0
  const service = await fixture(t, rows([{ title: 'Gardening tips', url: 'https://example.com/garden', content: 'A guide to planting flowers.' }]), async () => { requests++; throw Error('Must not call model') })
  const result = await service.analyzeApplication(flash)
  assert.equal(requests, 0); assert.equal(result.search.status, 'no-results'); assert.equal(result.grounded, false)
  assert.deepEqual(result.sources, []); assert.match(result.text, /尚未找到足够/)
})
