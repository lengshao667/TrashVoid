const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { inside, openMonitorDatabase, beginSnapshot, finishSnapshot, stateOf, monitorReport } = require('./disk-monitor-store')

async function database(t) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'tv-monitor-root-'))
  t.after(async () => { assert.equal(path.dirname(directory), os.tmpdir()); assert.ok(path.basename(directory).startsWith('tv-monitor-root-')); await fs.rm(directory, { recursive: true, force: true }) })
  return path.join(directory, 'history.sqlite')
}

test('Volume roots include their descendants while sibling folders and other volumes remain outside', () => {
  const root = path.parse(os.tmpdir()).root, folder = path.join(root, 'monitor-scope')
  assert.equal(inside(root, root), true)
  assert.equal(inside(path.join(root, 'Windows', 'protected'), root), true)
  assert.equal(inside(path.join(folder, 'nested'), folder), true)
  assert.equal(inside(folder + '-sibling', folder), false)
  if (process.platform === 'win32') {
    assert.equal(inside('c:\\Windows\\protected', 'C:\\'), true)
    assert.equal(inside('D:\\Data', 'C:\\'), false)
    assert.equal(inside('\\\\server\\share\\nested', '\\\\server\\share\\'), true)
    assert.equal(inside('\\\\server\\share-other\\nested', '\\\\server\\share\\'), false)
  }
})

test('A healthy volume-root baseline with unreadable locations remains readable and accepts the next comparison', async t => {
  const filename = await database(t), root = path.parse(os.tmpdir()).root, at = Date.now() - 30000
  const blocked = path.join(root, 'monitor-protected'), target = path.join(root, 'monitor-root-fixture.bin')
  let db = openMonitorDatabase(filename)
  try {
    let put = beginSnapshot(db); put(target, 100, 'known-root-file')
    finishSnapshot(db, { root, rootIdentity: 'fixture', at, uncertain: [blocked] })
    assert.equal(db.prepare('PRAGMA quick_check').get().quick_check, 'ok')
    assert.equal(stateOf(db).uncertain.length, 1)
    assert.equal(monitorReport(db, { period: 1, minimumMb: 0 }).baseline, true)
    db.close(); db = openMonitorDatabase(filename)
    put = beginSnapshot(db); put(target, 150, 'known-root-file')
    finishSnapshot(db, { root, rootIdentity: 'fixture', at: at + 10000, uncertain: [blocked] })
  } finally { db.close() }
  db = openMonitorDatabase(filename, { readOnly: true })
  try { const report = monitorReport(db, { period: 0, minimumMb: 0 }); assert.equal(report.baseline, false); assert.equal(report.added, 50); assert.equal(report.unreadable, 1) }
  finally { db.close() }
})

test('Invalid next-snapshot state is rejected before committing a baseline that the reader would reject', async t => {
  const filename = await database(t), root = path.join(path.parse(os.tmpdir()).root, 'monitor-scope'), at = Date.now() - 10000
  let db = openMonitorDatabase(filename)
  try { beginSnapshot(db); finishSnapshot(db, { root, rootIdentity: 'fixture', at }) } finally { db.close() }
  for (const change of [{ uncertain: [root + '-sibling'] }, { uncertain: Array(2001).fill(root) }, { at: NaN }, { rootIdentity: 4 }]) {
    db = openMonitorDatabase(filename)
    try {
      beginSnapshot(db)
      assert.throws(() => finishSnapshot(db, { root, rootIdentity: 'fixture', at: at + 5000, ...change }), /记录|位置/)
      db.exec('ROLLBACK')
      assert.equal(stateOf(db).at, at); assert.equal(db.prepare('SELECT count(*) AS n FROM checks').get().n, 1)
    } finally { db.close() }
  }
})
