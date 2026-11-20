const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { indexWriter } = require('../electron/unified-index-store')
const { analysisWriter, openAnalysis, analysisPage } = require('../electron/indexed-analysis-store')
const { createFileReadSession } = require('../electron/file-read-session')

async function main() {
  const count = Number(process.argv[2] || 1000000)
  if (!Number.isSafeInteger(count) || count < 1000 || count > 2000000 || count % 100) throw Error('样本数须为 1000 到 2000000 的 100 的倍数。')
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'tv-search-page-benchmark-'))
  let session
  try {
    const root = path.join(base, 'fixture'), snapshot = path.join(base, 'snapshot-11111111-1111-1111-1111-111111111111.sqlite'), filename = path.join(base, 'analysis.sqlite')
    const stat = { size: 4096n, dev: 2n, ino: 1n, nlink: 1n, mtimeNs: 1n, ctimeNs: 1n, birthtimeNs: 1n }
    const writer = indexWriter(snapshot), folder = writer.directory(root, stat)
    writer.file(path.join(root, 'sample.tmp'), stat, folder); writer.finish({ root, files: 1, partial: false })
    const analysis = analysisWriter(filename, 'search'); analysis.scope(1, { filename: snapshot, root }); analysis.finish()
    function populate(db) {
      db.exec('BEGIN')
      db.prepare(`WITH RECURSIVE seq(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM seq WHERE i<?)
        INSERT INTO refs(scope,file,bytes,type,payload,grouping)
        SELECT CASE WHEN i%10=0 THEN NULL ELSE 1 END,CASE WHEN i%10=0 THEN NULL ELSE 1 END,
          CASE WHEN i%100=0 THEN NULL ELSE i%10000 END,
          CASE WHEN i%10=0 THEN 'software' ELSE 'file' END,
          CASE WHEN i%10=0 THEN '{"id":' || i || '}' ELSE NULL END,NULL FROM seq`).run(count)
      db.exec('COMMIT')
    }
    const db = openAnalysis(filename, { readOnly: false }), insertStarted = performance.now()
    try { populate(db) } finally { db.close() }
    const insertMs = Math.round(performance.now() - insertStarted), beforeBytes = (await fs.stat(filename)).size
    session = createFileReadSession({ analysisFilename: filename }, { timeoutMs: 0 })
    async function observe(load) {
      let last = performance.now(), worst = 0
      const timer = setInterval(() => { const now = performance.now(); worst = Math.max(worst, now - last); last = now }, 10)
      try {
        await new Promise(resolve => setTimeout(resolve, 20))
        const started = performance.now(), page = await load(), elapsedMs = Math.round(performance.now() - started)
        await new Promise(resolve => setTimeout(resolve, 20))
        return { page, elapsedMs, worstTimerGapMs: Math.round(worst) }
      } finally { clearInterval(timer) }
    }
    const runs = [], baseline = new Map()
    for (const [kind, offset] of [['all', 0], ['all', count - 50], ['file', count * 0.9 - 50], ['software', count * 0.1 - 50]]) {
      const input = { kind, offset, limit: 50 }
      const result = await observe(() => analysisPage(filename, input))
      const background = await observe(() => session.request('analysis-page', input))
      const expected = kind === 'all' ? count : kind === 'file' ? count * 0.9 : count * 0.1
      assert.equal(result.page.total, expected); assert.equal(result.page.items.length, 50)
      assert.deepEqual(background.page, result.page)
      baseline.set(`${kind}:${offset}`, result.page)
      runs.push({ kind, offset, directMs: result.elapsedMs, directWorstTimerGapMs: result.worstTimerGapMs,
        backgroundMs: background.elapsedMs, backgroundWorstTimerGapMs: background.worstTimerGapMs })
    }
    const randomDeepRuns = []
    for (const [kind, total] of [['all', count], ['file', count * 0.9], ['software', count * 0.1]]) {
      const first = { kind, offset: 0, limit: 50 }, last = { ...first, offset: total - 50 }
      for (let run = 0; run < 3; run++) {
        await session.request('analysis-page', first)
        let started = performance.now(); const expected = analysisPage(filename, last), directMs = Math.round(performance.now() - started)
        started = performance.now(); const result = await session.request('analysis-page', last), backgroundMs = Math.round(performance.now() - started)
        assert.deepEqual(result, expected)
        randomDeepRuns.push({ kind, directMs, backgroundMs })
      }
    }
    const sequentialRuns = [], sequentialBaselines = []
    for (const [kind, total] of [['all', count], ['file', count * 0.9], ['software', count * 0.1]]) {
      const offset = Math.floor(total / 100) * 50, firstOptions = { kind, offset, limit: 50 }, nextOptions = { ...firstOptions, offset: offset + 50 }
      let started = performance.now(); const expectedFirst = analysisPage(filename, firstOptions), previousMs = Math.round(performance.now() - started)
      started = performance.now(); const expectedNext = analysisPage(filename, nextOptions), nextMs = Math.round(performance.now() - started)
      sequentialBaselines.push({ kind, nextMs, previousMs })
      await session.request('analysis-page', firstOptions)
      for (let run = 0; run < 3; run++) {
        started = performance.now(); const next = await session.request('analysis-page', nextOptions), nextMs = Math.round(performance.now() - started)
        started = performance.now(); const previous = await session.request('analysis-page', firstOptions), previousMs = Math.round(performance.now() - started)
        assert.deepEqual(next, expectedNext); assert.deepEqual(previous, expectedFirst)
        sequentialRuns.push({ kind, nextMs, previousMs })
      }
    }
    const indexed = openAnalysis(filename, { readOnly: false }), indexStart = performance.now()
    try { indexed.exec('CREATE INDEX experimental_type_desc ON refs(type,(bytes IS NULL),bytes DESC,id); CREATE INDEX experimental_type_asc ON refs(type,(bytes IS NULL),bytes ASC,id)') }
    finally { indexed.close() }
    const indexMs = Math.round(performance.now() - indexStart), afterBytes = (await fs.stat(filename)).size, indexedRuns = []
    for (const [kind, offset] of [['file', count * 0.9 - 50], ['software', count * 0.1 - 50]]) {
      const result = await observe(() => session.request('analysis-page', { kind, offset, limit: 50 }))
      assert.deepEqual(result.page, baseline.get(`${kind}:${offset}`))
      indexedRuns.push({ kind, elapsedMs: result.elapsedMs, worstTimerGapMs: result.worstTimerGapMs })
    }
    const covering = openAnalysis(filename, { readOnly: false }), coveringStart = performance.now()
    let coveringBytes, queryPlan
    try {
      covering.exec('DROP INDEX experimental_type_desc; DROP INDEX experimental_type_asc; DROP INDEX search_order_desc; DROP INDEX search_order_asc; CREATE INDEX search_order_desc ON refs((bytes IS NULL),bytes DESC,id,type); CREATE INDEX search_order_asc ON refs((bytes IS NULL),bytes ASC,id,type)')
      coveringBytes = (covering.prepare('PRAGMA page_count').get().page_count - covering.prepare('PRAGMA freelist_count').get().freelist_count) * covering.prepare('PRAGMA page_size').get().page_size
      queryPlan = covering.prepare('EXPLAIN QUERY PLAN SELECT * FROM refs WHERE type=? ORDER BY bytes IS NULL,bytes DESC,id LIMIT ? OFFSET ?').all('file', 50, count * 0.9 - 50).map(row => row.detail)
    } finally { covering.close() }
    const coveringMs = Math.round(performance.now() - coveringStart), coveringRuns = []
    for (const [kind, offset] of [['file', count * 0.9 - 50], ['software', count * 0.1 - 50]]) {
      const result = await observe(() => session.request('analysis-page', { kind, offset, limit: 50 }))
      assert.deepEqual(result.page, baseline.get(`${kind}:${offset}`))
      coveringRuns.push({ kind, elapsedMs: result.elapsedMs, worstTimerGapMs: result.worstTimerGapMs })
    }
    const alternative = path.join(base, 'alternative.sqlite'), alternativeWriter = analysisWriter(alternative, 'search')
    alternativeWriter.scope(1, { filename: snapshot, root }); alternativeWriter.finish()
    const alternativeDb = openAnalysis(alternative, { readOnly: false })
    let coveringInsertMs
    try {
      alternativeDb.exec('DROP INDEX search_order_desc; DROP INDEX search_order_asc; CREATE INDEX search_order_desc ON refs((bytes IS NULL),bytes DESC,id,type); CREATE INDEX search_order_asc ON refs((bytes IS NULL),bytes ASC,id,type)')
      const started = performance.now(); populate(alternativeDb); coveringInsertMs = Math.round(performance.now() - started)
    } finally { alternativeDb.close() }
    for (const [kind, offset] of [['all', 0], ['file', count * 0.9 - 50], ['software', count * 0.1 - 50]]) {
      assert.deepEqual(analysisPage(alternative, { kind, offset, limit: 50 }), baseline.get(`${kind}:${offset}`))
    }
    const alternativeBytes = (await fs.stat(alternative)).size
    const filesOnly = path.join(base, 'files-only.sqlite'), filesWriter = analysisWriter(filesOnly, 'search')
    filesWriter.scope(1, { filename: snapshot, root }); filesWriter.finish()
    const filesDb = openAnalysis(filesOnly, { readOnly: false })
    try {
      filesDb.exec('BEGIN')
      filesDb.prepare(`WITH RECURSIVE seq(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM seq WHERE i<?)
        INSERT INTO refs(scope,file,bytes,type,payload,grouping) SELECT 1,1,i%10000,'file',NULL,NULL FROM seq`).run(count)
      filesDb.exec('COMMIT')
    } finally { filesDb.close() }
    const fileSession = createFileReadSession({ analysisFilename: filesOnly }, { timeoutMs: 0 })
    let fileOnlyRuns
    try {
      const filter = await observe(() => fileSession.request('analysis-page', { kind: 'file', offset: count - 50, limit: 50 }))
      const all = await observe(() => fileSession.request('analysis-page', { kind: 'all', offset: count - 50, limit: 50 }))
      assert.deepEqual(filter.page, all.page)
      fileOnlyRuns = { filteredMs: filter.elapsedMs, fastPathMs: all.elapsedMs }
    } finally { await fileSession.dispose() }
    console.log(JSON.stringify({ syntheticOnly: true, warmFilesystemCache: true, records: count, insertMs, beforeBytes, runs, randomDeepRuns, sequentialBaselines, sequentialRuns,
      experimentalIndexes: { indexMs, addedBytes: afterBytes - beforeBytes, runs: indexedRuns },
      coveringIndexes: { coveringMs, usedBytes: coveringBytes, queryPlan, runs: coveringRuns, coveringInsertMs, alternativeBytes }, fileOnlyRuns, passed: true }))
  } finally {
    await session?.dispose()
    assert.equal(path.dirname(base), os.tmpdir()); assert.ok(path.basename(base).startsWith('tv-search-page-benchmark-'))
    await fs.rm(base, { recursive: true, force: true })
  }
}
main().catch(error => { console.error(error); process.exitCode = 1 })
