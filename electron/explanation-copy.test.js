const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const path = require('node:path')
const { explainFile, buildPlainSummary } = require('./file-explainer')
const { plainLanguage } = require('./plain-language')
const { fileActionPolicy } = require('./file-action-policy')

test('System wording translates once and repairs old cached repetitions without altering identities', async () => {
  const renderer = await import('../src/utils/plain-language.mjs')
  for (const input of ['Windows 系统组件或维护数据。', 'Windows Windows 运行所需的文件。', 'Windows Windows Windows 运行所需的文件。']) {
    const result = plainLanguage(input)
    assert.doesNotMatch(result, /Windows\s+Windows/i)
    assert.equal(renderer.plainLanguage(input), result)
    assert.equal(plainLanguage(result), result)
  }
  const protectedText = '“Windows Windows 工具”位于 C:\\Windows\\Windows Cache\\data.bin，网址 https://example.com/Windows/Windows。'
  assert.equal(plainLanguage(protectedText), protectedText)
})

test('Cache descriptions name their owning browser once, including canonical-name aliases', () => {
  for (const target of ['C:\\Users\\Tester\\AppData\\Local\\Google\\Chrome\\User Data\\Default\\GPUCache\\data_0',
    'C:\\Users\\Tester\\AppData\\Local\\Microsoft\\Edge\\User Data\\Default\\Code Cache\\data_0']) {
    const explanation = explainFile({ path: target })
    const name = target.includes('Chrome') ? 'Chrome' : 'Edge'
    assert.equal(explanation.what.match(new RegExp(name, 'gi'))?.length, 1)
    assert.ok(explanation.owner)
    assert.ok(explanation.evidence.length)
  }
})

test('Large-file display separates system purpose from action without changing protection', async () => {
  const { purposeText, handlingText } = await import('../src/utils/core-explanation.mjs')
  for (const target of ['C:\\Windows\\Installer\\33b29865.msi', 'C:\\Windows\\Installer\\bacdb9.msi',
    'C:\\Windows\\System32\\Microsoft-Edge-WebView\\msedge.dll']) {
    const explanation = explainFile({ path: target })
    const policy = fileActionPolicy({ path: target, bytes: 2048, mtimeMs: 1700000000000, kind: 'file' }, { apps: [], exclusions: [] })
    const item = { ...policy, what: explanation.what, result: explanation.result, plainSummary: buildPlainSummary(explanation, 'forbidden') }
    assert.equal(policy.canDelete, false)
    assert.equal(policy.contentKind, 'system')
    assert.doesNotMatch(purposeText(item), /Windows\s+Windows|不建议删除|请通过/)
    assert.match(handlingText(item), /不要直接删除/)
    assert.doesNotMatch(handlingText(item), /运行所需|系统资源|修复需要的数据/)
  }
})

test('Legacy combined summaries split at advice only and preserve uncertainty, risk and path', async () => {
  const { purposeText, handlingText } = await import('../src/utils/core-explanation.mjs')
  const item = { path: 'D:\\Private\\重要备份.zip', plainSummary: '这可能是项目备份，具体用途尚未确认，不建议直接删除，先确认已经备份。' }
  assert.match(purposeText(item), /可能.*尚未确认/)
  assert.doesNotMatch(purposeText(item), /不建议直接删除/)
  assert.match(handlingText(item), /不建议直接删除.*已经备份/)
  assert.equal(item.path, 'D:\\Private\\重要备份.zip')
  const backup = { plainSummary: '这是数据库备份。删除前请确认有其他可用备份。' }
  assert.equal(purposeText(backup), '这是数据库备份。')
  assert.equal(handlingText(backup), '删除前请确认有其他可用备份。')
})

test('Advice-like words inside quoted names, URLs or paths are not parsed as cleanup instructions', async () => {
  const { purposeText, handlingText } = await import('../src/utils/core-explanation.mjs')
  for (const identity of ['“备份，建议删除工具”', '`备份，建议删除工具`']) {
    const item = { plainSummary: `这是${identity}的资料，建议保留。` }
    assert.equal(purposeText(item), `这是${identity}的资料。`)
    assert.equal(handlingText(item), '建议保留。')
  }
  const linked = { plainSummary: '资料来源 https://example.com/备份，建议删除工具 ，建议保留。' }
  assert.equal(purposeText(linked), '资料来源 https://example.com/备份，建议删除工具。')
  assert.equal(handlingText(linked), '建议保留。')
  const ambiguous = { plainSummary: '资料来源 https://example.com/备份，建议删除工具，建议保留。' }
  assert.equal(purposeText(ambiguous), ambiguous.plainSummary)
  assert.equal(handlingText(ambiguous), '')
})

test('Simplifying a description does not rename the application named in its prefix', async () => {
  const { purposeText } = await import('../src/utils/core-explanation.mjs')
  const name = '结构化数据查看器'
  const item = { name, purposeSummary: `${name}用于查看结构化数据。` }
  assert.equal(purposeText(item), `${name}用于查看有固定格式的数据。`)
  assert.equal(item.name, name)
  assert.equal(purposeText({ name: 'Windows', summary: 'Windows Windows 运行所需的文件。' }), 'Windows 运行所需的文件。')
})

test('Shared cleanup warnings appear once while different per-file risks remain distinct', async () => {
  const { summarizeCleanup } = await import('../src/utils/space-summary.mjs')
  const items = [1, 2].map(id => ({ id, ruleId: 'shared', ruleLabel: '应用缓存', risk: 'caution', bytes: id, what: '用于加快界面显示的缓存。', result: '先关闭软件；清理后会重新生成。', plainSummary: '这是用于加快界面显示的缓存，先关闭软件；清理后会重新生成。' }))
  const bucket = summarizeCleanup([{ key: 'caution', items }])[0]
  assert.equal(bucket.summary, '用于加快界面显示的缓存。')
  assert.equal(bucket.handling, '先关闭软件；清理后会重新生成。')
  assert.equal(bucket.bytes, 3)
  assert.deepEqual(bucket.items.map(item => item.id), [1, 2])
  items[1].result = '这个文件可能包含账号资料，先保留。'
  assert.equal(summarizeCleanup([{ key: 'caution', items }])[0].handling, '')
})

test('Repeated handling is not rendered twice and negated advice is never collapsed into its opposite', async () => {
  const { purposeText, handlingText, coreAiPurpose } = await import('../src/utils/core-explanation.mjs')
  const item = { what: '这是备份。删除会失去恢复资料，请先核对其他备份。', result: '删除会失去恢复资料，请先核对其他备份。' }
  assert.equal(handlingText(item), '')
  assert.match(purposeText(item), /删除会失去恢复/)
  assert.equal(coreAiPurpose('可能是缓存，尚未确认，建议先保留。', true), '可能是缓存，尚未确认。')
  assert.match(coreAiPurpose('可能是缓存，尚未确认，建议先保留。'), /建议先保留/)
  assert.match(coreAiPurpose('这不是缓存，不建议先保留。', true), /不是缓存，不建议先保留/)
  assert.equal(coreAiPurpose('建议先保留。', true), '')
})

test('Inspector handling describes loss or action, not another definition of the data', async () => {
  const { coreAdvice } = await import('../src/utils/core-explanation.mjs')
  for (const roleKind of ['security-data', 'database', 'medical-data', 'development-data']) {
    assert.match(coreAdvice({ roleKind, canDelete: false }), /^不能直接清理/)
    assert.doesNotMatch(coreAdvice({ roleKind, canDelete: false }), /可能保存|可能包含|用于登录/)
  }
})

test('AI evidence fallback states that the concrete purpose is unknown only once', async t => {
  const { createAiService } = require('./ai-explainer')
  const { buildInstalledSoftwareLocations, setInstalledSoftwareLocations, clearInstalledSoftwareIndex } = require('./installed-software-index')
  const prefix = path.join(process.cwd(), '.tv-copy-ai-')
  const directory = await fs.mkdtemp(prefix)
  t.after(async () => { clearInstalledSoftwareIndex(); assert.ok(path.resolve(directory).startsWith(prefix)); await fs.rm(directory, { recursive: true, force: true }) })
  const target = path.join(directory, 'payload.qzx')
  await fs.writeFile(target, '')
  setInstalledSoftwareLocations(buildInstalledSoftwareLocations([{ name: 'CopyRegressionApp', location: directory, identityVerified: true }]).locations)
  const encryption = { isEncryptionAvailable: () => true, encryptString: value => Buffer.from(value), decryptString: value => value.toString() }
  const service = createAiService({ directory: path.join(directory, 'settings'), encryption, request: async () => ({ output: {
    choices: [{ message: { content: '公开资料显示，这是工具软件。简单说，这是工具留下的数据。' } }],
    search_info: { search_results: [{ title: 'CopyRegressionApp 工具说明', url: 'https://example.com/CopyRegressionApp', snippet: 'CopyRegressionApp 是工具软件。' }] }
  } }) })
  await service.save({ provider: 'qwen', model: 'qwen-plus', key: 'fixture-only', enabled: true, searchProvider: 'none' })
  const answer = await service.analyze(target)
  assert.equal((answer.text.match(/具体(?:用途|作用)尚未确认/gu) || []).length, 1)
  assert.match(answer.text, /建议先保留/)
})

test('File lists defer explanations to detail clicks and popups separate purpose from advice', async () => {
  for (const file of ['src/views/AdvancedView.vue', 'src/views/SearchView.vue', 'src/views/SpaceView.vue']) {
    const source = await fs.readFile(path.join(__dirname, '..', file), 'utf8')
    assert.match(source, /<LocalExplainButton[^>]*as-title/)
    assert.doesNotMatch(source, /purposeText\(f\)|purposeText\(copy\)/)
  }
  const cleanup = await fs.readFile(path.join(__dirname, '../src/views/CleanupView.vue'), 'utf8')
  assert.match(cleanup, /item\.risk === 'caution' && !bucket\.handling/)
  assert.doesNotMatch(cleanup, /explanationItem\.plainSummary \|\| explanationItem\.what/)
  assert.match(cleanup, /bucket\.handling/u)
  assert.match(cleanup, /<LocalExplainButton/u)
  const popup = await fs.readFile(path.join(__dirname, '../src/components/LocalExplainButton.vue'), 'utf8')
  assert.match(popup, /class="local-purpose"[^>]*>\{\{ purpose \}\}/u)
  assert.match(popup, /class="local-advice"[\s\S]*?\{\{ advice \}\}/u)
  assert.match(popup, /coreAdvice\(item\.value \|\| \{\}\)/u)
  assert.match(popup, /清理结论/u)
  const large = await fs.readFile(path.join(__dirname, '../src/views/AdvancedView.vue'), 'utf8')
  assert.doesNotMatch(large, /plainLanguage\(f\.plainSummary\)/)
})
