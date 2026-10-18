const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { MB, openMonitorDatabase, beginSnapshot, finishSnapshot, monitorReport, monitorDetails } = require('./disk-monitor-store')
const { scanMonitor } = require('./disk-monitor-scan')
const { verifyMonitorView } = require('./disk-monitor-visible')

async function fixture(t) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'tv-monitor-current-'))
  assert.equal(path.dirname(directory), path.resolve(os.tmpdir()))
  t.after(() => fs.rm(directory, { recursive: true, force: true }))
  const root = path.join(directory, 'disk'), database = path.join(directory, 'history.sqlite')
  await fs.mkdir(root)
  const now = new Date(2026, 9, 15, 18).getTime()
  const snapshot = (at, items) => {
    const db = openMonitorDatabase(database)
    try { const put = beginSnapshot(db)
      for (const [name, bytes, key = name] of items) put(path.join(root, name), bytes, key)
      return finishSnapshot(db, { root, rootIdentity: 'fixture', at })
    } finally { db.close() }
  }
  const read = (input, details = false) => {
    const db = openMonitorDatabase(database, { readOnly: true })
    try { return details ? monitorDetails(db, input, now) : monitorReport(db, input, now) } finally { db.close() }
  }
  return { root, database, now, snapshot, read }
}

test('Deleted files never reappear in any historical range or contribute to the active growth total', async t => {
  const f = await fixture(t)
  f.snapshot(f.now - 60000, [])
  f.snapshot(f.now - 40000, [['Downloads/removed.zip', 150 * MB]])
  f.snapshot(f.now - 20000, [])
  for (const period of [0, 1, 7, 30]) {
    const report = f.read({ period, minimumMb: 0 })
    assert.deepEqual(report.groups, []); assert.equal(report.added, 0)
    assert.deepEqual(f.read({ period, minimumMb: 0, groupPath: path.join(f.root, 'Downloads') }, true).items, [])
  }
})

test('A same-name replacement cannot inherit an old file growth record even without a deletion checkpoint', async t => {
  const f = await fixture(t)
  f.snapshot(f.now - 60000, [])
  f.snapshot(f.now - 40000, [['Downloads/same.zip', 150 * MB, 'original']])
  f.snapshot(f.now - 20000, [['Downloads/same.zip', 150 * MB, 'replacement']])
  assert.equal(f.read({ period: 30, minimumMb: 0 }).added, 0)
  assert.deepEqual(f.read({ period: 30, minimumMb: 0 }).groups, [])
  f.snapshot(f.now - 10000, [['Downloads/same.zip', 200 * MB, 'replacement']])
  assert.equal(f.read({ period: 30, minimumMb: 0 }).added, 50 * MB)
})

test('Uncertain dates are separated using actual growth intervals, not an unchanged boundary check', async t => {
  const f = await fixture(t), midnight = new Date(2026, 9, 15).getTime()
  f.snapshot(midnight - 600000, [])
  f.snapshot(midnight + 1200000, [['Downloads/cross.zip', 300 * MB]])
  f.snapshot(midnight + 8 * 3600000, [['Downloads/cross.zip', 300 * MB], ['Downloads/today.zip', 200 * MB]])
  const r = f.read({ period: 1, minimumMb: 0 })
  assert.equal(r.knownAdded, 200 * MB); assert.equal(r.uncertainAdded, 300 * MB)
  assert.equal(r.groups.length, 2)
  const known = f.read({ period: 1, minimumMb: 0, dateCategory: 'known', groupPath: path.join(f.root, 'Downloads') }, true)
  assert.deepEqual(known.items.map(item => item.name), ['today.zip'])
})

test('An unchanged cross-midnight check cannot make later same-day growth uncertain', async t => {
  const f = await fixture(t), midnight = new Date(2026, 9, 15).getTime()
  f.snapshot(midnight - 600000, [])
  f.snapshot(midnight + 1200000, [])
  f.snapshot(midnight + 8 * 3600000, [['Downloads/today.zip', 200 * MB]])
  const r = f.read({ period: 1, minimumMb: 0 })
  assert.equal(r.knownAdded, 200 * MB); assert.equal(r.uncertainAdded, 0)
})

test('Legacy rows stay intact and read-only access never guesses an identity or silently upgrades the database', async t => {
  const f = await fixture(t)
  f.snapshot(f.now - 60000, []); f.snapshot(f.now - 40000, [['Downloads/old.zip', 150 * MB]])
  let db = openMonitorDatabase(f.database)
  db.exec('ALTER TABLE events DROP COLUMN file_key'); db.close()
  const old = f.read({ period: 30, minimumMb: 0 })
  assert.equal(old.legacyUnverified, true); assert.deepEqual(old.groups, [])
  db = openMonitorDatabase(f.database, { readOnly: true })
  assert.equal(db.prepare('PRAGMA table_info(events)').all().some(row => row.name === 'file_key'), false)
  assert.equal(db.prepare('SELECT COUNT(*) count FROM events').get().count, 1); db.close()
  db = openMonitorDatabase(f.database)
  assert.equal(db.prepare('SELECT file_key FROM events').get().file_key, null)
  assert.equal(db.prepare('PRAGMA user_version').get().user_version, 2); db.close()
  f.snapshot(f.now - 10000, [['Downloads/old.zip', 200 * MB]])
  assert.equal(f.read({ period: 30, minimumMb: 0 }).added, 50 * MB)
})

test('Reading and expanding recheck actual files without a full scan; deletion and same-name replacement cannot revive an old result', async t => {
  const f = await fixture(t), target = path.join(f.root, 'sample.bin')
  await fs.writeFile(target, 'a')
  await scanMonitor({ root: f.root, database: f.database })
  await fs.writeFile(target, 'abcde')
  await scanMonitor({ root: f.root, database: f.database })
  const readLive = async details => {
    const db = openMonitorDatabase(f.database, { readOnly: true })
    try { const input = { period: 30, minimumMb: 0, groupPath: target }
      const result = details ? monitorDetails(db, input) : monitorReport(db, input)
      return await verifyMonitorView(db, input, result, { details, io: { ...fs, readFile: async () => assert.fail('Never read file contents') } })
    } finally { db.close() }
  }
  assert.equal((await readLive(false)).groups.length, 1)
  assert.equal((await readLive(true)).items.length, 1)
  await fs.unlink(target)
  assert.deepEqual((await readLive(false)).groups, [])
  assert.deepEqual((await readLive(true)).items, [])
  await fs.writeFile(target, 'a different new file')
  assert.deepEqual((await readLive(false)).groups, [])
  assert.deepEqual((await readLive(true)).items, [])
  assert.equal(await fs.readFile(target, 'utf8'), 'a different new file')
})
