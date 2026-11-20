const fs = require('node:fs/promises'), os = require('node:os'), path = require('node:path')
const assert = require('node:assert/strict'), { createHash } = require('node:crypto')
const { analysisWriter, openAnalysis } = require('../electron/indexed-analysis-store')
async function main() {
  const count = Number(process.argv[2] || 200077)
  if (!Number.isSafeInteger(count) || count < 1000 || count > 1000000) throw Error('Invalid sample count')
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'tv-search-write-batch-'))
  try {
    let digest; const runs = []
    for (const mode of ['single', 'batch', 'batch', 'single']) {
      const filename = path.join(base, `analysis-${runs.length}.sqlite`), started = performance.now()
      let indexStarted
      if (mode === 'batch') {
        const writer = analysisWriter(filename, 'search')
        for (let i = 0; i < count; i++) writer.add(1, i + 1, i % 11 ? i % 1000 : null)
        indexStarted = performance.now(); writer.finish()
      } else {
        const db = openAnalysis(filename, { create: true, kind: 'search', deferSearchIndexes: true })
        try {
          const single = db.prepare('INSERT INTO refs(scope,file,bytes,type,payload,grouping) VALUES(?,?,?,?,?,?)')
          db.exec('BEGIN')
          for (let i = 0; i < count; i++) {
            single.run(1, i + 1, i % 11 ? i % 1000 : null, 'file', null, null)
            if ((i + 1) % 2000 === 0) db.exec('COMMIT; BEGIN')
          }
          indexStarted = performance.now()
          db.exec('CREATE INDEX search_order_desc ON refs((bytes IS NULL),bytes DESC,id,type); CREATE INDEX search_order_asc ON refs((bytes IS NULL),bytes ASC,id,type); COMMIT')
        } finally { db.close() }
      }
      const elapsedMs = Math.round(performance.now() - started), indexMs = Math.round(performance.now() - indexStarted)
      const db = openAnalysis(filename)
      try {
        const hash = createHash('sha256'), rows = db.prepare('SELECT id,scope,file,bytes,type,payload,grouping FROM refs ORDER BY id')
        let seen = 0
        for (const row of rows.iterate()) { hash.update(JSON.stringify(row)); seen++ }
        const value = hash.digest('hex'); digest ||= value; assert.equal(value, digest); assert.equal(seen, count)
      } finally { db.close() }
      runs.push({ mode, elapsedMs, indexMs, writeMs: elapsedMs - indexMs })
    }
    console.log(JSON.stringify({ syntheticOnly: true, records: count, allRowsIdentical: true, runs }))
  } finally {
    assert.equal(path.dirname(base), os.tmpdir()); assert.ok(path.basename(base).startsWith('tv-search-write-batch-'))
    await fs.rm(base, { recursive: true, force: true })
  }
}
main().catch(error => { console.error(error); process.exitCode = 1 })
