const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { fileIdentity, statTimeMs } = require('./file-operation-guard')
const { auditCleanup } = require('./audit-cleanup')

async function fixture(t, overrides = {}) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'tv-audit-clean-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  const cache = path.join(root, 'cache'), quarantine = path.join(root, 'quarantine')
  await fs.mkdir(cache); await fs.mkdir(quarantine)
  const candidate = { id: 'same-rule-id', root: cache, ruleId: 'test.cache', ruleLabel: '缓存', type: 'cache',
    cleanupOperation: 'delete-matches', includePatterns: ['*.tmp'], ruleRisk: 'safe', safeCleanup: true, ...overrides }
  const entries = []
  for (const [name, text] of [['old.tmp', '1234567890'], ['keep.txt', 'keep']]) await fs.writeFile(path.join(cache, name), text)
  const file = path.join(cache, 'old.tmp'), stat = await fs.lstat(file, { bigint: true })
  entries.push({ auditId: 'audit-test', id: 'file-test', path: file, ruleId: candidate.ruleId, ruleRoot: cache,
    risk: 'safe', bytes: 10, mtimeMs: statTimeMs(stat), fileIdentity: fileIdentity(stat), explanationKind: 'temporary-file' })
  const stored = { version: 2, token: 'token', entries,
    items: [{ id: 'audit-test', path: cache, ruleId: candidate.ruleId, safe: true }] }
  const moved = []
  const options = { ids: ['audit-test'], stored, candidates: [candidate], listExclusions: async () => [],
    trashItem: async target => { moved.push(target); await fs.rename(target, path.join(quarantine, path.basename(target))) } }
  return { root, cache, file, candidate, moved, options }
}

test('Matched-file cleanup keeps the root, unrelated files and newly created files', async t => {
  const f = await fixture(t)
  await fs.writeFile(path.join(f.cache, 'new.tmp'), 'new')
  const result = await auditCleanup(f.options)
  assert.deepEqual({ count: result.count, bytes: result.bytes, failed: result.failed }, { count: 1, bytes: 10, failed: 0 })
  assert.deepEqual(f.moved, [f.file])
  assert.deepEqual((await fs.readdir(f.cache)).sort(), ['keep.txt', 'new.tmp'])
})

test('Legacy snapshots and empty selections never expand into whole-directory cleanup', async t => {
  const f = await fixture(t)
  await assert.rejects(auditCleanup({ ...f.options, stored: { items: [] } }), /已过期/)
  await assert.rejects(auditCleanup({ ...f.options, ids: [] }), /没有选择/)
  await assert.rejects(auditCleanup({ ...f.options, ids: ['unknown'] }), /不在可清理范围/)
  assert.deepEqual(f.moved, [])
})

test('A rule with the same old id cannot redirect an audited path elsewhere', async t => {
  const f = await fixture(t)
  await assert.rejects(auditCleanup({ ...f.options, candidates: [{ ...f.candidate, root: f.root }] }), /不在可清理范围/)
  assert.deepEqual(f.moved, [])
})

test('Files changed since the audit are retained with an explicit failure', async t => {
  const f = await fixture(t)
  await fs.writeFile(f.file, 'changed after the audit')
  const result = await auditCleanup(f.options)
  assert.equal(result.count, 0)
  assert.equal(result.failed, 1)
  assert.ok(result.errors.length)
  assert.deepEqual(f.moved, [])
})

test('Fresh filename, age and exclusion rules are rechecked at cleanup time', async t => {
  for (const mode of ['pattern', 'age', 'exclusion']) {
    const f = await fixture(t)
    if (mode === 'pattern') f.candidate.includePatterns = ['*.other']
    if (mode === 'age') f.candidate.ruleMinAgeHours = 24
    // Cached metadata must not override a newly tightened rule.
    f.options.stored.entries[0].includePatterns = ['*.tmp']
    f.options.stored.entries[0].ruleMinAgeHours = 0
    if (mode === 'exclusion') f.options.listExclusions = async () => [{ path: f.file }]
    const result = await auditCleanup(f.options)
    assert.equal(result.count, 0, mode)
    assert.deepEqual(f.moved, [], mode)
    assert.ok(await fs.stat(f.file))
  }
})

test('A selected caution row permits permanent deletion of its reviewed file', async t => {
  const f = await fixture(t, { safeCleanup: false, ruleRisk: 'caution' })
  f.options.stored.items[0].safe = false
  f.options.stored.entries[0].risk = 'caution'
  const result = await auditCleanup({ ...f.options, deleteMode: 'direct', deleteItem: require('./permanent-delete').deletePermanently })
  assert.equal(result.count, 1)
  assert.equal(result.results[0].status, 'deleted')
  assert.deepEqual(f.moved, [])
  await assert.rejects(fs.stat(f.file), { code: 'ENOENT' })
  assert.equal(await fs.readFile(path.join(f.cache, 'keep.txt'), 'utf8'), 'keep')
})

test('An audited Edge cache uses whole-folder recycle only for the complete selection', async t => {
  const f = await fixture(t, { ruleId: 'edge.web-cache', cleanupOperation: 'delete-children' })
  await fs.unlink(path.join(f.cache, 'keep.txt'))
  const { stored } = f.options
  for (let i = 0; i < 31; i++) {
    const target = path.join(f.cache, 'fixture-' + i + '.tmp')
    await fs.writeFile(target, 'cache')
    const stat = await fs.lstat(target, { bigint: true })
    stored.entries.push({ ...stored.entries[0], id: 'fixture-' + i, path: target,
      bytes: Number(stat.size), mtimeMs: statTimeMs(stat), fileIdentity: fileIdentity(stat) })
  }
  let calls = 0
  const options = { ...f.options, recycleDirectory: async candidate => {
    calls++
    assert.equal(candidate.path, f.cache)
    assert.equal(candidate.members.length, 32)
    await fs.rename(f.cache, path.join(f.root, 'moved-cache'))
    return 'recycled'
  } }
  await fs.writeFile(path.join(f.cache, 'new.tmp'), 'not in review')
  const checked = await auditCleanup({ ...options, shouldContinue: () => calls === 0,
    trashItem: async () => { throw Error('fixture fallback leaves files in place') } })
  assert.equal(calls, 0)
  assert.equal(checked.count, 0)
  assert.equal(await fs.readFile(path.join(f.cache, 'new.tmp'), 'utf8'), 'not in review')
  await fs.unlink(path.join(f.cache, 'new.tmp'))
  const result = await auditCleanup(options)
  assert.equal(calls, 1)
  assert.equal(result.count, 32)
  assert.equal(result.failed, 0)
  assert.deepEqual(result.moved, [f.cache])
})

test('Recent user Temp files listed for confirmation are not rejected by the automatic age cutoff', async t => {
  const f = await fixture(t, { ruleId: 'windows.user-temp', ruleMinAgeHours: 6 })
  f.options.stored.items[0].safe = false
  Object.assign(f.options.stored.entries[0], { risk: 'caution', ruleMinAgeHours: 0 })
  const result = await auditCleanup(f.options)
  assert.equal(result.count, 1)
  assert.deepEqual(f.moved, [f.file])
})

test('Audit cleanup forwards pre-resolved exclusions, stage progress and filtered rule candidates', async t => {
  const f = await fixture(t, { requiresSoftwareClosed: true, processNames: ['running-app.exe'] })
  const { buildCleanupRuleCandidates } = require('./cleanup-rule-engine')
  const { candidates, runningProcessNames, runningServiceNames } = await buildCleanupRuleCandidates({ ruleIds: new Set(['windows.user-temp']) })
  assert.ok(candidates.every(c => c.ruleId === 'windows.user-temp'))
  assert.ok(runningServiceNames instanceof Set)
  const stageEvents = []
  const result = await auditCleanup({
    ...f.options,
    exclusions: [{ path: f.file }],
    runningProcessNames,
    runningServiceNames,
    onStageProgress: event => stageEvents.push(event)
  })
  assert.equal(result.count, 0)
  assert.ok(stageEvents.some(e => e.phase === 'preparing'))
})
