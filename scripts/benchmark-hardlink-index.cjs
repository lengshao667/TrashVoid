const fs = require('node:fs/promises'), os = require('node:os'), path = require('node:path')
const assert = require('node:assert/strict'), { createHash } = require('node:crypto')
const { indexWriter, openIndex, indexReader } = require('../electron/unified-index-store')
async function main() {
  const count = Number(process.argv[2] || 500000)
  if (!Number.isSafeInteger(count) || count < 1000 || count > 1500000 || count % 10) throw Error('Count must be divisible by 10')
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'tv-hardlink-index-')), root = path.join(base, 'fixture'), original = path.join(base, 'original.sqlite')
  try {
    const stat = { size: 1n, dev: 12345n, ino: 1n, nlink: 1n, mtimeNs: 1n, ctimeNs: 1n, birthtimeNs: 1n }
    const writer = indexWriter(original), folder = writer.directory(root, stat), repeated = count / 10
    for (let i = 0; i < count; i++) {
      const ino = i < repeated * 2 ? i % repeated + 2 : i + 2
      writer.file(path.join(root, `f-${i}.tmp`), { ...stat, ino: BigInt(ino) }, folder)
    }
    writer.finish({ root, files: count, partial: false })
    let expectedDigest; const runs = []
    for (const mode of ['baseline', 'covering', 'covering', 'baseline']) {
      const filename = path.join(base, `run-${runs.length}.sqlite`); await fs.copyFile(original, filename)
      const db = openIndex(filename, { readOnly: false }), start = performance.now()
      let indexMs, groupMs, updateMs, plan, usedBytes
      try {
        db.exec('DROP INDEX file_identity')
        db.exec(`CREATE INDEX file_identity ON files(${mode === 'baseline' ? 'ino' : 'ino,dev'})`)
        indexMs = Math.round(performance.now() - start)
        plan = db.prepare('EXPLAIN QUERY PLAN SELECT dev,ino,count(*) FROM files GROUP BY dev,ino HAVING count(*)>1').all().map(row => row.detail)
        let time = performance.now()
        db.exec('CREATE TEMP TABLE dup_links AS SELECT dev,ino,count(*) AS total FROM files GROUP BY dev,ino HAVING count(*)>1; CREATE INDEX dup_links_key ON dup_links(dev,ino)')
        groupMs = Math.round(performance.now() - time); time = performance.now()
        db.exec('BEGIN; UPDATE files SET links=d.total FROM dup_links AS d WHERE files.dev=d.dev AND files.ino=d.ino; COMMIT')
        updateMs = Math.round(performance.now() - time)
        const summary = db.prepare('SELECT count(*) AS n,sum(links) AS links,sum(links=2) AS pairs FROM files').get()
        assert.equal(summary.n, count); assert.equal(summary.links, count + repeated * 2); assert.equal(summary.pairs, repeated * 2)
        usedBytes = (db.prepare('PRAGMA page_count').get().page_count - db.prepare('PRAGMA freelist_count').get().freelist_count) * db.prepare('PRAGMA page_size').get().page_size
        const hash = createHash('sha256')
        for (const row of db.prepare('SELECT id,dev,hex(ino) AS ino,links FROM files ORDER BY id').iterate()) hash.update(JSON.stringify(row))
        const digest = hash.digest('hex'); expectedDigest ||= digest; assert.equal(digest, expectedDigest)
      } finally { db.close() }
      const reader = indexReader(filename)
      try { assert.equal(reader.filesByIdentity(2n).length, 2); assert.equal(reader.filesByIdentity(BigInt(count + 10)).length, 0) } finally { reader.close() }
      runs.push({ mode, indexMs, groupMs, updateMs, totalMs: indexMs + groupMs + updateMs, bytes: (await fs.stat(filename)).size, usedBytes, plan })
    }
    console.log(JSON.stringify({ syntheticOnly: true, records: count, hardlinkedNames: count / 5, allRecordsIdentical: true, runs }))
  } finally {
    assert.equal(path.dirname(base), os.tmpdir()); assert.ok(path.basename(base).startsWith('tv-hardlink-index-'))
    await fs.rm(base, { recursive: true, force: true })
  }
}
main().catch(error => { console.error(error); process.exitCode = 1 })
