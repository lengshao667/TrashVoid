const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { setImmediate: yieldTurn } = require('node:timers/promises')
const { indexWriter, openIndex, stamp } = require('../electron/unified-index-store')

async function run() {
  const count = Number(process.env.TV_CAPACITY_BENCH_COUNT || 250000)
  const parent = path.resolve(process.env.TV_CAPACITY_BENCH_PARENT || os.tmpdir())
  if (!Number.isSafeInteger(count) || count < 1000 || count > 1000000 || path.parse(parent).root === parent) throw Error('Invalid isolated benchmark parameters')
  const parentStat = await fs.lstat(parent)
  if (!parentStat.isDirectory() || parentStat.isSymbolicLink()) throw Error('Benchmark parent must be an ordinary directory')
  const base = await fs.mkdtemp(path.join(parent, 'tv-capacity-builder-bench-'))
  const root = path.join(base, 'data'), folder = path.join(root, 'folder'), filename = path.join(base, 'index.sqlite')
  let writer
  try {
    await fs.mkdir(folder, { recursive: true })
    const rootStat = await fs.lstat(root, { bigint: true }), stat = await fs.lstat(folder, { bigint: true })
    writer = indexWriter(filename)
    const rootId = writer.directory(root, rootStat), folderId = writer.directory(folder, stat, rootId)
    for (let i = 0; i < count; i++) writer.file(path.join(folder, `item-${String(i).padStart(7, '0')}.tmp`),
      { ...stat, size: BigInt(i % 117), nlink: 1n, ino: BigInt(i + 2) }, folderId)
    writer.finish({ root, rootIdentity: stamp(rootStat), files: count, partial: false }); writer = null
    const samples = []
    for (const label of ['batched', 'cache16-4000', 'cache16-2000', 'cache16-1000']) {
      const db = openIndex(filename), times = [], interval = 10
      let previous = performance.now(), maxGap = 0, ticks = 0, peakRss = process.memoryUsage().rss
      const timer = setInterval(() => { const now = performance.now(); maxGap = Math.max(maxGap, now - previous); previous = now; ticks++; peakRss = Math.max(peakRss, process.memoryUsage().rss) }, interval)
      try {
        await new Promise(resolve => setTimeout(resolve, 20))
        const cacheKb = label.startsWith('cache16') ? 16384 : 4096
        db.exec(`PRAGMA temp_store=FILE; PRAGMA temp.cache_size=-${cacheKb}; PRAGMA temp.max_page_count=16384`)
        const started = performance.now()
        if (label === 'batched') {
          db.exec('CREATE TEMP TABLE capacity_order(sortBytes INTEGER NOT NULL,name TEXT NOT NULL,id INTEGER NOT NULL,PRIMARY KEY(sortBytes,name,id)) WITHOUT ROWID')
          const batch = db.prepare('SELECT name FROM main.files WHERE folder=? AND name>? ORDER BY name LIMIT 4000')
          const insert = db.prepare('INSERT INTO temp.capacity_order SELECT -bytes,name,id FROM main.files WHERE folder=? AND name>? AND name<=?')
          let cursor = ''
          for (;;) {
            const batchStart = performance.now(), entries = batch.all(folderId, cursor)
            if (!entries.length) break
            const last = entries.at(-1).name
            insert.run(folderId, cursor, last); times.push(performance.now() - batchStart); cursor = last
            await yieldTurn()
          }
        } else {
          db.exec('CREATE TEMP TABLE capacity_order(sortBytes INTEGER NOT NULL,name TEXT NOT NULL,id INTEGER NOT NULL,PRIMARY KEY(sortBytes,name,id)) WITHOUT ROWID')
          const batchSize = Number(label.split('-')[1])
          const boundary = db.prepare('SELECT name FROM main.files WHERE folder=? AND name>? ORDER BY name LIMIT 1 OFFSET ?')
          const insertRange = db.prepare('INSERT INTO temp.capacity_order SELECT -bytes,name,id FROM main.files WHERE folder=? AND name>? AND name<=?')
          const insertTail = db.prepare('INSERT INTO temp.capacity_order SELECT -bytes,name,id FROM main.files WHERE folder=? AND name>?')
          let cursor = '', inserted = 0
          for (;;) {
            const batchStart = performance.now(), last = boundary.get(folderId, cursor, batchSize - 1)
            const added = last ? insertRange.run(folderId, cursor, last.name).changes : insertTail.run(folderId, cursor).changes
            inserted += added; times.push(performance.now() - batchStart)
            if (!last) { assert.equal(inserted, count); break }
            assert.equal(added, batchSize); cursor = last.name
            await yieldTurn()
          }
        }
        const elapsedMs = performance.now() - started
        await new Promise(resolve => setTimeout(resolve, 20))
        const actual = db.prepare('SELECT id,name,-sortBytes AS bytes FROM temp.capacity_order ORDER BY sortBytes,name,id LIMIT 100').all()
        const expected = db.prepare('SELECT id,name,bytes FROM main.files WHERE folder=? ORDER BY bytes DESC,name,id LIMIT 100').all(folderId)
        assert.deepEqual(actual, expected)
        assert.equal(db.prepare('SELECT count(*) AS n FROM temp.capacity_order').get().n, count)
        const bytes = db.prepare('PRAGMA temp.page_count').get().page_count * db.prepare('PRAGMA temp.page_size').get().page_size
        samples.push({ label, elapsedMs: Math.round(elapsedMs), maxEventLoopGapMs: Math.round(maxGap), ticks, maxInsertBatchMs: Math.round(Math.max(0, ...times)), tempDatabaseBytes: bytes, peakRssBytes: peakRss })
      } finally { clearInterval(timer); db.close() }
    }
    console.log(JSON.stringify({ syntheticOnly: true, count, equalOrderedSample: true, tempBytesMeaning: 'SQLite allocated temporary database pages, not physical disk usage', samples }))
  } finally {
    try { writer?.close() } catch {}
    assert.equal(path.dirname(base), parent); assert.ok(path.basename(base).startsWith('tv-capacity-builder-bench-'))
    await fs.rm(base, { recursive: true, force: true })
  }
}
run().catch(error => { console.error(error); process.exitCode = 1 })
