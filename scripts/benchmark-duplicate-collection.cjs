const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { pathToFileURL } = require('node:url')
const { createHash } = require('node:crypto')
const { indexWriter, indexReader } = require('../electron/unified-index-store')
const { analysisWriter, openAnalysis } = require('../electron/indexed-analysis-store')

async function main() {
  const count = Number(process.argv[2] || 200000)
  if (!Number.isSafeInteger(count) || count < 1000 || count > 2000000 || count % 200) throw Error('样本数须为 1000 至 2000000 之间的 200 的倍数。')
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'tv-duplicate-benchmark-'))
  let writer, reader
  try {
    const root = path.join(base, 'fixture'), source = path.join(base, '扫描 # % snapshot.sqlite')
    writer = indexWriter(source)
    const stat = { size: 4096n, dev: 2n, ino: 1n, nlink: 1n, mtimeNs: 1n, ctimeNs: 1n, birthtimeNs: 1n }
    const parent = writer.directory(root, stat)
    let folder
    for (let i = 0; i < count; i++) {
      if (i % 100 === 0) folder = writer.directory(path.join(root, `folder-${i / 100}`), stat, parent)
      writer.file(path.join(root, `folder-${Math.floor(i / 100)}`, `file-${i}.tmp`), { ...stat, size: BigInt(4096 + i % 100), ino: BigInt(i + 2) }, folder)
    }
    writer.finish({ root, files: count, partial: false }); writer = null
    const originalHash = createHash('sha256').update(await fs.readFile(source)).digest('hex')
    reader = indexReader(source)
    const runs = []; let expectedDigest
    const modes = count > 200000 ? ['single', 'worker', 'worker', 'single'] : ['single', 'batch', 'sql', 'worker', 'worker', 'sql', 'batch', 'single', 'single', 'worker', 'sql', 'batch']
    for (const mode of modes) {
      const filename = path.join(base, `${runs.length}.sqlite`), started = performance.now()
      if (mode === 'single') {
        const out = analysisWriter(filename, 'duplicates'); out.scope(1, { root, filename: source })
        for (const row of reader.references(root)) out.add(1, row.id, row.bytes, 'candidate')
        out.finish()
      } else if (mode === 'worker') {
        const result = await require('../electron/indexed-duplicates').prepareDuplicateRecords(filename, 'collect', null, 0, [{ target: root, snapshot: { root, filename: source } }])
        assert.equal(result.checked, count)
      } else if (mode === 'batch') {
        const db = openAnalysis(filename, { create: true, kind: 'duplicates' })
        const add = db.prepare('INSERT INTO refs(scope,file,bytes,type,payload,grouping) VALUES ' + Array(200).fill('(?,?,?,?,?,?)').join(','))
        const pending = []; let added = 0
        db.exec('BEGIN'); db.prepare('INSERT INTO scopes VALUES(?,?,?)').run(1, source, root)
        for (const row of reader.references(root)) {
          pending.push(1, row.id, row.bytes, 'candidate', null, null)
          if (pending.length === 1200) { add.run(...pending); pending.length = 0 }
          if (++added % 2000 === 0) db.exec('COMMIT; BEGIN')
        }
        assert.equal(pending.length, 0); db.exec('COMMIT'); db.close()
      } else {
        const db = openAnalysis(filename, { create: true, kind: 'duplicates' })
        const uri = pathToFileURL(source); uri.searchParams.set('mode', 'ro')
        db.prepare('ATTACH DATABASE ? AS original').run(uri.href)
        assert.throws(() => db.exec('CREATE TABLE original.must_remain_readonly(id INTEGER)'), /readonly|read.only/i)
        db.exec('BEGIN'); db.prepare('INSERT INTO scopes VALUES(?,?,?)').run(1, source, root)
        db.prepare("INSERT INTO refs(scope,file,bytes,type,payload,grouping) SELECT 1,f.id,f.bytes,'candidate',NULL,NULL FROM original.files f JOIN original.folders d ON d.id=f.folder WHERE d.path=? OR (d.path>=? AND d.path<?) ORDER BY f.id")
          .run(root, root + path.sep, root + String.fromCharCode(path.sep.charCodeAt(0) + 1))
        db.exec('COMMIT; DETACH DATABASE original'); db.close()
      }
      const elapsedMs = Math.round(performance.now() - started)
      const db = openAnalysis(filename)
      try {
        const row = db.prepare('SELECT count(*) AS n,sum(file) AS ids,sum(bytes) AS bytes FROM refs').get()
        assert.equal(row.n, count); assert.equal(row.ids, count * (count + 1) / 2)
        assert.equal(row.bytes, count * (4096 + 49.5))
        assert.equal(db.prepare('SELECT count(*) AS n FROM refs WHERE scope<>1 OR type<>? OR payload IS NOT NULL OR grouping IS NOT NULL').get('candidate').n, 0)
        const hash = createHash('sha256')
        for (const row of db.prepare('SELECT scope,file,bytes,type,payload,grouping FROM refs ORDER BY id').iterate()) hash.update(JSON.stringify(row) + '\n')
        const digest = hash.digest('hex'); expectedDigest ||= digest; assert.equal(digest, expectedDigest)
      } finally { db.close() }
      runs.push({ mode, elapsedMs })
    }
    assert.equal(createHash('sha256').update(await fs.readFile(source)).digest('hex'), originalHash)
    console.log(JSON.stringify({ count, syntheticOnly: true, warmFilesystemCache: true, sourceUnchanged: true, runs, passed: true }))
  } finally {
    reader?.close(); try { writer?.close() } catch {}
    assert.equal(path.dirname(base), os.tmpdir()); assert.ok(path.basename(base).startsWith('tv-duplicate-benchmark-'))
    await fs.rm(base, { recursive: true, force: true })
  }
}
main().catch(error => { console.error(error); process.exitCode = 1 })
