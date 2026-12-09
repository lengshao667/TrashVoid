const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { scanIndexedMonitor, compareIndexedSnapshot } = require('./indexed-monitor')
const { createDiskMonitor } = require('./disk-monitor')
const { indexWriter, indexReader, stamp } = require('./unified-index-store')
const { openMonitorDatabase, beginSnapshot, finishSnapshot, stateOf } = require('./disk-monitor-store')

test('The desktop comparison hands off a retained snapshot and releases it only after the worker finishes', async () => {
  const entered = Promise.withResolvers(), done = Promise.withResolvers(), snapshot = { filename: 'worker-owned-snapshot' }
  let releases = 0
  const index = { ready: async () => snapshot, retain: value => { assert.equal(value, snapshot); return () => releases++ },
    files: () => assert.fail('The main process must not enumerate comparison rows') }
  const task = scanIndexedMonitor(index, { root: path.resolve('fixture'), compareSnapshot: async value => {
    assert.equal(value, snapshot); entered.resolve(); return done.promise
  } })
  await entered.promise
  assert.equal(releases, 0)
  done.resolve({ files: 123 })
  assert.deepEqual(await task, { files: 123 }); assert.equal(releases, 1)
  await assert.rejects(scanIndexedMonitor(index, { root: path.resolve('fixture'), compareSnapshot: async () => { throw Error('worker failure') } }), /worker failure/)
  assert.equal(releases, 2)
})

async function fixture(t) {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'tv-monitor-worker-'))
  assert.equal(path.dirname(base), path.resolve(os.tmpdir()))
  const root = path.join(base, 'data'), profile = path.join(base, 'profile'), database = path.join(profile, 'disk-monitor/C.sqlite')
  await fs.mkdir(root); await fs.mkdir(path.dirname(database), { recursive: true })
  const stat = await fs.lstat(root, { bigint: true }), at = Date.now() - 5000
  const filename = path.join(base, 'snapshot.sqlite'), writer = indexWriter(filename), folder = writer.directory(root, stat)
  writer.file(path.join(root, 'sample.bin'), { ...stat, size: 2n, ino: 123n, nlink: 1n }, folder)
  const state = { root, rootIdentity: stamp(stat), directories: 1, scannedAt: new Date(at + 1000).toISOString() }
  writer.finish(state)
  const db = openMonitorDatabase(database)
  beginSnapshot(db)(path.join(root, 'sample.bin'), 1, `${stat.dev}:123:${stat.birthtimeNs}`)
  finishSnapshot(db, { root, rootIdentity: `${stat.dev}:${stat.ino}`, at })
  db.exec('BEGIN IMMEDIATE')
  let held = true, releases = 0
  const unlock = () => { if (held) { db.exec('ROLLBACK'); held = false } }
  const index = { ready: async () => ({ filename, state }), retain: () => () => releases++, files: async function * () {
    const reader = indexReader(filename); try { yield *reader.files(root) } finally { reader.close() }
  } }
  const monitor = createDiskMonitor({ directory: profile, validateDrive: async () => root,
    scanIndex: (input, options) => scanIndexedMonitor(index, { ...input, ...options }) })
  t.after(async () => { unlock(); await monitor.dispose(); db.close(); await fs.rm(base, { recursive: true, force: true }) })
  return { monitor, db, unlock, at, releases: () => releases }
}

test('A busy comparison database cannot block main-process timers or status requests', async t => {
  const f = await fixture(t), started = performance.now()
  const checking = f.monitor.check('C:')
  await new Promise(resolve => setTimeout(resolve, 200))
  const delay = performance.now() - started
  f.unlock()
  const status = await f.monitor.status()
  const result = await checking
  assert.ok(delay < 1500, `main-process timer blocked for ${Math.round(delay)} ms`)
  assert.equal(status.checking, true)
  assert.equal(result.phase, 'idle')
  assert.ok(stateOf(f.db).at > f.at); assert.equal(f.releases(), 1)
})

test('Stopping a blocked indexed comparison preserves the committed baseline and remains responsive', async t => {
  const f = await fixture(t), started = performance.now(), checking = f.monitor.check('C:')
  await new Promise(resolve => setTimeout(resolve, 200))
  const delay = performance.now() - started
  assert.equal(f.monitor.cancel('C:').stopped, true)
  f.unlock()
  const result = await checking
  assert.ok(delay < 1500, `stop request blocked for ${Math.round(delay)} ms`)
  assert.equal(result.phase, 'idle'); assert.match(result.message, /停止/)
  assert.equal(stateOf(f.db).at, f.at)
  assert.equal(f.db.prepare('SELECT COUNT(*) n FROM checks').get().n, 1)
  assert.equal(f.db.prepare('SELECT bytes FROM files').get().bytes, 1)
  assert.equal(f.releases(), 1)
})

test('Excluded indexed files still report progress and allow asynchronous cancellation without changing the baseline', async t => {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'tv-monitor-excluded-'))
  t.after(async () => { assert.equal(path.dirname(base), path.resolve(os.tmpdir())); assert.ok(path.basename(base).startsWith('tv-monitor-excluded-')); await fs.rm(base, { recursive: true, force: true }) })
  const root = path.join(base, 'data'), indexDir = path.join(base, 'index'), database = path.join(base, 'monitor.sqlite')
  await fs.mkdir(root); await fs.mkdir(indexDir)
  const stat = await fs.lstat(root, { bigint: true }), rootIdentity = `${stat.dev}:${stat.ino}`, at = Date.now() - 5000
  const filename = path.join(indexDir, 'snapshot.sqlite'), writer = indexWriter(filename), folder = writer.directory(root, stat)
  for (let i = 0; i < 768; i++) writer.file(path.join(root, `excluded-${i}.tmp`), { ...stat, size: 1n, ino: BigInt(i + 100), nlink: 1n }, folder)
  const state = { root, rootIdentity: stamp(stat), directories: 1, files: 768, scannedAt: new Date(at + 1000).toISOString() }
  writer.finish(state)
  const db = openMonitorDatabase(database)
  beginSnapshot(db)(path.join(root, 'previous.tmp'), 4, 'previous')
  finishSnapshot(db, { root, rootIdentity, at }); db.close()
  const controller = new AbortController(), progress = []
  await assert.rejects(compareIndexedSnapshot({ snapshot: { filename, state }, root, database, excluded: [root], signal: controller.signal,
    onProgress: event => { progress.push(event); if (event.workDone) setImmediate(() => controller.abort()) } }), /停止/)
  assert.ok(progress.some(event => event.workDone === 256 && event.files === 0))
  const reopened = openMonitorDatabase(database, { readOnly: true })
  try { assert.equal(stateOf(reopened).at, at); assert.equal(reopened.prepare('SELECT COUNT(*) AS n FROM checks').get().n, 1) } finally { reopened.close() }
})

test('Batched indexed comparison preserves batch boundaries, single-file exclusions, hardlinks and incremental file updates', async t => {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'tv-monitor-batch-'))
  t.after(async () => { assert.equal(path.dirname(base), path.resolve(os.tmpdir())); assert.ok(path.basename(base).startsWith('tv-monitor-batch-')); await fs.rm(base, { recursive: true, force: true }) })
  const root = path.join(base, 'data'), indexDir = path.join(base, 'index'), keepDir = path.join(root, 'keep'), moveDir = path.join(root, 'moved'), database = path.join(base, 'monitor.sqlite')
  await Promise.all([fs.mkdir(keepDir, { recursive: true }), fs.mkdir(moveDir, { recursive: true }), fs.mkdir(indexDir, { recursive: true })])
  const stat = await fs.lstat(root, { bigint: true }), rootIdentity = `${stat.dev}:${stat.ino}`, t0 = Date.now() - 10000
  const excludedFile = path.join(keepDir, 'ignore-me.tmp')
  const writeSnap = (name, entries, at) => {
    const filename = path.join(indexDir, name), writer = indexWriter(filename)
    const rootId = writer.directory(root, stat), keepId = writer.directory(keepDir, { ...stat, ino: 2n }, rootId), moveId = writer.directory(moveDir, { ...stat, ino: 3n }, rootId)
    for (const entry of entries) writer.file(entry.path, { ...stat, size: BigInt(entry.bytes), ino: BigInt(entry.ino), nlink: BigInt(entry.nlink || 1) }, entry.dir === 'move' ? moveId : keepId)
    const state = { root, rootIdentity: stamp(stat), directories: 3, files: entries.length, scannedAt: new Date(at).toISOString() }
    writer.finish(state)
    return { filename, state }
  }
  const round1 = [
    ...Array.from({ length: 405 }, (_, i) => ({ dir: 'keep', path: path.join(keepDir, `item-${i}.bin`), bytes: 100 + i, ino: 1000 + i })),
    { dir: 'keep', path: excludedFile, bytes: 999999, ino: 9000 },
    { dir: 'keep', path: path.join(keepDir, 'hl-a.bin'), bytes: 500, ino: 9001, nlink: 2 },
    { dir: 'keep', path: path.join(keepDir, 'hl-b.bin'), bytes: 500, ino: 9001, nlink: 2 }
  ]
  const snap1 = writeSnap('snap1.sqlite', round1, t0)
  const r1 = await compareIndexedSnapshot({ snapshot: snap1, root, database, excluded: [excludedFile] })
  assert.equal(r1.baseline, true); assert.equal(r1.files, 407)

  const round2 = round1.slice(1).map(entry => {
    if (entry.ino === 1005) return { ...entry, dir: 'move', path: path.join(moveDir, 'moved-5.bin'), bytes: entry.bytes + 250 * 1024 * 1024 }
    if (entry.ino === 1006) return { ...entry, bytes: entry.bytes + 1024 }
    return entry
  })
  round2.push({ dir: 'move', path: path.join(moveDir, 'brand-new.bin'), bytes: 2048, ino: 9500 })
  const snap2 = writeSnap('snap2.sqlite', round2, t0 + 5000)
  const r2 = await compareIndexedSnapshot({ snapshot: snap2, root, database, excluded: [excludedFile] })
  assert.equal(r2.baseline, false); assert.equal(r2.files, 407)

  const db = openMonitorDatabase(database, { readOnly: true })
  try {
    const fileKeys = db.prepare('SELECT key,bytes FROM files').all()
    assert.equal(fileKeys.length, 406) // 404 remaining items + 1 deduped hardlink key + 1 brand-new; excludedFile omitted
    assert.equal(fileKeys.some(row => row.bytes === 999999), false)
    assert.equal(fileKeys.some(row => row.key.includes(':1000:')), false) // deleted item-0 removed from files
    const movedRow = db.prepare("SELECT folder,name,bytes FROM files WHERE key LIKE '%:1005:%'").get()
    assert.equal(movedRow.name, 'moved-5.bin'); assert.equal(movedRow.bytes, 105 + 250 * 1024 * 1024)
    const report = require('./disk-monitor-store').monitorReport(db, { minimumMb: 200 }, t0 + 6000)
    assert.equal(report.groups.length, 1); assert.equal(report.groups[0].path, moveDir)
    assert.equal(report.groups[0].added, 250 * 1024 * 1024 + 2048)
    assert.equal(report.removed, 100)
  } finally { db.close() }
})
