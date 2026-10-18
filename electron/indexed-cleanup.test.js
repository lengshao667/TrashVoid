const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const path = require('node:path')
const os = require('node:os')
const { buildIndex } = require('./unified-index-scan')
const { createUnifiedIndex } = require('./unified-index')
const { configureUnifiedRuntime } = require('./unified-runtime')
const { buildIndexedCleanup, cleanupSummary, cleanupPage, executeCleanupPlan, cleanupResultPage } = require('./indexed-cleanup')

test('Indexed cleanup keeps complete selection and all result pages without loading every file object', async t => {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'tv-indexed-cleanup-')), root = path.join(base, 'data'), cache = path.join(root, 'Temp'), dumps = path.join(root, 'CrashDumps')
  await fs.mkdir(cache, { recursive: true }); await fs.mkdir(dumps)
  const old = new Date(Date.now() - 10 * 86400000)
  for (let i = 0; i < 501; i++) { const target = path.join(cache, 'cache-' + i + '.tmp'); await fs.writeFile(target, 'abc'); await fs.utimes(target, old, old) }
  for (const name of ['photo.jpg', 'private.key']) { await fs.writeFile(path.join(cache, name), 'keep'); await fs.utimes(path.join(cache, name), old, old) }
  await fs.writeFile(path.join(dumps, 'app.exe.123.dmp'), 'dump'); await fs.utimes(path.join(dumps, 'app.exe.123.dmp'), old, old)
  const index = createUnifiedIndex({ directory: path.join(base, 'records'), scan: (target, filename) => buildIndex(target, filename, { probe: async () => ({ allowed: true }) }) })
  configureUnifiedRuntime(index)
  t.after(async () => { configureUnifiedRuntime(null); await index.dispose(); assert.equal(path.dirname(base), os.tmpdir()); assert.ok(path.basename(base).startsWith('tv-indexed-cleanup-')); await fs.rm(base, { recursive: true, force: true }) })
  const indexed = await index.filesystem(root)
  let plan
  try {
    plan = await buildIndexedCleanup([
      { id: 'temp', root: cache, name: '临时样本', ruleLabel: '临时样本', type: 'cache', cleanupCandidate: true, risk: 'safe', ruleRisk: 'safe', ruleId: 'fixture.temp', ruleMinAgeHours: 24 },
      { id: 'dump', root: dumps, name: '旧故障记录', ruleLabel: '旧故障记录', type: 'cache', cleanupCandidate: true, risk: 'caution', ruleRisk: 'caution', ruleId: 'fixture.dumps', ruleMinAgeHours: 48 }
    ], indexed)
  } finally { indexed.close() }
  assert.equal(plan.summary.total, 501); assert.equal(plan.summary.cautionCount, 0)
  assert.equal(plan.statistics[0].preservedFiles, 2)
  const safe = plan.summary.groups.find(group => group.risk === 'safe'), caution = plan.summary.groups.find(group => group.risk === 'caution')
  const first = cleanupPage(plan.filename, plan.rules, safe.key)
  assert.equal(first.total, 501); assert.equal(first.items.length, 40)
  assert.equal(cleanupPage(plan.filename, plan.rules, safe.key, 480).items.length, 21)
  const selection = { groups: [safe.key], included: [], excluded: [first.items[0].id] }
  assert.equal(cleanupSummary(plan.filename, plan.rules, selection).total, 500)
  const cautionFile = cleanupPage(plan.filename, plan.rules, caution.key, 0, selection, false).items[0]
  const mixed = { ...selection, included: [cautionFile.id] }
  assert.equal(cleanupSummary(plan.filename, plan.rules, mixed).cautionCount, 1)
  let batches = 0, submitted = 0
  const result = await executeCleanupPlan(plan.filename, plan.rules, selection, false, { clean: async (items, options) => {
    assert.ok(items.length <= 200); assert.equal(options.allowCaution, false)
    assert.ok(items.every(item => item.name.endsWith('.tmp') && item.id !== first.items[0].id))
    batches++; submitted += items.length
    return { count: items.length, bytes: items.length * 3, failed: 0, results: items.map(item => ({ id: item.id, name: item.name, path: item.path, status: 'trashed', count: 1, bytes: 3 })) }
  } })
  assert.equal(submitted, 500); assert.equal(batches, 3); assert.equal(result.count, 500)
  assert.equal(result.results.length, 50); assert.equal(cleanupResultPage(plan.filename, 450).items.length, 50)
  assert.equal(cleanupResultPage(plan.filename, 500).items.length, 0)
  assert.equal(await fs.readFile(path.join(cache, 'photo.jpg'), 'utf8'), 'keep')
  let cancelBatch = 0
  const stopped = await executeCleanupPlan(plan.filename, plan.rules, selection, false, { clean: async items => {
    if (++cancelBatch > 1) return { count: 0, bytes: 0, failed: 0, results: [], status: 'cancelled' }
    return { count: items.length, bytes: items.length * 3, failed: 0, results: items.map(item => ({ id: item.id, path: item.path, status: 'trashed', count: 1, bytes: 3 })) }
  } })
  assert.equal(stopped.count, 200); assert.equal(stopped.failed, 300); assert.equal(stopped.totalResults, 200); assert.equal(stopped.status, 'cancelled')
  const db = require('./indexed-analysis-store').openAnalysis(plan.filename, { readOnly: false })
  db.exec("CREATE TRIGGER simulate_full BEFORE INSERT ON results BEGIN SELECT RAISE(ABORT, 'simulated disk full'); END;")
  db.close()
  let faultBatches = 0
  const partial = await executeCleanupPlan(plan.filename, plan.rules, selection, false, { clean: async items => {
    faultBatches++
    return { count: items.length, bytes: items.length * 3, failed: 0, results: items.map(item => ({ id: item.id, path: item.path, status: 'trashed', count: 1, bytes: 3 })) }
  } })
  assert.equal(faultBatches, 1, 'stop after persistence failure, no second batch of moves')
  assert.equal(partial.count, 200); assert.equal(partial.bytes, 600); assert.equal(partial.failed, 300)
  assert.equal(partial.persistenceFailed, true); assert.match(partial.warning, /simulated disk full/)
  assert.equal(partial.results.length, 50); assert.equal(partial.unsavedResults.length, 200)
})
