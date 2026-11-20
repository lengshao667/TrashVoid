const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const path = require('node:path')
const os = require('node:os')
const { MB, openMonitorDatabase, beginSnapshot, finishSnapshot, monitorReport, monitorDetails } = require('./disk-monitor-store')
const { scanMonitor } = require('./disk-monitor-scan')
const { monitorDrive } = require('./disk-monitor')

async function fixture(t) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'tv-disk-monitor-'))
  t.after(() => fs.rm(directory, { recursive: true, force: true }))
  const root = path.join(directory, 'disk'), database = path.join(directory, 'history.sqlite')
  await fs.mkdir(root)
  let at = Date.now() - 10000
  function snapshot(files, options = {}) {
    const db = openMonitorDatabase(database)
    try {
      const record = beginSnapshot(db)
      for (const [target, bytes, identity] of files) record(path.join(root, target), bytes, identity || target)
      return finishSnapshot(db, { root, rootIdentity: 'test-disk', at: ++at, usedBytes: 1000, ...options })
    } catch (error) { try { db.exec('ROLLBACK') } catch {}; throw error }
    finally { db.close() }
  }
  function report(options = {}, now) { const db = openMonitorDatabase(database, { readOnly: true }); try { return monitorReport(db, options, now) } finally { db?.close() } }
  function details(groupPath, options = {}, now) { const db = openMonitorDatabase(database, { readOnly: true }); try { return monitorDetails(db, { groupPath, ...options }, now) } finally { db?.close() } }
  return { directory, root, database, snapshot, report, details }
}

test('First observation is a baseline, not an invented download history', async t => {
  const f = await fixture(t)
  assert.equal(f.report().recorded, false)
  f.snapshot([['Downloads/old.zip', 300 * MB]])
  assert.equal(f.report().baseline, true)
  assert.equal(f.report().added, 0)
  assert.deepEqual(f.report().groups, [])
})

test('Many small changes aggregate by immediate parent, with no individual noise', async t => {
  const f = await fixture(t); f.snapshot([])
  f.snapshot(Array.from({ length: 60 }, (_, i) => ['Downloads/part-' + i, 2 * MB]))
  const report = f.report({ minimumMb: 100 }), folder = path.join(f.root, 'Downloads')
  assert.equal(report.groups.length, 1); assert.equal(report.groups[0].path, folder)
  assert.equal(report.groups[0].added, 120 * MB); assert.equal(report.groups[0].smallCount, 60)
  assert.equal(report.groups[0].smallAdded, 120 * MB); assert.equal(f.details(folder).total, 0)
  assert.equal(f.details(folder, { minimumMb: 1 }).total, 60)
})

test('Large files share one folder row; root files and same-named folders remain separate', async t => {
  const f = await fixture(t); f.snapshot([])
  f.snapshot([['Downloads/a.zip', 300 * MB], ['Downloads/b.zip', 500 * MB], ['Elsewhere/Downloads/c.zip', 200 * MB], ['direct.iso', 400 * MB]])
  const r = f.report(); assert.equal(r.groups.length, 3)
  const downloads = r.groups.find(g => g.path === path.join(f.root, 'Downloads'))
  assert.equal(downloads.added, 800 * MB); assert.equal(downloads.count, 2)
  assert.equal(f.details(downloads.path).total, 2)
  assert.equal(r.groups.find(g => g.kind === 'file').name, 'direct.iso')
  assert.equal(r.added, 1400 * MB)
})

test('Threshold uses growth, never total file size, and does not erase totals', async t => {
  const f = await fixture(t)
  f.snapshot([['Downloads/big.zip', 5000 * MB]])
  f.snapshot([['Downloads/big.zip', 5020 * MB]])
  assert.equal(f.report().groups.length, 0); assert.equal(f.report().added, 20 * MB)
  assert.equal(f.report({ minimumMb: 10 }).groups[0].added, 20 * MB)
  assert.equal(f.details(path.join(f.root, 'Downloads'), { minimumMb: 10 }).items[0].beforeBytes, 5000 * MB)
})

test('A file becoming empty is not shown as growth, while comparison totals stay accurate', async t => {
  const f = await fixture(t)
  f.snapshot([['Downloads/file.zip', 300 * MB]])
  f.snapshot([['Downloads/file.zip', 0]])
  assert.equal(f.details(path.join(f.root, 'Downloads')).items.length, 0)
  assert.equal(f.report().groups.length, 0)
  assert.equal(f.report().removed, 300 * MB)
})

test('Growth and reduction do not cancel each other out', async t => {
  const f = await fixture(t)
  f.snapshot([['Downloads/old.zip', 300 * MB]])
  f.snapshot([['Downloads/new.zip', 300 * MB]], { usedBytes: 1000 })
  const r = f.report(); assert.equal(r.groups.length, 1)
  assert.equal(r.added, 300 * MB); assert.equal(r.removed, 300 * MB); assert.equal(r.usedDelta, 0)
})

test('Renames and hardlinks do not manufacture extra disk growth; replacement growth remains visible', async t => {
  const f = await fixture(t)
  f.snapshot([['Downloads/old.zip', 300 * MB, 'identity-1']])
  f.snapshot([['Moved/new.zip', 300 * MB, 'identity-1'], ['link.zip', 300 * MB, 'identity-1']])
  assert.equal(f.report().added, 0); assert.equal(f.report().removed, 0)
  f.snapshot([['Moved/new.zip', 450 * MB, 'replacement']])
  assert.equal(f.report().added, 150 * MB); assert.equal(f.report().removed, 0)
})

test('Unreadable subtrees preserve previous files, and first access is not false growth', async t => {
  const f = await fixture(t), unknown = path.join(f.root, 'Private')
  f.snapshot([['Private/file.zip', 300 * MB]])
  f.snapshot([], { uncertain: [unknown] })
  assert.equal(f.report().removed, 0); assert.equal(f.report().unreadable, 1)
  f.snapshot([['Private/file.zip', 400 * MB], ['Private/existed.zip', 200 * MB]])
  assert.equal(f.report().added, 0)
  f.snapshot([['Private/file.zip', 550 * MB], ['Private/existed.zip', 200 * MB]])
  assert.equal(f.report().added, 150 * MB)
})

test('Cancellation, invalid filters, and different disks cannot reuse stale comparisons', async t => {
  const f = await fixture(t); f.snapshot([['a.zip', 300 * MB]])
  const controller = new AbortController(); controller.abort()
  assert.throws(() => f.snapshot([], { signal: controller.signal }), /已停止/)
  assert.equal(f.report().baseline, true)
  assert.throws(() => f.report({ minimumMb: -1 }), /无效/)
  assert.throws(() => monitorDrive('C:\\Users'), /有效磁盘/)
  f.snapshot([['new.zip', 500 * MB]], { rootIdentity: 'another-disk' })
  assert.equal(f.report().baseline, true); assert.equal(f.report().added, 0)
})

test('Cancellation immediately before commit rolls back the entire comparison', async t => {
  const f = await fixture(t); f.snapshot([['old.zip', 300 * MB]])
  const previous = f.report().at
  let polls = 0
  assert.throws(() => f.snapshot([['new.zip', 500 * MB]], { isCancelled: () => ++polls === 2 }), /已停止/)
  assert.equal(f.report().at, previous); assert.equal(f.report().added, 0)
})

test('History filters aggregate saved comparisons without changing the latest comparison', async t => {
  const f = await fixture(t); f.snapshot([['Downloads/file.zip', 100 * MB]])
  f.snapshot([['Downloads/file.zip', 300 * MB]])
  f.snapshot([['Downloads/file.zip', 400 * MB]])
  assert.equal(f.report().added, 100 * MB)
  assert.equal(f.report({ period: 7 }).added, 300 * MB)
  assert.equal(f.report({ period: 7 }).groups[0].added, 300 * MB)
  assert.equal(f.report({ period: 7 }).usedDelta, 0)
})

test('The scanner reads metadata only, excludes its own records, and rolls back stopped scans', async t => {
  const f = await fixture(t), file = path.join(f.root, 'sample.txt')
  await fs.writeFile(file, 'metadata fixture')
  const probe = async () => ({ allowed: true })
  await scanMonitor({ root: f.root, database: f.database, probe })
  await fs.appendFile(file, ' growth')
  await scanMonitor({ root: f.root, database: f.database, probe })
  assert.equal(f.report().added, 7)
  const at = f.report().at
  await assert.rejects(scanMonitor({ root: f.root, database: f.database, probe, maxFiles: 0 }), /达到上限/)
  assert.equal(f.report().at, at)
})

test('Metadata reads run in bounded batches and cancelling during a batch preserves the last snapshot', async t => {
  const f = await fixture(t), probe = async () => ({ allowed: true })
  await Promise.all(Array.from({ length: 64 }, (_, i) => fs.writeFile(path.join(f.root, 'sample-' + i), 'fixture')))
  let active = 0, peak = 0
  const io = { ...fs, lstat: async (...args) => {
    active++; peak = Math.max(peak, active)
    try { await new Promise(resolve => setImmediate(resolve)); return await fs.lstat(...args) }
    finally { active-- }
  }, readFile: async () => assert.fail('monitor must not read file contents') }
  const result = await scanMonitor({ root: f.root, database: f.database, probe, io })
  assert.equal(result.files, 64)
  assert.ok(peak > 1 && peak <= 16, 'parallel reads are bounded rather than serial or unbounded')
  const before = f.report().at, controller = new AbortController()
  await assert.rejects(scanMonitor({ root: f.root, database: f.database, probe, signal: controller.signal, io: {
    ...io, lstat: async (...args) => {
      const stat = await io.lstat(...args)
      if (path.basename(args[0]) === 'sample-0') controller.abort()
      return stat
    }
  } }), /已停止/)
  assert.equal(f.report().at, before)
  assert.equal(f.report().added, 0)
})

test('Removal-only groups cannot occupy growth results or pagination, even with a zero threshold', async t => {
  const f = await fixture(t)
  f.snapshot(Array.from({ length: 70 }, (_, i) => ['Old-' + i + '/gone.bin', 1000 * MB]))
  f.snapshot([['Downloads/new.bin', 150 * MB]])
  for (const minimumMb of [0, 100]) {
    const report = f.report({ minimumMb })
    assert.equal(report.totalGroups, 1); assert.equal(report.groups.length, 1)
    assert.equal(report.groups[0].name, 'Downloads'); assert.equal(report.groups[0].count, 1)
    assert.equal(f.details(path.join(f.root, 'Old-0'), { minimumMb }).total, 0)
  }
})

test('File and small-file growth windows come from positive comparison records, not later checks', async t => {
  // This case tests same-day aggregation. Midnight categorization has separate
  // fixtures; using the wall clock accidentally splits this group after 00:00.
  const f = await fixture(t), t0 = new Date(2026, 9, 17, 12).getTime(), t1 = t0 + 100000, t2 = t1 + 100000, t3 = t2 + 100000
  f.snapshot([], { at: t0 })
  f.snapshot([['Downloads/big.bin', 200 * MB]], { at: t1 })
  f.snapshot([['Downloads/big.bin', 200 * MB], ['Downloads/small-a.bin', 60 * MB]], { at: t2 })
  f.snapshot([['Downloads/big.bin', 200 * MB], ['Downloads/small-a.bin', 60 * MB], ['Downloads/small-b.bin', 60 * MB]], { at: t3 })
  f.snapshot([['Downloads/big.bin', 200 * MB], ['Downloads/small-a.bin', 60 * MB], ['Downloads/small-b.bin', 60 * MB]], { at: t3 + 1000 })
  const now = t3 + 2000
  const group = f.report({ period: 7 }, now).groups[0], detail = f.details(group.path, { period: 7 }, now).items[0]
  assert.equal(group.fromAt, t0); assert.equal(group.toAt, t3)
  assert.equal(group.smallFromAt, t1); assert.equal(group.smallToAt, t3)
  assert.equal(detail.fromAt, t0); assert.equal(detail.toAt, t1)
  assert.equal(detail.afterBytes, 200 * MB)
  assert.equal(f.report({}, now).groups.length, 0, 'a later unchanged check is not a new increase')
})

test('An increase followed by deletion stays in the audit records but never returns as a current historical file', async t => {
  const f = await fixture(t), t0 = Date.now() - 200000, t1 = t0 + 60000, t2 = t1 + 60000
  f.snapshot([], { at: t0 }); f.snapshot([['Downloads/temporary.bin', 150 * MB]], { at: t1 }); f.snapshot([], { at: t2 })
  assert.equal(f.report().groups.length, 0)
  assert.deepEqual(f.details(path.join(f.root, 'Downloads'), { period: 7 }).items, [])
  const db = openMonitorDatabase(f.database, { readOnly: true })
  try { const saved = db.prepare('SELECT checks.from_at,events.at,events.after_bytes FROM events JOIN checks ON checks.id=events.check_id WHERE events.added>0').get()
    assert.equal(saved.from_at, t0); assert.equal(saved.at, t1); assert.equal(saved.after_bytes, 150 * MB)
  } finally { db.close() }
})
