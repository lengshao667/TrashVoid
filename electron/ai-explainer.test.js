const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { createAiService, endpoint } = require('./ai-explainer')
const { publicFeatures } = require('./file-context')
const { explainFile, buildPlainSummary } = require('./file-explainer')
test('Compatible endpoints and requests work without sending vendor search parameters', async t => {
  assert.equal(endpoint({ provider: 'compatible', baseUrl: 'https://api.deepseek.com' }).href, 'https://api.deepseek.com/chat/completions')
  assert.equal(endpoint({ provider: 'compatible', baseUrl: 'https://example.com/v1/chat/completions' }).pathname, '/v1/chat/completions')
  assert.throws(() => endpoint({ provider: 'compatible', baseUrl: 'http://example.com/v1' }))
  assert.equal(endpoint({ provider: 'compatible', baseUrl: 'http://127.0.0.1:11434/v1' }).protocol, 'http:')
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'trashvoid-compatible-'))
  t.after(() => fs.rm(directory, { recursive: true, force: true }))
  const service = createAiService({ directory, encryption: { isEncryptionAvailable: () => true, encryptString: s => Buffer.from(s), decryptString: b => b.toString() }, request: async (_config, key, body) => {
    assert.equal(key, 'secret')
    assert.ok(Array.isArray(body.messages))
    assert.equal(body.parameters, undefined)
    assert.equal(body.model, 'vendor/model:latest')
    return { choices: [{ message: { content: '文件用途解释' } }] }
  } })
  const config = { enabled: true, provider: 'compatible', baseUrl: 'https://example.com/v1', model: 'vendor/model:latest', key: 'secret' }
  await service.save(config)
  assert.equal((await service.analyze('C:\\file.db')).grounded, false)
  await assert.rejects(service.save({ ...config, baseUrl: 'https://another.example/v1', key: '' }))
  assert.equal((await service.settings()).baseUrl, 'https://example.com/v1/chat/completions')
})
test('Context distinguishes protected data from misleading cache names', () => {
  for (const [target, kind] of [
    ['C:\\Games\\Hogwarts Legacy\\SaveGames\\shadercache.sav', 'game-save'],
    ['C:\\Apps\\Discord\\settings\\cache.ini', 'software-config'],
    ['C:\\Apps\\Tool\\plugins\\cache.bin', 'software-plugin'],
    ['C:\\Data\\messages.sqlite', 'database'],
    ['C:\\Games\\data.pak', 'program-resource']
  ]) {
    const explanation = explainFile({ path: target })
    assert.equal(explanation.kind, kind)
    assert.ok(!buildPlainSummary(explanation, 'safe').includes('建议删除'))
  }
  assert.match(explainFile({ path: 'C:\\ProgramData\\Hogwarts Legacy\\D3DGraphics\\test.ushaderprecache' }).what, /霍格沃茨/)
  assert.equal(explainFile({ path: 'C:\\My Unknown App\\abc.dat' }).kind, 'unknown')
})
test('AI keeps keys private, sends only public features, and reuses results', async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'trashvoid-ai-'))
  t.after(() => fs.rm(directory, { recursive: true, force: true }))
  let calls = 0
  const encryption = { isEncryptionAvailable: () => true, encryptString: s => Buffer.from(s), decryptString: b => b.toString() }
  const service = createAiService({ directory, encryption, request: async (_config, key, body) => {
    calls++
    assert.equal(key, 'test-secret')
    assert.ok(!JSON.stringify(body).includes('private-user'))
    assert.equal(body.parameters.search_options.forced_search, true)
    return { output: { choices: [{ message: { content: '这是缓存。' } }], search_info: { search_results: [{ title: '参考', url: 'https://example.com/docs' }, { url: 'javascript:alert(1)' }] } } }
  } })
  await assert.rejects(service.analyze('C:\\test.dat'))
  const settings = await service.save({ enabled: true, model: 'qwen-plus', key: 'test-secret' })
  assert.equal(settings.hasKey, true)
  assert.ok(!JSON.stringify(settings).includes('test-secret'))
  const target = 'C:\\Users\\private-user\\Hogwarts Legacy\\secret.ushaderprecache'
  assert.ok(!JSON.stringify(publicFeatures(target)).includes('secret'))
  const result = await service.analyze(target)
  assert.equal(result.grounded, true)
  assert.equal(result.sources.length, 1)
  assert.equal((await service.analyze(target)).cached, true)
  assert.equal(calls, 1)
  await service.save({ enabled: false, model: 'qwen-plus', clearKey: true })
  assert.equal((await service.settings()).hasKey, false)
  await assert.rejects(service.analyze(target))
})
