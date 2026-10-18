const { app, safeStorage } = require('electron')
const fs = require('node:fs/promises')
const path = require('node:path')
const assert = require('node:assert/strict')
const { createHash } = require('node:crypto')
const { createAiService, requestJson } = require('../../electron/ai-explainer')
const { searchWeb } = require('../../electron/web-search')

const root = process.env.TV_PUBLIC_AI_TEST_ROOT
const configFile = process.env.TV_PUBLIC_AI_CONFIG
if (!path.isAbsolute(root || '') || !path.basename(root).startsWith('tv-live-ai-public-') || !path.isAbsolute(configFile || '')) {
  throw Error('Explicit public-only live test configuration required')
}
app.setPath('userData', path.join(root, 'electron-user-data'))
app.disableHardwareAcceleration()
const marker = 'TV_PUBLIC_FIXTURE_BODY_MUST_NOT_LEAVE_THIS_MACHINE'
const digest = data => createHash('sha256').update(data).digest('hex')
let modelCalls = 0, searchCalls = 0
const publicSearchResults = []
function checkPublicPayload(value) {
  const strings = data => {
    if (Array.isArray(data)) return data.flatMap(strings)
    if (data && typeof data === 'object') return Object.values(data).flatMap(strings)
    if (typeof data !== 'string') return []
    try { const parsed = JSON.parse(data); if (parsed && typeof parsed === 'object') return strings(parsed) } catch {}
    return [data]
  }
  for (const text of strings(value)) {
    assert.ok(!text.includes(marker), 'Fixture body leaked into public request')
    assert.ok(!text.includes(app.getPath('home')) && !text.includes(root), 'Private user directory leaked into public request')
  }
  const features = value?.messages ? value.messages.flatMap(message => {
    try { const parsed = JSON.parse(message.content); return parsed.features ? [parsed.features] : [] } catch { return [] }
  }) : value
  for (const text of strings(features)) {
    assert.ok(!/\b[a-z]:[\\/]|\\\\|file:\/\//i.test(text), 'Local path leaked into public features')
  }
}

global.publicLiveAiRun = app.whenReady().then(async () => {
  const original = await fs.readFile(configFile)
  const config = JSON.parse(original.toString('utf8'))
  const priorFile = process.env.TV_PUBLIC_AI_REPLAY_REPORT
  let prior, cachedSearches = []
  if (priorFile) {
    assert.ok(path.isAbsolute(priorFile) && path.basename(priorFile) === 'report.json' && path.basename(path.dirname(priorFile)).startsWith('tv-live-ai-public-'))
    prior = JSON.parse(await fs.readFile(priorFile, 'utf8'))
    assert.equal(prior.publicFixtureOnly, true); assert.equal(prior.maximumSamples, 3)
    assert.ok(Number.isInteger(prior.modelCalls) && prior.modelCalls >= 0 && prior.modelCalls < 3)
    assert.equal(prior.model, config.model); assert.equal(prior.searchProvider, config.searchProvider)
    cachedSearches = JSON.parse(await fs.readFile(path.join(path.dirname(priorFile), 'public-search-results.json'), 'utf8'))
  }
  const directory = path.join(root, 'isolated-settings')
  const copiedConfig = path.join(directory, 'ai-settings.json')
  await fs.mkdir(directory, { recursive: true })
  await fs.writeFile(copiedConfig, JSON.stringify({ ...config, enabled: true, autoExplain: false }), { flag: 'wx', mode: 0o600 })
  const checkpoints = path.join(root, '.ipynb_checkpoints')
  await fs.mkdir(checkpoints)
  await fs.writeFile(path.join(checkpoints, 'public-example-checkpoint.ipynb'), JSON.stringify({ cells: [], metadata: { fixture: marker }, nbformat: 4, nbformat_minor: 5 }))
  const service = createAiService({ directory, encryption: safeStorage,
    request: async (...args) => {
      if (modelCalls + (prior?.modelCalls || 0) >= 3) throw Error('Three-sample live model budget exhausted')
      checkPublicPayload(args[2]); modelCalls++
      return requestJson(...args)
    },
    search: async (...args) => {
      if (prior) {
        const cached = cachedSearches.find(item => item.query === args[2])
        if (!cached) throw Error('No cached public search; no further paid query permitted')
        return cached.results
      }
      if (searchCalls >= 3) throw Error('Three-sample live search budget exhausted')
      checkPublicPayload(args[2]); searchCalls++
      const results = await searchWeb(...args)
      publicSearchResults.push({ query: args[2], results })
      await fs.writeFile(path.join(root, 'public-search-results.json'), JSON.stringify(publicSearchResults, null, 2))
      return results
    }
  })
  const settings = await service.settings()
  const samples = [
    { name: 'Blender', publisher: 'Blender Foundation', expected: /3D|三维|建模|动画/u },
    { name: 'FlashCenter', publisher: '重庆重橙网络科技有限公司', expected: /Flash|播放器|浏览器|插件/u },
    { name: '.ipynb_checkpoints', folder: checkpoints, expected: /Jupyter|笔记本/u, forbidden: /模型训练|Palantir|任务进度/u }
  ].filter(sample => !prior?.samples.some(previous => previous.name === sample.name && previous.passed))
  const report = { publicFixtureOnly: true, maximumSamples: 3, automaticRetries: 0,
    provider: settings.provider, model: settings.model, searchProvider: settings.searchProvider,
    samples: prior?.samples.filter(sample => sample.passed) || [], reusedSearchResults: !!prior, passed: false }
  try {
    for (const sample of samples) {
      const started = Date.now(), priorModelCalls = modelCalls, priorSearchCalls = searchCalls
      try {
        const result = sample.folder ? await service.analyze(sample.folder) : await service.analyzeApplication({
          name: sample.name, publisher: sample.publisher, version: '', source: 'installed-registry', identityVerified: true
        })
        const relevantExplanation = sample.expected.test(result.text) && !sample.forbidden?.test(result.text)
        const grounded = result.grounded === true && result.sources.some(source => source.relevant === true)
        report.samples.push({ name: sample.name, syntheticIdentityInput: !sample.folder,
          passed: relevantExplanation && grounded, relevantExplanation, grounded, text: result.text,
          search: result.search, sources: result.sources.map(({ title, url, domain, relevance, officialSource }) => ({ title, url, domain, relevance, officialSource })),
          elapsedMs: Date.now() - started, modelCalls: modelCalls - priorModelCalls, searchCalls: searchCalls - priorSearchCalls })
      } catch (error) {
        report.samples.push({ name: sample.name, passed: false, error: error.message,
          elapsedMs: Date.now() - started, modelCalls: modelCalls - priorModelCalls, searchCalls: searchCalls - priorSearchCalls })
      }
    }
    report.passed = report.samples.every(sample => sample.passed)
    return report
  } finally {
    await fs.unlink(copiedConfig)
    report.modelCalls = modelCalls; report.searchCalls = searchCalls
    report.batchModelCalls = modelCalls + (prior?.modelCalls || 0)
    report.batchSearchCalls = searchCalls + (prior?.searchCalls || 0)
    report.liveSettingsUnchanged = digest(await fs.readFile(configFile)) === digest(original)
    assert.equal(report.liveSettingsUnchanged, true, 'Live AI settings must not change')
  }
})
