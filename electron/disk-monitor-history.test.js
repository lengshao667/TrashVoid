const test = require('node:test')
const assert = require('node:assert/strict')
const path = require('node:path')
const { openMonitorDatabase, beginSnapshot, finishSnapshot, monitorReport } = require('./disk-monitor-store')
test('usage chart returns recorded timestamps, missing values and bounded history without changing records', () => {
  const db = openMonitorDatabase(':memory:')
  const root = path.resolve('build/codex-history-fixture'), now = new Date(2026, 10, 16, 12).getTime()
  try {
    for (const [i, usedBytes] of [70 * 1024 ** 3, null, 72 * 1024 ** 3].entries()) {
      beginSnapshot(db)(path.join(root, 'file.bin'), 100 + i, 'fixture-file')
      finishSnapshot(db, { root, rootIdentity: 'fixture', at: now - [25, 2, 1][i] * 3600000, usedBytes })
      db.exec('DROP TABLE next_files; DROP TABLE IF EXISTS matches;')
    }
    const result = monitorReport(db, { period: 1, minimumMb: 0 }, now)
    assert.deepEqual(result.history.map(p => p.usedBytes), [70 * 1024 ** 3, null, 72 * 1024 ** 3])
    assert.deepEqual(result.history.map(p => p.at), [25, 2, 1].map(h => now - h * 3600000))
    assert.equal(result.historyTruncated, false)
    assert.equal(result.usedDelta, 2 * 1024 ** 3)
    const insert = db.prepare('INSERT INTO checks(from_at,at,used_before,used_after,unreadable) VALUES(?,?,?,?,0)')
    for (let i = 0; i < 520; i++) insert.run(now-600000, now-600000+i*1000, null, i)
    const before = db.prepare('SELECT count(*) n FROM checks').get().n
    const limited = monitorReport(db, { period: 7, minimumMb: 0 }, now)
    assert.equal(limited.history.length, 512)
    assert.equal(limited.historyTruncated, true)
    assert.equal(limited.history.at(-1).usedBytes, 519)
    assert.equal(limited.history[0].usedBytes, 8)
    assert.equal(db.prepare('SELECT count(*) n FROM checks').get().n, before)
  } finally { db.close() }
})
