const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { MB, openMonitorDatabase, beginSnapshot, finishSnapshot, monitorReport, monitorDetails, monitorEvidence } = require('./disk-monitor-store')
const { scanMonitor } = require('./disk-monitor-scan')
const storage = require('./file-storage-state')

async function fixture(t) {
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'tv-monitor-window-'))
  assert.equal(path.dirname(folder), path.resolve(os.tmpdir()))
  t.after(() => fs.rm(folder, { recursive: true, force: true }))
  const root = path.join(folder, 'disk'), database = path.join(folder, 'data.sqlite')
  await fs.mkdir(root)
  const snapshot = (at, files) => {
    const db = openMonitorDatabase(database)
    try { const put = beginSnapshot(db); for (const [name, bytes] of files) put(path.join(root, name), bytes, name)
      return finishSnapshot(db, { root, rootIdentity: 'fixture', at }) }
    finally { db.close() }
  }
  const read = (input, now, detail = false) => {
    const db = openMonitorDatabase(database, { readOnly: true })
    try { return detail ? monitorDetails(db, input, now) : monitorReport(db, input, now) } finally { db?.close() }
  }
  return { folder, root, database, snapshot, read }
}

test('Today exposes midnight-to-query range even before the first record', async t => {
  const f = await fixture(t), now = new Date(2026, 9, 14, 13).getTime()
  const result = f.read({ period: 1 }, now)
  assert.equal(result.recorded, false)
  assert.equal(result.filterFromAt, new Date(2026, 9, 14).getTime())
  assert.equal(result.filterToAt, now)
})

test('A comparison crossing midnight keeps its actual start and future checks do not enter today', async t => {
  const f = await fixture(t), midnight = new Date(2026, 9, 14).getTime(), now = midnight + 13 * 3600000
  f.snapshot(midnight - 600000, [])
  f.snapshot(midnight + 8 * 3600000, [['Downloads/a.zip', 2 * MB]])
  f.snapshot(now + 3600000, [['Downloads/a.zip', 2 * MB], ['Downloads/future.zip', 7 * MB]])
  const result = f.read({ period: 1, minimumMb: 0 }, now)
  assert.equal(result.filterFromAt, midnight); assert.equal(result.filterToAt, now)
  assert.equal(result.added, 2 * MB)
  assert.equal(result.groups[0].fromAt, midnight - 600000)
  const detail = f.read({ period: 1, minimumMb: 0, groupPath: path.join(f.root, 'Downloads') }, now, true)
  assert.equal(detail.total, 1); assert.equal(detail.items[0].name, 'a.zip')
})

test('One-pass group and detail pagination retain counts, including an empty page beyond the end', async t => {
  const f = await fixture(t), now = Date.now()
  f.snapshot(now - 2000, [])
  f.snapshot(now - 1000, Array.from({ length: 70 }, (_, i) => ['folder-' + i + '/file.zip', MB]))
  for (const [offset, length] of [[0, 50], [50, 20], [100, 0]]) {
    const r = f.read({ period: 1, minimumMb: 0, offset }, now)
    assert.equal(r.totalGroups, 70); assert.equal(r.groups.length, length)
  }
  const detail = f.read({ period: 1, minimumMb: 0, groupPath: path.join(f.root, 'folder-0'), offset: 30 }, now, true)
  assert.equal(detail.total, 1); assert.deepEqual(detail.items, [])
})

test('Inline verification evidence matches the separate query across periods and empty pages', async t => {
  const f = await fixture(t), midnight = new Date(2026, 9, 14).getTime(), now = midnight + 13 * 3600000
  f.snapshot(midnight - 600000, [])
  f.snapshot(midnight + 100000, Array.from({ length: 70 }, (_, i) => [`folder-${i}/cross.tmp`, MB]))
  f.snapshot(midnight + 200000, Array.from({ length: 140 }, (_, i) => [`folder-${i % 70}/${i < 70 ? 'cross' : 'today'}.tmp`, MB]))
  const db = openMonitorDatabase(f.database, { readOnly: true })
  try {
    for (const input of [{ period: 0, minimumMb: 0 }, { period: 1, minimumMb: 0 }, { period: 7, minimumMb: 0, offset: 50 },
      { period: 30, minimumMb: 0, offset: 1000 }, { period: 1, minimumMb: 100 }]) {
      const result = monitorReport(db, input, now, { includeEvidence: true }), normal = monitorReport(db, input, now)
      assert.deepEqual({ ...result }, normal)
      assert.equal(Object.keys(result).includes('verificationEvidence'), false)
      assert.deepEqual(result.verificationEvidence, monitorEvidence(db, input, result.groups, now).map(row => ({ ...row })))
    }
  } finally { db.close() }
})

test('Details keep root files separate from folder contents across time filters', async t => {
  const f = await fixture(t), now = new Date(2026, 9, 14, 13).getTime()
  f.snapshot(now - 3000, [])
  f.snapshot(now - 1000, [['root.bin', 2 * MB], ['folder/a.bin', 3 * MB]])
  for (const period of [0, 1, 7, 30]) {
    const rootFile = f.read({ period, minimumMb: 0, groupPath: path.join(f.root, 'root.bin') }, now, true)
    const folder = f.read({ period, minimumMb: 0, groupPath: path.join(f.root, 'folder') }, now, true)
    assert.equal(rootFile.total, 1); assert.deepEqual(rootFile.items.map(row => row.path), [path.join(f.root, 'root.bin')])
    assert.equal(folder.total, 1); assert.deepEqual(folder.items.map(row => row.path), [path.join(f.root, 'folder/a.bin')])
    const missing = f.read({ period, minimumMb: 0, groupPath: path.join(f.root, 'missing'), offset: 30 }, now, true)
    assert.equal(missing.total, 0); assert.deepEqual(missing.items, [])
  }
})

test('Cross-directory batches check every path freshly, stay bounded and drain after a blocked final directory', { skip: process.platform !== 'win32' }, async t => {
  const f = await fixture(t)
  for (let i = 0; i < 140; i++) await fs.writeFile(path.join(f.root, 'file-' + i), 'fixture')
  await fs.mkdir(path.join(f.root, 'blocked'))
  const observed = [], nativeReader = storage.readWindowsPathStates
  const io = { ...fs, lstat: async (...args) => {
    if (path.basename(args[0]) === 'blocked') throw Object.assign(Error('isolated denial'), { code: 'EACCES' })
    return fs.lstat(...args)
  }, readdir: async (...args) => {
    const entries = await fs.readdir(...args)
    return entries.sort((a, b) => (a.name === 'blocked' ? -1 : b.name === 'blocked' ? 1 : a.name.localeCompare(b.name)))
  }, readFile: async () => assert.fail('No file bodies may be read') }
  const reader = async targets => {
    assert.ok(targets.length > 0 && targets.length <= 128)
    observed.push(...targets)
    return nativeReader(targets)
  }
  const result = await scanMonitor({ root: f.root, database: f.database, io, readStates: reader })
  assert.equal(result.files, 140); assert.equal(result.unreadable, 1)
  assert.equal(new Set(observed).size, 141)
  const previous = f.read({}, Date.now()).at, controller = new AbortController()
  await assert.rejects(scanMonitor({ root: f.root, database: f.database, signal: controller.signal,
    readStates: async targets => { const rows = await reader(targets); controller.abort(); return rows } }), /已停止/)
  assert.equal(f.read({}, Date.now()).at, previous)
})

test('The primary monitor view defaults to today and removes the last-check option', async () => {
  const source = await fs.readFile(path.join(__dirname, '../src/views/DiskMonitorView.vue'), 'utf8')
  assert.match(source, /period = ref\(1\)/)
  assert.doesNotMatch(source, /label="最近一次"/)
  assert.match(source, /筛选范围/); assert.match(source, /实际检查/)
  assert.ok(source.includes('日期待确认') && source.includes('跨过所选起点'))
})
