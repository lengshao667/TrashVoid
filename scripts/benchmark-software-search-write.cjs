const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { analysisWriter, openAnalysis } = require('../electron/indexed-analysis-store')
const { createFileReadSession } = require('../electron/file-read-session')

async function main() {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'tv-software-write-'))
  const items = Array.from({ length: 10000 }, (_, i) => ({ id: `app-${i}`, kind: 'software', name: `Example ${i}`, bytes: i }))
  const runs = []
  try {
    for (const mode of ['main', 'worker', 'worker', 'main']) {
      const filename = path.join(base, `result-${runs.length}.sqlite`)
      analysisWriter(filename, 'search').finish()
      let gap = 0, last = performance.now()
      const timer = setInterval(() => { const now = performance.now(); gap = Math.max(gap, now - last); last = now }, 5)
      let session
      try {
        await new Promise(resolve => setTimeout(resolve, 20))
        const started = performance.now()
        if (mode === 'main') {
          const db = openAnalysis(filename, { readOnly: false })
          try {
            db.exec('BEGIN')
            const add = db.prepare('INSERT INTO refs(scope,file,bytes,type,payload,grouping) VALUES(NULL,NULL,?,?,?,NULL)')
            for (const item of items) add.run(item.bytes, 'software', JSON.stringify(item))
            db.exec('COMMIT')
          } finally { db.close() }
        } else {
          session = createFileReadSession({ analysisFilename: filename }, { timeoutMs: 0 })
          assert.equal(await session.request('analysis-add-software', { items }), items.length)
        }
        const elapsedMs = Math.round(performance.now() - started)
        await new Promise(resolve => setTimeout(resolve, 20))
        const db = openAnalysis(filename)
        try {
          const summary = db.prepare("SELECT count(*) AS n,sum(bytes) AS bytes FROM refs WHERE type='software'").get()
          assert.equal(summary.n, items.length); assert.equal(summary.bytes, 49995000)
        } finally { db.close() }
        runs.push({ mode, elapsedMs, worstTimerGapMs: Math.round(gap) })
      } finally { clearInterval(timer); await session?.dispose() }
    }
    console.log(JSON.stringify({ syntheticOnly: true, records: items.length, exactCountsAndBytes: true, runs }))
  } finally {
    assert.equal(path.dirname(base), os.tmpdir()); assert.ok(path.basename(base).startsWith('tv-software-write-'))
    await fs.rm(base, { recursive: true, force: true })
  }
}
main().catch(error => { console.error(error); process.exitCode = 1 })
