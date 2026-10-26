const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { fileKey, compareManifests, loadManifest, tvManifest, parseCsv, main } = require('../scripts/cleanup-scan-diff.cjs')
const manifest = files => ({ files })
const row = (name, bytes = 10, extra = {}) => ({ path: 'C:\\Fixture\\' + name, bytes, ...extra })
async function fixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'qa-scan-diff-'))
  t.after(async () => { assert.equal(path.dirname(root), os.tmpdir()); assert.ok(path.basename(root).startsWith('qa-scan-diff-')); await fs.rm(root, { recursive: true, force: true }) })
  return root
}
test('Diff uses full Windows paths, not basenames; aliases merge without merging hardlink paths', () => {
  assert.equal(fileKey('\\\\?\\C:\\Fixture\\A.tmp'), fileKey('c:/fixture/a.tmp'))
  assert.equal(fileKey('\\\\?\\UNC\\server\\share\\a.tmp'), fileKey('\\\\SERVER\\share\\a.tmp'))
  for (const target of ['a.tmp', 'C:a.tmp', '\\a.tmp', 'C:\\', '\\\\.\\C:\\file', 'C:\\Fixture\\*']) assert.throws(() => fileKey(target))
  const report = compareManifests(manifest([row('a.tmp'), row('other\\a.tmp')]), manifest([row('A.tmp'), row('link.tmp')]))
  assert.equal(report.summary.common, 1); assert.equal(report.summary.referenceOnly, 1); assert.equal(report.summary.tvOnly, 1)
})
test('Duplicates retain all rule/category evidence but do not inflate files or bytes', () => {
  const report = compareManifests(manifest([row('a.tmp', '9007199254740993')]), manifest([
    row('a.tmp', '9007199254740993', { ruleId: 'a', category: 'temp' }), row('A.tmp', '9007199254740993', { ruleId: 'b', category: 'cache' })
  ]))
  assert.equal(report.summary.tv.candidateFiles, 1); assert.equal(report.summary.tv.exactCandidateBytes, '9007199254740993')
  assert.equal(report.summary.tv.duplicateRows, 1); assert.deepEqual(report.common[0].tv.ruleIds, ['a', 'b'])
  assert.deepEqual(report.common[0].tv.categories, ['cache', 'temp'])
  assert.equal(report.summary.unknownCategoryPairs, 1, 'missing reference category is unknown, not a false mismatch')
})
test('Contradictory duplicate rows and rounded byte values fail visibly', () => {
  for (const other of [row('a.tmp', 11), row('a.tmp', 10, { decision: 'preserved' }), row('a.tmp', 10, { mtimeMs: 2 })]) {
    assert.throws(() => compareManifests(manifest([]), manifest([row('a.tmp', 10, { mtimeMs: 1 }), other])), /冲突/)
  }
  for (const bytes of ['1.2 MB', 1.2, -1, Number.MAX_SAFE_INTEGER + 1]) assert.throws(() => compareManifests(manifest([]), manifest([row('a', bytes)])), /字节数/)
})
test('Preserved, unknown and unreadable observations are never silently counted as candidates', () => {
  const report = compareManifests(manifest([row('a'), row('b'), row('c', null)]), manifest([
    row('a', 10, { decision: 'preserved', reason: '保留期未到' }), row('b', null, { decision: 'unreadable', reason: '权限不足' }), row('c', null)
  ]))
  assert.equal(report.summary.referenceOnly, 2); assert.equal(report.summary.tv.candidateFiles, 1)
  assert.equal(report.summary.tv.exactCandidateBytes, null); assert.equal(report.summary.unknownSizePairs, 1)
  assert.equal(report.referenceOnly[0].tvObservation.reasons[0], '保留期未到')
  assert.equal(report.summary.decisionDifferences, 2)
  assert.equal(report.comparableContext, false)
})
test('Changed times and sizes invalidate same-sample comparison; category differences are not safety claims', () => {
  const context = { scope: 'C:', permissions: 'standard', options: 'fixture', measurement: 'logical-by-path', sampleId: 'fixed-1' }
  const a = { context, files: [row('a', 10, { mtimeMs: 1000.125, category: 'temp' })] }
  const report = compareManifests(a, { context, files: [row('a', 11, { mtimeMs: 2000.25, category: 'cache' })] })
  assert.equal(report.summary.changedTimes, 1); assert.equal(report.summary.sizeDifferences, 1); assert.equal(report.summary.categoryDifferences, 1)
  assert.equal(report.comparableContext, false)
  assert.equal(compareManifests(a, a).comparableContext, true)
  assert.equal(compareManifests(a, { ...a, source: { partial: true } }).comparableContext, false)
  assert.match(report.notice, /不是删除安全证明/)
})
test('A size change invalidates comparable conditions even when the recorded modification time is unchanged', () => {
  const context = { scope: 'C:\\Fixture', permissions: 'standard', options: 'fixture', measurement: 'logical-by-path', sampleId: 'fixed-2' }
  const reference = { context, files: [row('a.tmp', 10, { mtimeMs: 1000 })] }
  const report = compareManifests(reference, { context, files: [row('a.tmp', 11, { mtimeMs: 1000 })] })
  assert.equal(report.summary.sizeDifferences, 1)
  assert.equal(report.summary.changedTimes, 0)
  assert.equal(report.comparableContext, false)
})
test('TV export retains incomplete traversal evidence even if a caller omits the aggregate partial flag', async () => {
  const base = { cleanupGroups: [], partial: false }
  const evidence = [
    { cleanupScanStats: [{ ruleId: 'fixture.temp', unreadableCount: 1 }] },
    { cleanupScanStats: [{ ruleId: 'fixture.temp', omittedFiles: 2 }] },
    { cleanupScanTruncations: [{ ruleId: 'fixture.temp', reason: 'unreadable' }] },
    { cleanupReadStatus: { enumerationComplete: false, unreadable: 0 } },
    { cleanupReadStatus: { enumerationComplete: true, unreadable: 1 } }
  ]
  for (const extra of evidence) {
    const result = await tvManifest({ ...base, ...extra })
    assert.equal(result.source.partial, true, JSON.stringify(extra))
    if (extra.cleanupReadStatus) assert.deepEqual(result.source.readStatus, extra.cleanupReadStatus)
    if (extra.cleanupScanTruncations) assert.deepEqual(result.source.truncations, extra.cleanupScanTruncations)
  }
  const context = { scope: 'C:\\Fixture', options: { minAgeHours: 24 } }
  const complete = await tvManifest({ ...base, context, cleanupReadStatus: { enumerationComplete: true, unreadable: 0 } })
  assert.equal(complete.source.partial, false)
  assert.deepEqual(complete.context, context)
})
test('CSV handles BOM, escaped quotes, commas, CRLF and explicit exact-byte columns', async t => {
  const root = await fixture(t), csv = path.join(root, 'reference.csv')
  await fs.writeFile(csv, '\uFEFFPath,Bytes,Category,mtimeMs\r\n"C:\\Fixture\\a,b.tmp",123,"缓存""一",1000.125\r\n')
  const data = await loadManifest(csv), report = compareManifests(data, data)
  assert.equal(report.summary.common, 1); assert.equal(report.summary.reference.exactCandidateBytes, '123')
  assert.equal(report.common[0].reference.categories[0], '缓存"一')
  assert.throws(() => parseCsv('Path\n"unfinished'), /引号/)
  assert.throws(() => parseCsv('Path\n"a"x'), /字符/)
  await fs.writeFile(csv, 'Path,Path\nC:\\a,C:\\b\n'); await assert.rejects(loadManifest(csv), /重复/)
  await fs.writeFile(csv, 'Path,Bytes\nC:\\a\n'); await assert.rejects(loadManifest(csv), /列数/)
})
test('CLI is offline, preserves inputs and refuses overwriting any existing report', async t => {
  const root = await fixture(t), tv = path.join(root, 'tv.json'), reference = path.join(root, 'reference.jsonl'), out = path.join(root, 'diff.json')
  const content = JSON.stringify(manifest([row('nonexistent.tmp', 4)]))
  await fs.writeFile(tv, content); await fs.writeFile(reference, JSON.stringify(row('NONEXISTENT.tmp', 4)) + '\n')
  const args = ['--tv', tv, '--reference', reference, '--out', out]
  assert.equal((await main(args)).common, 1)
  await assert.rejects(main(args), { code: 'EEXIST' }); assert.equal(await fs.readFile(tv, 'utf8'), content)
  await assert.rejects(main(['--tv', tv, '--reference', reference, '--out', tv]), { code: 'EEXIST' })
  await assert.rejects(main(['--tv', tv, '--unknown', 'a']), /参数/)
})
test('TV export keeps protected files as observations and never treats a disk inventory as garbage', async () => {
  const data = await tvManifest({ cleanupGroups: [{ key: 'safe', items: [
    { path: 'C:\\Fixture\\cache.tmp', bytes: 3, risk: 'safe', itemKind: 'file', explanationKind: 'temp-file', ruleId: 'fixture.temp' },
    { path: 'C:\\Fixture\\photo.jpg', bytes: 4, risk: 'caution', itemKind: 'file', explanationKind: 'media-file' },
    { path: 'C:\\Fixture', bytes: 7, itemKind: 'directory' }
  ] }] })
  const report = compareManifests(data, data)
  assert.equal(data.files.length, 2); assert.equal(report.summary.tv.candidateFiles, 1)
  assert.equal(data.files[1].decision, 'preserved')
  await assert.rejects(tvManifest({ files: [row('a')] }), /不能把全盘/)
})
