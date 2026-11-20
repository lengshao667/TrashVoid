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

test('Growth is the remaining increase, so shrink/regrow cycles cannot multiply occupied space', async t => {
  const f = await fixture(t), key = 'same-file'
  f.snapshot(f.now - 60000, [['Downloads/cache.bin', 100 * MB, key]])
  f.snapshot(f.now - 50000, [['Downloads/cache.bin', 300 * MB, key]])
  f.snapshot(f.now - 40000, [['Downloads/cache.bin', 150 * MB, key]])
  assert.equal(f.read({ period: 30, minimumMb: 0 }).added, 50 * MB)
  const detail = f.read({ period: 30, minimumMb: 0, groupPath: path.join(f.root, 'Downloads') }, true).items[0]
  assert.equal(detail.beforeBytes, 100 * MB); assert.equal(detail.afterBytes, 150 * MB)
  f.snapshot(f.now - 30000, [['Downloads/cache.bin', 200 * MB, key]])
  assert.equal(f.read({ period: 30, minimumMb: 0 }).added, 100 * MB)
  f.snapshot(f.now - 20000, [['Downloads/cache.bin', 100 * MB, key]])
  assert.equal(f.read({ period: 30, minimumMb: 0 }).added, 0)
  assert.deepEqual(f.read({ period: 30, minimumMb: 0 }).groups, [])
})

test('A decrease before the first growth still belongs to the period opening baseline', async t => {
  const f = await fixture(t)
  f.snapshot(f.now - 60000, [['Downloads/cache.bin', 1000 * MB, 'same-file']])
  f.snapshot(f.now - 50000, [['Downloads/cache.bin', 900 * MB, 'same-file']])
  f.snapshot(f.now - 40000, [['Downloads/cache.bin', 950 * MB, 'same-file']])
  assert.equal(f.read({ period: 30, minimumMb: 0 }).added, 0)
  assert.deepEqual(f.read({ period: 30, minimumMb: 0 }).groups, [])
})

test('A later clock-dated snapshot cannot inflate the selected period increase for the same file', async t => {
  const f = await fixture(t)
  f.snapshot(f.now - 60000, [['Downloads/item.bin', 100 * MB, 'same-file']])
  f.snapshot(f.now - 40000, [['Downloads/item.bin', 150 * MB, 'same-file']])
  f.snapshot(f.now + 10000, [['Downloads/item.bin', 200 * MB, 'same-file']])
  assert.equal(f.read({ period: 1, minimumMb: 0 }).added, 50 * MB)
  const detail = f.read({ period: 1, minimumMb: 0, groupPath: path.join(f.root, 'Downloads') }, true).items[0]
  assert.equal(detail.afterBytes, 150 * MB)
})

test('Moving a grown file retains its increase under its current folder without reviving the old path', async t => {
  const f = await fixture(t)
  f.snapshot(f.now - 60000, [['Downloads/before.zip', 100 * MB, 'same-file']])
  f.snapshot(f.now - 50000, [['Downloads/before.zip', 300 * MB, 'same-file']])
  f.snapshot(f.now - 40000, [['Archive/renamed.zip', 300 * MB, 'same-file']])
  const report = f.read({ period: 30, minimumMb: 0 })
  assert.equal(report.added, 200 * MB)
  assert.deepEqual(report.groups.map(row => row.path), [path.join(f.root, 'Archive')])
  const detail = f.read({ period: 30, minimumMb: 0, groupPath: path.join(f.root, 'Archive') }, true)
  assert.deepEqual(detail.items.map(row => row.name), ['renamed.zip']); assert.equal(detail.items[0].added, 200 * MB)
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

test('Monitor verification does not probe metadata inside registered cloud roots', async t => {
  const f = await fixture(t), cloud = path.join(f.root, 'custom-sync'), file = path.join(cloud, 'file.bin')
  await fs.mkdir(cloud); await fs.writeFile(file, 'a')
  await scanMonitor({ root: f.root, database: f.database })
  await fs.appendFile(file, 'growth')
  await scanMonitor({ root: f.root, database: f.database })
  const { setStorageRoots } = require('./cloud-storage')
  setStorageRoots([{ path: cloud, kind: 'cloud' }])
  t.after(() => setStorageRoots([]))
  const db = openMonitorDatabase(f.database, { readOnly: true })
  try {
    const input = { period: 30, minimumMb: 0, groupPath: cloud }
    const result = monitorDetails(db, input)
    assert.equal(result.items.length, 1)
    const verified = await verifyMonitorView(db, input, result, { details: true,
      readStates: async () => assert.fail('Cloud files must not be sent to the attribute probe'),
      io: { ...fs, lstat: async (target, options) => { assert.notEqual(target, file); return fs.lstat(target, options) } }
    })
    assert.deepEqual(verified.items, [])
    assert.equal(verified.liveHiddenItems, 1)
  } finally { db.close() }
})

test('Pending folders are checked in bounded batches without changing order or protection', async t => {
  const f = await fixture(t), cloud = path.join(f.root, 'custom-sync')
  const { setStorageRoots } = require('./cloud-storage')
  setStorageRoots([{ path: cloud, kind: 'cloud' }]); t.after(() => setStorageRoots([]))
  const Module = require('node:module'), sourcePath = require.resolve('./disk-monitor-visible')
  const source = await fs.readFile(sourcePath, 'utf8'), originalRequire = Module.createRequire(sourcePath)
  const store = originalRequire('./disk-monitor-store'), rootStat = await fs.lstat(f.root, { bigint: true })
  const checked = [], batches = []
  let batchFails = false
  const probe = async target => { checked.push(target); return { allowed: path.basename(target) !== 'denied' } }
  const instance = new Module(sourcePath, module)
  instance.filename = sourcePath; instance.paths = Module._nodeModulePaths(path.dirname(sourcePath))
  instance.require = id => id === './disk-monitor-store' ? { ...store, stateOf: () => ({ root: f.root, rootIdentity: `${rootStat.dev}:${rootStat.ino}` }) }
    : id === './file-storage-state' ? { inspectStoragePath: probe,
      readWindowsPathStates: async paths => { batches.push(paths); if (batchFails) throw Error('probe failed'); return paths.map(target => ({ state: path.basename(target) === 'denied' ? 'denied' : 'local' })) },
      stateDecision: row => ({ allowed: row?.state === 'local' }) } : originalRequire(id)
  instance._compile(source, sourcePath)
  const groups = ['first', 'custom-sync', 'denied', 'link', 'second', 'empty'].map(name => ({ path: path.join(f.root, name), kind: 'folder', count: name === 'empty' ? 0 : 10 }))
  const io = { lstat: async target => target === f.root ? rootStat : { isDirectory: () => true, isSymbolicLink: () => path.basename(target) === 'link' } }
  for (const failed of [false, true]) {
    checked.length = 0; batches.length = 0; batchFails = failed
    const result = await instance.exports.verifyMonitorView({}, {}, { groups, verificationEvidence: [] }, { io })
    assert.deepEqual(result.groups.map(group => path.basename(group.path)), ['first', 'second'])
    assert.equal(result.livePendingGroups, 2); assert.equal(result.liveHiddenGroups, 4)
    assert.equal(batches.length, 1); assert.deepEqual(batches[0].map(target => path.basename(target)), ['first', 'denied', 'link', 'second'])
    assert.ok(!checked.includes(cloud))
    assert.equal(checked.length, failed ? 5 : 1)
  }
})

test('Missing sampled files do not falsely erase a larger folder, and unverified individual files stay hidden', async t => {
  const f = await fixture(t), folder = path.join(f.root, 'many')
  await fs.mkdir(folder)
  for (let index = 0; index < 10; index++) await fs.writeFile(path.join(folder, index + '.bin'), 'a')
  await scanMonitor({ root: f.root, database: f.database })
  for (let index = 0; index < 10; index++) await fs.appendFile(path.join(folder, index + '.bin'), 'growth')
  await scanMonitor({ root: f.root, database: f.database })
  for (let index = 0; index < 8; index++) await fs.unlink(path.join(folder, index + '.bin'))
  const db = openMonitorDatabase(f.database, { readOnly: true })
  try {
    const input = { period: 30, minimumMb: 0, groupPath: folder }
    const report = await verifyMonitorView(db, input, monitorReport(db, input))
    assert.equal(report.groups.length, 1); assert.equal(report.groups[0].verificationPending, true); assert.equal(report.livePendingGroups, 1)
    const detail = await verifyMonitorView(db, input, monitorDetails(db, input), { details: true })
    assert.deepEqual(detail.items.map(row => row.name), ['8.bin', '9.bin']); assert.equal(detail.liveHiddenItems, 8)
    await fs.rm(folder, { recursive: true })
    assert.deepEqual((await verifyMonitorView(db, input, monitorReport(db, input))).groups, [])
  } finally { db.close() }
})
