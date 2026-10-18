const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const path = require('node:path')
const os = require('node:os')
const { inspectRecognition, enrichRecognitionRows } = require('./recognition-engine')
const { createFileInspector } = require('./file-inspector')
const { createAiService } = require('./ai-explainer')
const { collectRecognitionEvidence } = require('./recognition-evidence')
const { createRecognitionTrace } = require('./recognition-trace')
const { publicFeatures } = require('./ai-features')
const { zip, pe } = require('../scripts/fixtures/signatures.cjs')
const { versionPe } = require('../scripts/fixtures/program-version.cjs')
const step = (trace, rule) => trace.checks.find(item => item.rule === rule)
const encryption = { isEncryptionAvailable: () => true, encryptString: value => Buffer.from(value), decryptString: value => value.toString() }
async function fixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'tv-rule-trace-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  return { root, write: async (name, content) => {
    const target = path.join(root, name); await fs.mkdir(path.dirname(target), { recursive: true }); await fs.writeFile(target, content); return target
  } }
}
async function catalog(f, content) {
  await f.write('catalog/license.md', 'PRIVATE-CONTENT-SECRET')
  await fs.mkdir(path.join(f.root, 'catalog/spdx')); await fs.mkdir(path.join(f.root, 'catalog/others'))
  return f.write('catalog/licenses.json', content)
}

test('Real rule hits, selected roles and format conflicts are traceable without granting file permission', async t => {
  const f = await fixture(t), target = await catalog(f, zip('PRIVATE-PAYLOAD-SECRET'))
  const result = await inspectRecognition(target), trace = result.recognitionTrace
  assert.equal(trace.status, 'completed')
  assert.equal(step(trace, 'context-license').status, 'matched')
  assert.equal(step(trace, 'context-generic-resource').reason, 'higher-priority-match')
  assert.equal(step(trace, 'context-resolution').status, 'conflict')
  assert.equal(step(trace, 'context-resolution').adopted, true)
  assert.equal(step(trace, 'file-signature').format, 'archive')
  assert.equal(step(trace, 'product-identity').reason, 'verified-context-priority')
  assert.deepEqual(trace.conclusion.conflicts, ['format'])
  assert.equal(trace.conclusion.tier, 'conflicting-evidence'); assert.ok(trace.conclusion.confidence <= .49)
  const item = await createFileInspector().inspect(target, 1)
  assert.equal(item.canDelete, false); assert.equal(item.recognitionTrace.action.canDelete, false)
  assert.equal(item.recognitionTrace.action.validationStatus, 'blocked-by-policy')
  assert.doesNotMatch(JSON.stringify(trace), /PRIVATE|SECRET|catalog|licenses\.json|[A-Z]:\\/)
  assert.ok(trace.checks.length < 30)
  const features = publicFeatures(target, { ...result, resolvedExplanation: result.explanation })
  assert.ok(!Object.hasOwn(features, 'recognitionTrace'))
})

test('Private roles and blocked storage distinguish intentional no-read from missing evidence', async t => {
  const f = await fixture(t), target = await f.write('.ssh/PRIVATE-KEY-SECRET', pe())
  const result = await inspectRecognition(target), trace = result.recognitionTrace
  assert.equal(result.signature.readBytes, 0)
  assert.equal(step(trace, 'file-signature').status, 'skipped')
  assert.equal(step(trace, 'context-license').reason, 'protected-role')
  assert.equal(step(trace, 'product-context').reason, 'protected-role')
  assert.doesNotMatch(JSON.stringify(trace), /PRIVATE|SECRET|\.ssh|[A-Z]:\\/)
  const link = path.join(f.root, 'linked'); await fs.symlink(path.dirname(target), link, 'junction')
  const blocked = await inspectRecognition(path.join(link, path.basename(target)))
  assert.equal(blocked.recognitionTrace.status, 'blocked')
  assert.equal(step(blocked.recognitionTrace, 'storage-boundary').reason, 'storage-restricted')
  assert.equal(step(blocked.recognitionTrace, 'file-signature').status, 'skipped')
  assert.equal(blocked.signature.readBytes, 0)
})

test('Directory limits and probe failures are not reported as successful full analysis', async t => {
  const f = await fixture(t), target = await f.write('pkg_assets/core_res.pkg', 'fixture')
  await Promise.all(Array.from({ length: 270 }, (_, index) => f.write('pkg_assets/entry-' + index + '.tmp', 'fixture')))
  const result = await inspectRecognition(target)
  const siblings = step(result.recognitionTrace, 'context-siblings')
  assert.equal(siblings.status, 'limited'); assert.equal(siblings.count, 256)
  assert.equal(step(result.recognitionTrace, 'context-generic-resource').reason, 'directory-entry-limit')
  const diagnostic = createRecognitionTrace()
  assert.equal(await collectRecognitionEvidence(path.join(f.root, 'missing/file.pkg'), { kind: 'unknown' }, 'file', diagnostic), null)
  assert.equal(step(diagnostic.finish(), 'context-parent-safety').status, 'failed')
  assert.equal(step(diagnostic.finish(), 'context-license').reason, 'unsafe-parent')
  const originalOpen = fs.opendir
  t.mock.method(fs, 'opendir', async (...args) => {
    if (args[0] === path.dirname(target)) throw Error('PRIVATE-ERROR-SECRET')
    return originalOpen(...args)
  })
  const failed = createRecognitionTrace()
  assert.equal(await collectRecognitionEvidence(target, { kind: 'unknown' }, 'file', failed), null)
  assert.equal(step(failed.finish(), 'context-siblings').status, 'failed')
  assert.equal(step(failed.finish(), 'context-known-product').reason, 'earlier-probe-failed')
  assert.doesNotMatch(JSON.stringify(failed.finish()), /PRIVATE|SECRET/)
})

test('Metadata changes fail with a non-authoritative trace and batches retain original skipped rows', async t => {
  const f = await fixture(t), target = await f.write('sample.exe', pe()), original = await fs.lstat(target)
  await fs.appendFile(target, 'changed')
  await assert.rejects(inspectRecognition(target, { expectedStat: original }), error => {
    assert.equal(error.recognitionTrace.status, 'failed'); assert.equal(error.recognitionTrace.conclusion, null)
    assert.equal(step(error.recognitionTrace, 'path-normalization').reason, 'file-changed')
    assert.equal(step(error.recognitionTrace, 'file-signature').status, 'skipped'); return true
  })
  const row = { path: target, bytes: original.size, mtimeMs: original.mtimeMs }
  for (const [options, reason] of [[{}, 'stale-row'], [{ maxItems: 0 }, 'item-limit'], [{ signal: AbortSignal.abort() }, 'cancelled'], [{ maxDurationMs: -1 }, 'time-limit']]) {
    const records = []
    const result = await enrichRecognitionRows([row], { ...options, onTrace: (index, trace) => records.push({ index, trace }) })
    assert.equal(result[0], row); assert.equal(records[0].index, 0)
    assert.equal(records[0].trace.status, 'not-inspected'); assert.equal(records[0].trace.conclusion, null)
    assert.equal(step(records[0].trace, 'row-inspection').reason, reason)
  }
  assert.equal((await enrichRecognitionRows([row], { onTrace: () => { throw Error('diagnostic consumer failed') } }))[0], row)
})

test('Local shortcut and answer-cache diagnostics describe the current request, not a cached old trace', async t => {
  const f = await fixture(t), target = await catalog(f, '{}')
  const service = createAiService({ directory: path.join(f.root, 'profile'), encryption,
    request: () => assert.fail('No model needed'), search: () => assert.fail('No search needed') })
  await service.save({ enabled: true, provider: 'compatible', baseUrl: 'https://example.invalid/v1', model: 'fixture', key: 'FAKE', searchProvider: 'none' })
  const first = await service.analyze(target), second = await service.analyze(target)
  assert.equal(step(first.recognitionTrace, 'local-shortcut').status, 'matched')
  assert.equal(step(first.recognitionTrace, 'model-request').reason, 'authoritative-local-purpose')
  assert.equal(step(second.recognitionTrace, 'answer-cache').status, 'matched')
  assert.equal(step(second.recognitionTrace, 'local-shortcut').reason, 'cached-answer')
  assert.notDeepEqual(first.recognitionTrace, second.recognitionTrace)
  assert.equal(second.recognitionTrace.local.status, 'completed')
  assert.ok(!Object.hasOwn(second.features, 'recognitionTrace'))
})

test('All AI request modes retain local diagnostics but never send them, private names or raw content', async t => {
  const f = await fixture(t), target = await f.write('Hogwarts Legacy/D3DGraphics/PRIVATE-FILE-SECRET.ushaderprecache', 'PRIVATE-CONTENT-SECRET')
  const sources = [{ title: 'Hogwarts Legacy .ushaderprecache shader cache', url: 'https://example.com/fixture', snippet: 'Hogwarts Legacy .ushaderprecache shader cache.' }]
  for (const mode of ['offline', 'external-search', 'native-search']) {
    let calls = 0
    const service = createAiService({ directory: path.join(f.root, mode), encryption,
      request: async (_config, _key, body) => {
        calls++; assert.doesNotMatch(JSON.stringify(body), /recognitionTrace|PRIVATE|SECRET|tv-rule-trace-/)
        const choices = [{ message: { content: '这是游戏缓存。清理结论：不再需要时可以清理。' } }]
        return mode === 'native-search' ? { output: { choices, search_info: { search_results: sources } } } : { choices }
      }, search: async () => { assert.equal(mode, 'external-search'); return sources } })
    await service.save({ enabled: true, provider: mode === 'native-search' ? 'qwen' : 'compatible', baseUrl: 'https://example.invalid/v1', model: 'fixture', key: 'FAKE', searchProvider: mode === 'external-search' ? 'tavily' : 'none', searchKey: mode === 'external-search' ? 'FAKE' : '' })
    const result = await service.analyze(target), trace = result.recognitionTrace
    assert.equal(calls, 1); assert.equal(trace.status, 'completed')
    assert.equal(step(trace, 'search-mode').mode, mode)
    assert.equal(step(trace, 'model-request').status, 'passed')
    assert.equal(step(trace, 'target-recheck').status, 'passed')
    assert.equal(trace.local.status, 'completed')
    assert.doesNotMatch(JSON.stringify(trace), /PRIVATE|SECRET|https:|tv-rule-trace-/)
  }
})

test('Empty search and a changed target record why no model answer was adopted', async t => {
  const f = await fixture(t), target = await f.write('PRIVATE-PROGRAM-SECRET.exe', versionPe({ ProductName: 'Steam' }))
  const service = createAiService({ directory: path.join(f.root, 'empty'), encryption,
    search: async () => [], request: () => assert.fail('An empty search must not call the model') })
  await service.save({ enabled: true, provider: 'compatible', baseUrl: 'https://example.invalid/v1', model: 'fixture', key: 'FAKE', searchProvider: 'tavily', searchKey: 'FAKE' })
  const limited = await service.analyze(target)
  assert.equal(limited.search.status, 'no-results')
  assert.equal(step(limited.recognitionTrace, 'model-request').reason, 'no-relevant-web-results')
  assert.equal(step(limited.recognitionTrace, 'answer-selection').mode, 'evidence-limited-answer')
  const changing = createAiService({ directory: path.join(f.root, 'changing'), encryption,
    request: async () => { await fs.appendFile(target, 'changed'); return { choices: [{ message: { content: '这是程序。' } }] } } })
  await changing.save({ enabled: true, provider: 'compatible', baseUrl: 'https://example.invalid/v1', model: 'fixture', key: 'FAKE', searchProvider: 'none' })
  await assert.rejects(changing.analyze(target), error => {
    assert.match(error.message, /发生变化/); assert.equal(error.recognitionTrace.status, 'failed')
    assert.equal(step(error.recognitionTrace, 'target-recheck').status, 'failed')
    assert.equal(error.recognitionTrace.conclusion, null); return true
  })
  await changing.setEnabled(false)
  await assert.rejects(changing.analyze(target), error => {
    assert.equal(step(error.recognitionTrace, 'settings-consent').status, 'failed')
    assert.equal(step(error.recognitionTrace, 'model-request').status, 'skipped'); return true
  })
})
