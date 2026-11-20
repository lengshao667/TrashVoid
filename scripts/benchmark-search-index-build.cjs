const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { indexWriter } = require('../electron/unified-index-store')
const { openAnalysis, analysisWriter, analysisPage } = require('../electron/indexed-analysis-store')

async function main() {
  const count = Number(process.argv[2] || 300000)
  if (!Number.isSafeInteger(count) || count < 2000 || count > 2000000 || count % 2000) throw Error('样本数须为 2000 到 2000000 之间的 2000 的倍数。')
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'tv-search-build-benchmark-'))
  try {
    const root = path.join(base, 'fixture'), snapshot = path.join(base, 'snapshot-11111111-1111-1111-1111-111111111111.sqlite')
    const stat = { size: 4096n, dev: 2n, ino: 1n, nlink: 1n, mtimeNs: 1n, ctimeNs: 1n, birthtimeNs: 1n }
    const source = indexWriter(snapshot), folder = source.directory(root, stat)
    source.file(path.join(root, 'sample.tmp'), stat, folder); source.finish({ root, files: 1, partial: false })
    const runs = [], pages = new Map()
    for (const mode of ['baseline', 'deferred', 'covering', 'production', 'production', 'covering', 'deferred', 'baseline']) {
      const filename = path.join(base, `run-${runs.length}.sqlite`), started = performance.now()
      if (mode === 'production') {
        const writer = analysisWriter(filename, 'search'); writer.scope(1, { filename: snapshot, root })
        for (let i = 0; i < count; i++) writer.add(1, 1, i % 10000)
        writer.finish()
      } else {
        const db = openAnalysis(filename, { create: true, kind: 'search' })
        try {
          if (mode === 'baseline') db.exec('CREATE INDEX result_size ON refs(bytes,id)')
          else db.exec('DROP INDEX search_order_desc; DROP INDEX search_order_asc')
          db.exec('BEGIN')
          db.prepare('INSERT INTO scopes VALUES(?,?,?)').run(1, snapshot, root)
          const add = db.prepare("INSERT INTO refs(scope,file,bytes,type,payload,grouping) VALUES(1,1,?,'file',NULL,NULL)")
          for (let i = 0; i < count; i++) { add.run(i % 10000); if ((i + 1) % 2000 === 0) db.exec('COMMIT; BEGIN') }
          db.exec('COMMIT')
          if (mode !== 'baseline') {
            const tail = mode === 'covering' ? ',type' : ''
            db.exec(`CREATE INDEX result_size ON refs(bytes,id); CREATE INDEX search_order_desc ON refs((bytes IS NULL),bytes DESC,id${tail}); CREATE INDEX search_order_asc ON refs((bytes IS NULL),bytes ASC,id${tail})`)
          }
        } finally { db.close() }
      }
      const elapsedMs = Math.round(performance.now() - started), sizeBytes = (await fs.stat(filename)).size
      const db = openAnalysis(filename, { readOnly: false })
      try {
        db.exec('BEGIN'); const add = db.prepare("INSERT INTO refs(scope,file,bytes,type,payload,grouping) VALUES(NULL,NULL,?,'software',?,NULL)")
        for (let i = 0; i < 100; i++) add.run(i % 5 ? i * 100 : null, JSON.stringify({ id: `app-${i}`, kind: 'software' }))
        db.exec('COMMIT')
        const summary = db.prepare('SELECT count(*) AS n,sum(bytes) AS bytes FROM refs WHERE type=?').get('file')
        const remainder = count % 10000
        assert.equal(summary.n, count); assert.equal(summary.bytes, Math.floor(count / 10000) * 49995000 + remainder * (remainder - 1) / 2)
      } finally { db.close() }
      for (const kind of ['all', 'file', 'software']) for (const ascending of [false, true]) {
        const total = kind === 'all' ? count + 100 : kind === 'file' ? count : 100
        for (const offset of [0, Math.floor(total / 2), Math.max(0, total - 50)]) {
          const key = JSON.stringify([kind, ascending, offset]), page = analysisPage(filename, { kind, ascending, offset, limit: 50 })
          assert.equal(page.total, total)
          if (pages.has(key)) assert.deepEqual(page, pages.get(key)); else pages.set(key, page)
        }
      }
      runs.push({ mode, elapsedMs, sizeBytes })
    }
    console.log(JSON.stringify({ syntheticOnly: true, warmFilesystemCache: true, fileRecords: count, softwareRecords: 100, runs, exactPagesMatch: true, passed: true }))
  } finally {
    assert.equal(path.dirname(base), os.tmpdir()); assert.ok(path.basename(base).startsWith('tv-search-build-benchmark-'))
    await fs.rm(base, { recursive: true, force: true })
  }
}
main().catch(error => { console.error(error); process.exitCode = 1 })
