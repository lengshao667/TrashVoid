const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const path = require('node:path')
const os = require('node:os')
const { DatabaseSync } = require('node:sqlite')
const { createHash } = require('node:crypto')
const { inspectRecords, maintainRecords, touchRecord } = require('./record-maintenance')
const DAY = 86400000
async function fixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'tv-record-maintenance-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  return root
}
async function index(root, name, age = 40) {
  const target = path.join(root, name)
  await fs.mkdir(target, { recursive: true })
  await fs.writeFile(path.join(target, 'owner.json'), JSON.stringify({ kind: 'TV-unified-index-directory-v1' }))
  const db = new DatabaseSync(path.join(target, 'snapshot-11111111-1111-1111-1111-111111111111.sqlite'))
  db.exec("CREATE TABLE meta(key TEXT PRIMARY KEY,value TEXT); INSERT INTO meta VALUES('kind','TV-unified-index-v1')")
  db.close()
  const old = new Date(Date.now() - age * DAY)
  for (const file of await fs.readdir(target)) await fs.utimes(path.join(target, file), old, old)
  return target
}
test('Only retired legacy and expired unreferenced scopes are eligible; current and recently used records remain', async t => {
  const root = await fixture(t)
  const legacy = await index(root, 'scan-records', 1)
  const old = await index(root, 'scoped-records/task-' + 'a'.repeat(24))
  const active = await index(root, 'scoped-records/task-' + 'b'.repeat(24))
  const recent = await index(root, 'scoped-records/task-' + 'c'.repeat(24), 2)
  const touched = await index(root, 'scoped-records/task-' + 'd'.repeat(24))
  await touchRecord(path.join(touched, 'usage.json'))
  const plan = await inspectRecords(root, { protectedPaths: [active] })
  assert.deepEqual(new Set(plan.records.filter(row => row.eligible).map(row => row.target)), new Set([legacy, old]))
  assert.ok(plan.records.filter(row => [active, recent, touched].includes(row.target)).every(row => !row.eligible))
})
test('Unknown content, corrupt databases and links block automatic recycling', async t => {
  const root = await fixture(t)
  const legacy = await index(root, 'scan-records')
  await fs.writeFile(path.join(legacy, 'personal.txt'), 'keep')
  const corrupt = await index(root, 'scoped-records/task-' + 'a'.repeat(24))
  await fs.writeFile(path.join(corrupt, 'snapshot-11111111-1111-1111-1111-111111111111.sqlite'), 'not sqlite')
  const linked = path.join(root, 'scoped-records/task-' + 'b'.repeat(24))
  await fs.symlink(legacy, linked, process.platform === 'win32' ? 'junction' : 'dir')
  const result = await maintainRecords(root, { recycle: () => assert.fail('unknown data must remain') })
  assert.equal(result.recycledCount, 0)
  assert.ok(result.warnings.length >= 3)
  assert.equal(await fs.readFile(path.join(legacy, 'personal.txt'), 'utf8'), 'keep')
})
test('Recycling moves only eligible caches and preserves all histories, settings and user content', async t => {
  const root = await fixture(t), legacy = await index(root, 'scan-records')
  for (const file of ['schedule-history.json', 'quick-audit.json', 'cleanup-exclusions.json', 'ai-settings.json', 'explanation-feedback.json']) await fs.writeFile(path.join(root, file), 'preserve')
  await fs.mkdir(path.join(root, 'uninstall-history')); await fs.writeFile(path.join(root, 'uninstall-history', 'record.json'), 'preserve')
  const moved = []
  const result = await maintainRecords(root, { recycle: async target => { moved.push(target); await fs.rename(target, path.join(root, 'quarantine')) } })
  assert.deepEqual(moved, [legacy]); assert.equal(result.recycledCount, 1); assert.ok(result.recycledBytes > 0)
  for (const file of ['schedule-history.json', 'quick-audit.json', 'cleanup-exclusions.json', 'ai-settings.json', 'explanation-feedback.json']) assert.equal(await fs.readFile(path.join(root, file), 'utf8'), 'preserve')
  assert.equal(await fs.readFile(path.join(root, 'uninstall-history', 'record.json'), 'utf8'), 'preserve')
})
test('Busy state and recycle failures preserve caches, without permanent-delete fallback', async t => {
  const root = await fixture(t), legacy = await index(root, 'scan-records')
  await assert.rejects(maintainRecords(root, { busy: () => true, recycle: () => assert.fail() }), /等待/)
  const result = await maintainRecords(root, { recycle: async () => { throw Error('in use') } })
  assert.equal(result.recycledCount, 0); assert.ok(result.warnings.some(value => value.includes('in use')))
  assert.ok((await fs.stat(legacy)).isDirectory())
})
test('An updated record between planning and recycling is retained', async t => {
  const root = await fixture(t), legacy = await index(root, 'scan-records')
  let checks = 0
  const result = await maintainRecords(root, { busy: () => {
    if (++checks === 2) require('node:fs').writeFileSync(path.join(legacy, 'new-user-file.txt'), 'changed')
    return false
  }, recycle: () => assert.fail('the directory changed') })
  assert.equal(result.recycledCount, 0); assert.ok(result.warnings.length)
})
test('The newest monitor baseline per drive is retained while an older inactive scope can be retired', async t => {
  if (process.platform !== 'win32') return t.skip('Windows drive naming')
  const root = await fixture(t), folder = path.join(root, 'disk-monitor')
  await fs.mkdir(folder)
  const { openMonitorDatabase, beginSnapshot, finishSnapshot } = require('./disk-monitor-store')
  const targets = []
  for (const [name, age] of [['old', 60], ['latest', 40]]) {
    const scope = path.join(root, name), drive = path.parse(scope).root[0]
    const filename = path.join(folder, drive + '-scope-' + createHash('sha256').update(scope.toLowerCase()).digest('hex').slice(0, 24) + '.sqlite')
    const db = openMonitorDatabase(filename)
    beginSnapshot(db)(path.join(scope, 'cache.tmp'), 10, 'file:1')
    finishSnapshot(db, { root: scope, rootIdentity: 'fixture', at: Date.now() - age * DAY }); db.close()
    const old = new Date(Date.now() - age * DAY); await fs.utimes(filename, old, old)
    targets.push(filename)
  }
  const plan = await inspectRecords(root)
  assert.equal(plan.records.find(row => row.target === targets[0]).eligible, true)
  assert.equal(plan.records.find(row => row.target === targets[1]).eligible, false)
})
