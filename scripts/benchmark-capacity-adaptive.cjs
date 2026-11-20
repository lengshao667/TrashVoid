const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { indexWriter, stamp } = require('../electron/unified-index-store')
const { createCapacitySession } = require('../electron/capacity-session')

async function run() {
  const count = Number(process.env.TV_CAPACITY_BENCH_COUNT || 250000), parent = path.resolve(process.env.TV_CAPACITY_BENCH_PARENT || os.tmpdir())
  if (!Number.isSafeInteger(count) || count < 1000 || count > 1000000 || path.parse(parent).root === parent) throw Error('Invalid isolated benchmark parameters')
  const parentStat = await fs.lstat(parent)
  if (!parentStat.isDirectory() || parentStat.isSymbolicLink()) throw Error('Benchmark parent must be an ordinary directory')
  const base = await fs.mkdtemp(path.join(parent, 'tv-capacity-adaptive-bench-')), root = path.join(base, 'data'), folder = path.join(root, 'folder'), filename = path.join(base, 'index.sqlite')
  let writer
  try {
    await fs.mkdir(folder, { recursive: true })
    const rootStat = await fs.lstat(root, { bigint: true }), stat = await fs.lstat(folder, { bigint: true })
    writer = indexWriter(filename)
    const rootId = writer.directory(root, rootStat), folderId = writer.directory(folder, stat, rootId)
    for (let i = 0; i < count; i++) writer.file(path.join(folder, `item-${String(i).padStart(7, '0')}.tmp`),
      { ...stat, size: BigInt(i % 117), nlink: 1n, ino: BigInt(i + 2) }, folderId)
    writer.finish({ root, rootIdentity: stamp(rootStat), files: count, directories: 2, partial: false }); writer = null
    const samples = []
    const compareOld = process.env.TV_CAPACITY_COMPARE_OLD === '1'
    for (let round = 0; round < 2; round++) {
      let reference
      const modes = compareOld ? ['oldBackground', 'background'] : ['sync', 'background']
      for (const mode of round ? modes.reverse() : modes) {
        let readyResolve, readyDetails
        const ready = new Promise(resolve => { readyResolve = resolve })
        const session = createCapacitySession(root, { workerPath: path.join(__dirname, 'fixtures/capacity-adaptive-worker.cjs'),
          workerData: { indexFilename: filename, benchmarkMode: mode, benchmarkReady: compareOld },
          onProgress: progress => { if (progress.benchmarkReady) { readyDetails = progress; readyResolve() } } })
        try {
          const result = await session.result; assert.equal(result.files, count)
          const times = [], rows = []
          for (let i = 0; i < 10; i++) {
            const start = performance.now(), page = await session.getPage(folder, i * 30, 30)
            times.push(Math.round((performance.now() - start) * 100) / 100)
            assert.equal(page.total, count); assert.equal(page.children.length, 30)
            rows.push(...page.children.map(({ name, bytes }) => [name, bytes]))
          }
          if (reference) assert.deepEqual(rows, reference); else reference = rows
          let readyMs = null
          if (compareOld) {
            const waitStarted = performance.now(); let timeout
            try { await Promise.race([ready, new Promise((_, reject) => { timeout = setTimeout(() => reject(Error('background order did not finish')), 30000) })]) }
            finally { clearTimeout(timeout) }
            readyMs = Math.round(performance.now() - waitStarted)
          }
          const stop = performance.now(); await session.dispose()
          samples.push({ mode, round, firstMs: times[0], secondMs: times[1], maxPageMs: Math.max(...times),
            tenPagesMs: Math.round(times.reduce((a, b) => a + b, 0) * 100) / 100, additionalWaitMs: readyMs,
            tempDatabaseBytes: readyDetails?.tempBytes ?? null, disposeMs: Math.round((performance.now() - stop) * 100) / 100 })
        } finally { await session.dispose() }
      }
    }
    console.log(JSON.stringify({ syntheticOnly: true, count, equalPages: true, samples }))
  } finally {
    try { writer?.close() } catch {}
    assert.equal(path.dirname(base), parent); assert.ok(path.basename(base).startsWith('tv-capacity-adaptive-bench-'))
    await fs.rm(base, { recursive: true, force: true })
  }
}
run().catch(error => { console.error(error); process.exitCode = 1 })
