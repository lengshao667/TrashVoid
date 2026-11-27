const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const path = require('node:path')
const os = require('node:os')
const { inspectRecognition, enrichRecognitionRows } = require('./recognition-engine')
const { createFileInspector } = require('./file-inspector')
const { createAiService } = require('../scripts/fixtures/legacy-ai-service.cjs')
const { collectRecognitionEvidence } = require('./recognition-evidence')
const { createRecognitionTrace } = require('./recognition-trace')
const { publicFeatures } = require('./ai-features')
const { zip, pe } = require('../scripts/fixtures/signatures.cjs')
const { versionPe } = require('../scripts/fixtures/program-version.cjs')
const step = (trace, rule) => trace.checks.find(item => item.rule === rule)
const encryption = { isEncryptionAvailable: () => true, encryptString: value => Buffer.from(value), decryptString: value => value.toString() }
test('MSI attribution requires verified format and a matching signer or established publisher pair', async () => {
  const { installerEvidence } = require('./deep-installer-evidence')
  const { investigateFile } = require('./deep-recognition')
  const target = 'C:\\Fixture\\setup.msi'
  const features = { verifiedFormat: 'Windows Installer 安装包（MSI）', formatKind: 'installer' }
  const signatureOf = async () => ({ formatKind: 'installer', formatLabel: features.verifiedFormat })
  const nodeRelease = { signer: 'OpenJS Foundation', publisher: 'Node.js Foundation', productName: 'Node.js', version: '22.14.0' }
  const probe = signed => installerEvidence(target, features, { signatureOf, readSigner: async (_target, _signal, msi) => {
    assert.equal(msi, true)
    return signed
  } })
  for (const negative of [null, { ...nodeRelease, signer: 'Other publisher' },
    { ...nodeRelease, productName: 'Other product' }, { ...nodeRelease, version: 'unknown' }]) {
    assert.equal(await probe(negative), null)
  }
  assert.equal(await installerEvidence(target, features, {
    signatureOf: async () => ({ formatKind: 'archive' }), readSigner: () => assert.fail('wrong format must not read MSI')
  }), null)
  const deep = await investigateFile({ features, term: '', packageInfo: await probe(nodeRelease) })
  assert.match(deep.owner, /OpenJS Foundation.*Node\.js 22\.14\.0.*Node\.js Foundation/)
  assert.match(deep.purpose, /安装 Node\.js/)
  assert.equal(deep.sources[0].domain, 'nodejs.org')
  const unlisted = await probe({ signer: 'Example Ltd', publisher: 'Example Ltd', productName: 'Private Tool', version: '1.0.0' })
  const localOnly = await investigateFile({ features, term: '', packageInfo: unlisted,
    lookup: () => assert.fail('unlisted product must not be searched automatically') })
  assert.match(localOnly.owner, /MSI 产品清单声明为 Private Tool/)
  assert.equal(localOnly.purpose, '未确认')
  assert.deepEqual(localOnly.sources, [])
})
test('Installer identity requires a valid signer and product-specific evidence, not a setup filename', async () => {
  const { installerEvidence } = require('./deep-installer-evidence')
  const { investigateFile } = require('./deep-recognition')
  const publisher = 'Python Software Foundation'
  const version = { productName: 'Python 3.13.5 (64-bit)', fileDescription: 'Python 3.13.5 (64-bit)',
    originalFilename: 'python-3.13.5-amd64.exe', publisher }
  const target = 'C:\\Fixture\\setup.exe', features = { kind: 'installer', formatKind: 'executable', verifiedFormat: 'Windows 可执行程序（PE）' }
  const signatureOf = async () => ({ formatKind: 'executable', formatLabel: features.verifiedFormat })
  assert.equal(await installerEvidence(target, features, { signatureOf, readSigner: async () => null }), null)
  assert.equal(await installerEvidence(target, features, { signatureOf, readSigner: async () => ({ ...version, signer: 'Other publisher' }) }), null)
  assert.equal(await installerEvidence(target, features, { signatureOf, readSigner: async () => ({ ...version, signer: publisher, originalFilename: 'python.exe' }) }), null)
  const packageInfo = await installerEvidence(target, features, { signatureOf, readSigner: async () => ({ ...version, signer: publisher }) })
  const deep = await investigateFile({ features, term: '', packageInfo })
  assert.match(deep.owner, /Python 3\.13\.5/)
  assert.match(deep.purpose, /安装 Python/)
  assert.equal(deep.sources[0].domain, 'www.python.org')
})
test('Public format documentation answers format purpose without claiming individual file ownership or use', async () => {
  const { investigateFile } = require('./deep-recognition')
  const url = 'https://www.sqlite.org/fileformat.html'
  const result = await investigateFile({
    features: { objectType: '文件', verifiedFormat: 'SQLite 数据库', formatKind: 'database', extension: '.dat' },
    term: '', assertCurrent() {},
    lookup: async query => {
      assert.match(query, /SQLite.*site:www.sqlite.org/)
      assert.doesNotMatch(query, /\.dat/)
      return [{ url, title: 'SQLite Database File Format', snippet: 'This document describes the SQLite database file format.' }]
    },
    decide: async ({ searches }) => searches.length ? JSON.stringify({ source: url, excerpt: 0 }) : '{"search":0}'
  })
  assert.match(result.formatPurpose, /SQLite 数据库/)
  assert.equal(result.owner, '未确认')
  assert.equal(result.purpose, '未确认')
  assert.equal(result.sources[0].url, url)
})

test('A suffix by itself cannot establish a public format or its purpose', async () => {
  const { investigateFile } = require('./deep-recognition')
  const options = { term: '', assertCurrent() {} }
  for (const [extension, label, kind] of [
    ['.webp', 'WebP 图片', 'media-file'], ['.gz', 'GZIP 压缩包', 'archive'],
    ['.mkv', 'Matroska 媒体容器', 'media-file'], ['.woff', 'Web 字体（WOFF）', 'font-file']
  ]) {
    const features = { objectType: '文件', extension, verifiedFormat: label }
    const unknown = await investigateFile({ ...options, features })
    assert.equal(unknown.format, '未核实')
    assert.equal(unknown.formatPurpose, undefined)
    const known = await investigateFile({ ...options, features: { ...features, formatKind: kind } })
    assert.equal(known.format, label)
    assert.ok(known.formatPurpose)
    assert.equal(known.owner, '未确认')
    assert.equal(known.purpose, '未确认')
    assert.equal(known.sources.length, 1)
  }
})
test('Execution aliases require both the expected reparse identity and a registered package', async () => {
  const { windowsAppAlias } = require('./windows-app-alias')
  const family = 'Microsoft.WindowsNotepad_8wekyb3d8bbwe'
  const header = Buffer.alloc(4)
  header.writeUInt32LE(3)
  const payload = Buffer.concat([header, Buffer.from(family + '\0' + family + '!App\0', 'utf16le')])
  const dump = 'Reparse Tag Value : 0x8000001b\n' + payload.toString('hex').match(/.{1,32}/g)
    .map((line, index) => index.toString(16).padStart(3, '0') + ': ' + line.match(/../g).join(' ') + '  ').join('\n')
  const base = { localAppData: 'C:\\Fixture', windowsRoot: 'C:\\Windows' }
  const target = base.localAppData + '\\Microsoft\\WindowsApps\\notepad.exe'
  for (const registered of [true, false]) {
    const result = await windowsAppAlias(target, { ...base, execute: async (_exe, args) => ({
      stdout: args[0] === 'reparsepoint' ? dump : registered ? family : 'OtherFamily'
    }) })
    assert.equal(result?.name, registered ? '记事本' : undefined)
  }
  assert.equal(await windowsAppAlias('C:\\Downloads\\notepad.exe', { ...base, execute: () => assert.fail('unexpected probe') }), null)
})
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

test('Windows built-in executables require matching local PE identity before citing official usage', async t => {
  const f = await fixture(t)
  const { platformEvidence } = require('./deep-platform-evidence')
  const { investigateFile } = require('./deep-recognition')
  const root = path.join(f.root, 'Windows')
  const peFields = { CompanyName: 'Microsoft Corporation', OriginalFilename: 'ScreenMagnifier.exe' }
  const target = await f.write('Windows/System32/Magnify.exe', versionPe(peFields))
  const copy = await f.write('Downloads/Magnify.exe', versionPe(peFields))
  assert.equal(await platformEvidence(copy, root), null)
  const packageInfo = await platformEvidence(target, root)
  const deep = await investigateFile({ features: { formatKind: 'executable' }, term: '', packageInfo,
    lookup: () => assert.fail('known usage is backed by a fixed official reference') })
  assert.match(deep.owner, /放大镜/)
  assert.match(deep.purpose, /放大屏幕/)
  assert.equal(deep.sources[0].domain, 'support.microsoft.com')
  await fs.writeFile(target, versionPe({ ...peFields, OriginalFilename: 'other.exe' }))
  assert.equal(await platformEvidence(target, root), null)
})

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

test('An obscure program uses local evidence when search is empty and rejects a changed target', async t => {
  const f = await fixture(t), target = await f.write('PRIVATE-PROGRAM-SECRET.exe', versionPe({ ProductName: 'Veyrith Photo Node 7QX', CompanyName: 'Neruvex Imaging Lab', ProductVersion: '0.0.47' }))
  const queries = []
  const service = createAiService({ directory: path.join(f.root, 'empty'), encryption,
    search: async (_provider, _key, query) => {
      queries.push(query)
      return [{ title: 'Node.js documentation', url: 'https://nodejs.org/', snippet: 'JavaScript runtime' }]
    }, request: async (_config, _key, body) => {
      const payload = JSON.parse(body.messages[1].content)
      assert.deepEqual(payload.webResults, [])
      assert.doesNotMatch(JSON.stringify(body), /PRIVATE|SECRET|recognitionTrace/)
      return { choices: [{ message: { content: JSON.stringify(['format', 'product', 'version', '可以删除']) } }] }
    } })
  await service.save({ enabled: true, provider: 'compatible', baseUrl: 'https://example.invalid/v1', model: 'fixture', key: 'FAKE', searchProvider: 'tavily', searchKey: 'FAKE' })
  const limited = await service.analyze(target)
  assert.equal(limited.search.status, 'no-results')
  assert.equal(step(limited.recognitionTrace, 'model-request').mode, 'local-evidence')
  assert.equal(limited.grounded, false)
  assert.deepEqual(queries, ['"Veyrith Photo Node 7QX" "Neruvex Imaging Lab"', '"Veyrith Photo Node 7QX"'])
  assert.doesNotMatch(limited.text, /JavaScript/)
  assert.match(limited.text, /具体功能还需要结合来源确认/)
  assert.match(limited.text, /本地核实的格式/)
  assert.match(limited.text, /Veyrith Photo Node 7QX/)
  assert.doesNotMatch(limited.text, /可以删除/)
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

test('Deep recognition changes queries and accepts only a returned, literal excerpt tied to the file', async () => {
  const { investigateFile } = require('./deep-recognition')
  const url = 'https://example.com/manual', quote = 'The .qlz9 index stores frame offsets for the viewer.'
  const features = {
    objectType: '文件', software: 'Veyrith', extension: '.qlz9', recognitionTier: 'self-reported-product',
    productIdentity: { name: 'Veyrith', publisher: 'Neruvex', version: '0.0.47' }
  }
  for (const excerpt of [quote, 'The file can safely be deleted.']) {
    const invalid = excerpt !== quote
    let calls = 0
    const queries = []
    const result = await investigateFile({ features, term: '', assertCurrent() {},
      lookup: async query => {
        queries.push(query)
        return queries.length === 1 ? [{ title: 'Unrelated index format', url: 'https://example.com/other', snippet: 'Other software.' }]
          : [{ title: 'Neruvex Veyrith manual', url, snippet: quote }]
      },
      decide: async ({ queries, searches }) => {
        calls++
        if (searches.length < 2) return JSON.stringify({ search: queries[0].id })
        assert.deepEqual(searches.map(item => item.relevant), searches.length === 3 ? [0, 1, 1] : [0, 1])
        return JSON.stringify({ source: url, quote: excerpt })
      }
    })
    assert.deepEqual(queries, ['"Veyrith" "Neruvex"', '"Veyrith"', ...(invalid ? ['"Veyrith" 0.0.47'] : [])])
    assert.equal(calls, invalid ? 4 : 3)
    assert.equal(result.searchCount, invalid ? 3 : 2)
    assert.equal(result.format, '未核实')
    assert.match(result.owner, /实际归属仍需核对/)
    assert.equal(result.purpose, excerpt === quote ? '网页描述与文件线索匹配：' + quote : '未确认')
  }
})

test('An invalid citation triggers another query and accepts a later exact component excerpt', async () => {
  const { investigateFile } = require('./deep-recognition')
  const url = 'https://vite.dev/guide/api-environment-runtimes'
  const quote = 'Vite module-runner loads and evaluates modules in the target runtime.'
  const result = await investigateFile({
    features: { objectType: '文件' }, term: '',
    packageInfo: { name: 'vite', entry: 'vite/module-runner', subpath: 'module-runner',
      publicProject: { repository: 'vitejs/vite', domain: 'vite.dev' } },
    assertCurrent() {},
    lookup: async () => [{ url, title: 'vite/module-runner', snippet: 'A Vite module-runner is instantiated in the target runtime. ' + quote }],
    decide: async ({ searches }) => {
      if (!searches.length) return '{"search":0}'
      if (searches.length === 1) return JSON.stringify({ source: url, quote: 'A Vite module-runner is instantiated in the target runtime.' })
      return JSON.stringify({ source: url, excerpt: 0 })
    }
  })
  assert.equal(result.searchCount, 2)
  assert.match(result.purpose, /loads and evaluates modules/)
  assert.deepEqual(result.sources.map(source => source.url), [url])
})

test('Deep recognition returns confirmed local format if its search time runs out', async () => {
  const { investigateFile } = require('./deep-recognition')
  const result = await investigateFile({
    features: { objectType: '文件', software: 'Veyrith', formatKind: 'executable', verifiedFormat: 'Windows 可执行程序（PE）' },
    term: '', assertCurrent() {}, decide: async () => '{"search":0}',
    lookup: async () => { throw new Error('Timed out') }, isTimedOut: () => true
  })
  assert.equal(result.stop, 'time-limit')
  assert.equal(result.format, 'Windows 可执行程序（PE）')
  assert.equal(result.purpose, '未确认')
})

test('Deep recognition sends the supplied keyword before consulting the model and never broadens it', async () => {
  const { investigateFile } = require('./deep-recognition')
  const sentQueries = []
  const result = await investigateFile({
    features: { objectType: '文件', extension: '.xshader', formatKind: 'media-file', verifiedFormat: 'PNG 图片',
      software: 'Other App', recognitionTier: 'verified-context', recognitionConfidence: 0.98 },
    term: 'Independent product', assertCurrent() {},
    lookup: async query => {
      sentQueries.push(query)
      return [{ title: query, url: 'https://example.com/guide', snippet: 'Manual for a similarly named application' }]
    },
    decide: async ({ queries }) => {
      assert.deepEqual(sentQueries, ['Independent product'])
      assert.deepEqual(queries, [])
      return '{"search":0}'
    }
  })
  assert.deepEqual(sentQueries, ['Independent product'])
  assert.equal(result.query, 'Independent product')
  assert.equal(result.format, 'PNG 图片')
  assert.equal(result.purpose, '未确认')
})

test('Deep package evidence binds an exact export to a manifest and keeps private packages local', async t => {
  const { packageEvidence } = require('./deep-package-evidence')
  const { investigateFile } = require('./deep-recognition')
  const f = await fixture(t)
  const manifest = { name: 'vite', exports: { './module-runner': { import: './dist/component.js' } },
    repository: { url: 'git+https://github.com/vitejs/vite.git' } }
  await f.write('node_modules/vite/package.json', JSON.stringify(manifest))
  const component = await f.write('node_modules/vite/dist/component.js', 'throw new Error("must not execute")')
  const unlisted = await f.write('node_modules/vite/dist/unlisted.js', '')
  assert.equal(await packageEvidence(unlisted), null)
  const evidence = await packageEvidence(component)
  assert.equal(evidence.entry, 'vite/module-runner')
  assert.equal(evidence.publicProject.repository, 'vitejs/vite')

  const official = 'https://vite.dev/guide/api-environment-runtimes'
  const unrelated = 'https://github.com/vitejs/vite/issues/123'
  const excerpt = 'The module runner executes code that Vite plugins have transformed.'
  const result = await investigateFile({ features: { objectType: '文件', software: 'Codex' },
    term: '', packageInfo: evidence, assertCurrent() {}, lookup: async query => {
      assert.equal(query, '"vite/module-runner" site:vite.dev')
      return [
        { url: official, title: 'vite/module-runner', snippet: excerpt },
        { url: unrelated, title: 'vite/module-runner', snippet: 'A completely different use.' }
      ]
    }, decide: async ({ features, sources }) => {
      assert.equal(features.package, 'vite')
      assert.equal(features.software, undefined)
      if (!sources.length) return '{"search":0}'
      assert.deepEqual(sources.map(item => item.url), [official])
      return JSON.stringify({ source: official, excerpt: "0" })
    } })
  assert.match(result.owner, /vite\/module-runner/)
  assert.match(result.purpose, /executes code/)
  assert.equal(result.sources[0].url, official)

  const service = createAiService({ directory: path.join(f.root, 'settings'), encryption,
    search: async () => assert.fail('ordinary package recognition should not search the parent project'),
    request: async () => assert.fail('ordinary package recognition should use the manifest') })
  await service.save({ enabled: true, provider: 'compatible', baseUrl: 'https://example.invalid/v1', model: 'fixture', key: 'FAKE',
    searchProvider: 'tavily', searchKey: 'FAKE' })
  const ordinary = await service.analyze(component)
  assert.match(ordinary.text, /包清单将此文件列为 vite\/module-runner 的入口/)
  assert.equal(ordinary.search.status, 'not-needed')


  await f.write('node_modules/vite/package.json', JSON.stringify({ ...manifest, private: true }))
  const privateEvidence = await packageEvidence(component)
  assert.equal(privateEvidence.publicProject, null)
  const local = await investigateFile({ features: { objectType: '文件' }, term: '', packageInfo: privateEvidence,
    assertCurrent() {}, decide: async () => assert.fail('private details must stay local'), lookup: async () => assert.fail('no automatic web query') })
  assert.match(local.owner, /vite\/module-runner/)
  assert.equal(local.purpose, '未确认')

  const conflict = await investigateFile({ features: { objectType: '文件', formatKind: 'media-file', verifiedFormat: 'PNG 图片' },
    term: '', packageInfo: evidence, assertCurrent() {}, decide: async () => assert.fail('verified PNG conflicts with script metadata'),
    lookup: async () => assert.fail('verified PNG conflicts with script metadata') })
  assert.equal(conflict.format, 'PNG 图片')
  assert.equal(conflict.owner, '未确认')
  assert.equal(conflict.purpose, '未确认')
  assert.equal(conflict.conflict, true)
})

test('Deep platform evidence requires canonical system layout and matching version or module records', async t => {
  const { platformEvidence } = require('./deep-platform-evidence')
  const { investigateFile } = require('./deep-recognition')
  const f = await fixture(t)
  const root = path.join(f.root, 'Windows')
  const dll = versionPe({ ProductName: 'Microsoft Windows', OriginalFilename: 'XmlLite.dll', CompanyName: 'Microsoft Corporation' }, { dll: true })
  const real = await f.write('Windows/System32/xmllite.dll', dll)
  const copy = await f.write('Downloads/xmllite.dll', dll)
  assert.equal(await platformEvidence(copy, root), null)
  const library = await platformEvidence(real, root)
  assert.equal(library.expectedFormat, 'program-resource')
  assert.match(library.localOwner, /XmlLite/)
  const publicDoc = 'https://learn.microsoft.com/en-us/previous-versions/windows/desktop/ms752838(v=vs.85)'
  const snippet = 'XmlLite is a lightweight XML parser that allows applications to read and write XML documents.'
  const answer = await investigateFile({ features: { objectType: '文件', formatKind: 'program-resource' },
    term: 'XmlLite', packageInfo: library, assertCurrent() {}, lookup: async () => [
      { url: publicDoc, title: 'XmlLite', snippet },
      { url: 'https://learn.microsoft.com/en-us/previous-versions/XmlLite', title: 'Installing XmlLite',
        snippet: 'The XmlLite runtime file is integrated into the following operating systems and products.' },
      { url: 'https://learn.microsoft.com.example.org/XmlLite', title: 'XmlLite', snippet }
    ],
    decide: async ({ sources }) => {
      if (!sources.length) return '{"search":0}'
      assert.deepEqual(sources.map(item => item.url), [publicDoc])
      return JSON.stringify({ source: publicDoc, excerpt: 0 })
    }
  })
  assert.equal(answer.sources[0].url, publicDoc)
  assert.match(answer.purpose, /read and write XML/)
  await fs.writeFile(real, versionPe({ OriginalFilename: 'other.dll', CompanyName: 'Microsoft Corporation' }, { dll: true }))
  assert.equal(await platformEvidence(real, root), null)

  const moduleRoot = 'Windows/System32/WindowsPowerShell/v1.0/Modules/Microsoft.PowerShell.Archive'
  const script = await f.write(moduleRoot + '/Microsoft.PowerShell.Archive.psm1', 'throw "This fixture must never be executed"')
  const manifest = await f.write(moduleRoot + '/Microsoft.PowerShell.Archive.psd1', "CompanyName='Microsoft Corporation'\n" +
    "NestedModules='Microsoft.PowerShell.Archive.psm1'\nFunctionsToExport=@('Compress-Archive','Expand-Archive')")
  const module = await platformEvidence(script, root)
  assert.match(module.localFormat, /PowerShell/)
  assert.equal(module.subpath, 'Compress-Archive')
  await fs.writeFile(manifest, "CompanyName='Microsoft Corporation'\nNestedModules='other.psm1'")
  assert.equal(await platformEvidence(script, root), null)
})
