const fs = require('node:fs/promises'), os = require('node:os'), path = require('node:path')
const assert = require('node:assert/strict'), { createHash } = require('node:crypto')
const { openAnalysis } = require('../electron/indexed-analysis-store')

async function main() {
  const count = Number(process.argv[2] || 100077)
  if (!Number.isSafeInteger(count) || count < 1000 || count > 1000000) throw Error('Invalid sample size')
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'tv-cleanup-batch-'))
  try {
    let digest; const runs = []
    for (const size of [1, 50, 100, 150, 150, 100, 50, 1]) {
      const filename = path.join(base, `analysis-${runs.length}.sqlite`), started = performance.now()
      const db = openAnalysis(filename, { create: true, kind: 'cleanup', deferResultSizeIndex: true })
      try {
        const single = db.prepare('INSERT INTO refs(scope,file,bytes,type,payload,grouping) VALUES(?,?,?,?,?,?)')
        const batch = size > 1 ? db.prepare('INSERT INTO refs(scope,file,bytes,type,payload,grouping) VALUES ' + Array(size).fill('(?,?,?,?,?,?)').join(',')) : null
        const pending = []
        const flush = () => { if (size > 1 && pending.length === size * 6) batch.run(...pending); else for (let n = 0; n < pending.length; n += 6) single.run(...pending.slice(n, n + 6)); pending.length = 0 }
        db.exec('BEGIN')
        for (let i = 0; i < count; i++) {
          const group = i % 40, type = i % 5 ? 'safe' : 'caution'
          pending.push(1, i + 1, i % 10000, type, JSON.stringify(group), group + ':' + type)
          if (pending.length === size * 6) flush()
          if ((i + 1) % 2000 === 0) { flush(); db.exec('COMMIT; BEGIN') }
        }
        flush(); db.exec('COMMIT; CREATE INDEX result_size ON refs(bytes,id)')
      } finally { db.close() }
      const elapsedMs = Math.round(performance.now() - started), verify = openAnalysis(filename)
      try {
        assert.ok(verify.prepare("PRAGMA index_list('refs')").all().some(row => row.name === 'result_size'))
        const hash = createHash('sha256'); let rows = 0
        for (const row of verify.prepare('SELECT id,scope,file,bytes,type,payload,grouping FROM refs ORDER BY id').iterate()) { hash.update(JSON.stringify(row)); rows++ }
        const value = hash.digest('hex'); digest ||= value; assert.equal(value, digest); assert.equal(rows, count)
      } finally { verify.close() }
      runs.push({ batchSize: size, elapsedMs })
    }
    console.log(JSON.stringify({ syntheticOnly: true, records: count, identicalRowsAndIndex: true, runs }))
  } finally {
    assert.equal(path.dirname(base), os.tmpdir()); assert.ok(path.basename(base).startsWith('tv-cleanup-batch-'))
    await fs.rm(base, { recursive: true, force: true })
  }
}
main().catch(error => { console.error(error); process.exitCode = 1 })
