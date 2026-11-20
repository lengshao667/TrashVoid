const fs = require('node:fs/promises'), os = require('node:os'), path = require('node:path')
const assert = require('node:assert/strict')
const { indexWriter, openIndex, stamp } = require('../electron/unified-index-store')

async function main() {
  const count = Number(process.argv[2] || 200000)
  if (!Number.isSafeInteger(count) || count < 1000 || count > 1000000) throw Error('Invalid sample size')
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'tv-folder-measure-')), root = path.join(base, 'data'), filename = path.join(base, 'index.sqlite')
  let writer
  try {
    await fs.mkdir(root)
    const stat = await fs.lstat(root, { bigint: true })
    writer = indexWriter(filename)
    const rootId = writer.directory(root, stat), folders = []
    for (let i = 0; i < 20; i++) folders.push(writer.directory(path.join(root, `folder-${i}`), { ...stat, ino: BigInt(i + 1) }, rootId))
    for (let i = 0; i < count; i++) {
      const shared = i % 10 < 2, unknown = i % 101 === 0
      writer.file(path.join(root, `folder-${i % 20}`, `file-${i}`), { ...stat, size: BigInt(i % 1000), nlink: shared || unknown ? 2n : 1n,
        ino: unknown ? 0n : shared ? BigInt(Math.floor(i / 10) + 1) : BigInt(count + i + 1) }, folders[i % 20])
    }
    writer.finish({ root, rootIdentity: stamp(stat), partial: false }); writer = null
    const db = openIndex(filename), scope = '(d.path=? OR (d.path>=? AND d.path<?))', rootEnd = root + String.fromCharCode(path.sep.charCodeAt(0) + 1)
    const original = `SELECT sum(bytes) AS bytes,sum(files) AS files FROM (SELECT max(f.bytes) AS bytes,count(*) AS files FROM files f JOIN folders d ON d.id=f.folder WHERE ${scope} GROUP BY f.dev,f.ino,CASE WHEN f.links>1 AND f.ino!=zeroblob(8) AND f.ino!='0' THEN 0 ELSE f.id END)`
    const separate = `SELECT sum(bytes) AS bytes,sum(files) AS files FROM (
      SELECT sum(f.bytes) AS bytes,count(*) AS files FROM files f JOIN folders d ON d.id=f.folder WHERE ${scope} AND (f.links<=1 OR f.ino=zeroblob(8) OR f.ino='0')
      UNION ALL SELECT sum(bytes),sum(files) FROM (SELECT max(f.bytes) AS bytes,count(*) AS files FROM files f JOIN folders d ON d.id=f.folder WHERE ${scope} AND f.links>1 AND f.ino!=zeroblob(8) AND f.ino!='0' GROUP BY f.dev,f.ino))`
    try {
      const statements = { original: db.prepare(original), separate: db.prepare(separate) }, params = [root, root + path.sep, rootEnd], runs = []; let expected
      for (const mode of ['original', 'separate', 'separate', 'original', 'original', 'separate']) {
        const start = performance.now(), row = statements[mode].get(...(mode === 'original' ? params : [...params, ...params]))
        const elapsedMs = Math.round(performance.now() - start); expected ||= row
        assert.deepEqual(row, expected); assert.equal(row.files, count)
        runs.push({ mode, elapsedMs })
      }
      console.log(JSON.stringify({ syntheticOnly: true, records: count, allResultsIdentical: true, runs }))
    } finally { db.close() }
  } finally {
    try { writer?.close() } catch {}
    assert.equal(path.dirname(base), os.tmpdir()); assert.ok(path.basename(base).startsWith('tv-folder-measure-'))
    await fs.rm(base, { recursive: true, force: true })
  }
}
main().catch(error => { console.error(error); process.exitCode = 1 })
