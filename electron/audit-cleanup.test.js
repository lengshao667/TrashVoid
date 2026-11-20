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

test('A cautiously selected file never enters permanent deletion', async t => {
  const f = await fixture(t, { safeCleanup: false, ruleRisk: 'caution' })
  f.options.stored.items[0].safe = false
  f.options.stored.entries[0].risk = 'caution'
  const result = await auditCleanup({ ...f.options, deleteMode: 'direct', deleteItem: () => assert.fail('caution must stay recoverable') })
  assert.equal(result.count, 0)
  assert.deepEqual(f.moved, [])
})
