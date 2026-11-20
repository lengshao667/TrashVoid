const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { indexWriter, indexReader } = require('../electron/unified-index-store')
const { createFileReadSession } = require('../electron/file-read-session')

async function main() {
  const count = Number(process.argv[2] || 1000000)
  if (!Number.isSafeInteger(count) || count < 1000 || count > 5000000 || count % 100) throw Error('记录数必须为 1000 至 5000000 的 100 的倍数。')
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'tv-pagination-benchmark-'))
  const root = path.join(base, 'fixture'), filename = path.join(base, 'index.sqlite')
  let writer, reader, session
  try {
    const started = performance.now()
    writer = indexWriter(filename)
    const stat = { size: 4096n, dev: 2n, ino: 1n, nlink: 1n, mtimeNs: 1792070000123456700n, ctimeNs: 1792070000123456800n, birthtimeNs: 1792070000123456900n }
    const parent = writer.directory(root, stat)
    let folder
    for (let i = 0; i < count; i++) {
      if (i % 100 === 0) folder = writer.directory(path.join(root, `folder-${i / 100}`), stat, parent)
      writer.file(path.join(root, `folder-${Math.floor(i / 100)}`, `fixture-${i}.tmp`), { ...stat, ino: BigInt(i + 100), size: BigInt(4096 + i % 8) }, folder)
    }
    writer.finish({ root, files: count, partial: false }); writer = null
    const buildMs = Math.round(performance.now() - started), databaseBytes = (await fs.stat(filename)).size
    reader = indexReader(filename)
    session = createFileReadSession({ indexFilename: filename })
    await session.request('page', { target: root, offset: 0, limit: 50 })
    const results = []
    for (let i = 0; i < 3; i++) {
      const previousOffset = count - 100, lastOffset = count - 50
      const randomStart = performance.now(), previous = await session.request('page', { target: root, offset: previousOffset, limit: 50 })
      const randomMs = Math.round(performance.now() - randomStart)
      const nextStart = performance.now(), last = await session.request('page', { target: root, offset: lastOffset, limit: 50 })
      const nextMs = Math.round(performance.now() - nextStart)
      const previousStart = performance.now(), back = await session.request('page', { target: root, offset: previousOffset, limit: 50 })
      const previousMs = Math.round(performance.now() - previousStart)
      assert.equal(previous.total, count); assert.deepEqual(back, previous)
      assert.deepEqual(last, reader.page(root, { offset: lastOffset, limit: 50 }))
      results.push({ nearEndRandomMs: randomMs, nextMs, previousMs })
    }
    const middleRandomMs = []
    for (let i = 0; i < 3; i++) {
      const offset = Math.floor(count / 2) + i * 137
      const start = performance.now(), page = await session.request('page', { target: root, offset, limit: 50 })
      middleRandomMs.push(Math.round(performance.now() - start))
      assert.deepEqual(page, reader.page(root, { offset, limit: 50 }))
    }
    const freshReaderMs = [], reusedReaderMs = []
    for (let i = 0; i < 3; i++) {
      const fresh = indexReader(filename)
      try {
        let start = performance.now(); const cold = fresh.page(root, { offset: count - 50, limit: 50 }); freshReaderMs.push(Math.round(performance.now() - start))
        start = performance.now(); const warm = fresh.page(root, { offset: count - 50, limit: 50 }); reusedReaderMs.push(Math.round(performance.now() - start))
        assert.deepEqual(warm, cold)
      } finally { fresh.close() }
    }
    async function observe(load) {
      let previous = performance.now(), worstGap = 0
      const timer = setInterval(() => { const now = performance.now(); worstGap = Math.max(worstGap, now - previous); previous = now }, 10)
      try {
        await new Promise(resolve => setTimeout(resolve, 20))
        const start = performance.now(), page = await load(), elapsedMs = Math.round(performance.now() - start)
        await new Promise(resolve => setTimeout(resolve, 20))
        return { page, elapsedMs, worstTimerGapMs: Math.round(worstGap) }
      } finally { clearInterval(timer) }
    }
    const observationOffset = Math.floor(count / 2)
    const direct = await observe(() => reader.page(root, { offset: observationOffset, limit: 50 }))
    await session.request('page', { target: root, offset: 0, limit: 50 })
    const background = await observe(() => session.request('page', { target: root, offset: observationOffset, limit: 50 }))
    assert.deepEqual(direct.page, background.page)
    delete direct.page; delete background.page
    console.log(JSON.stringify({ passed: true, syntheticOnly: true, count, buildMs, databaseBytes, results, middleRandomMs, countCache: { freshReaderMs, reusedReaderMs }, responsiveness: { direct, background }, exactPagesMatch: true, fixtureRemoved: true }))
  } finally {
    reader?.close(); try { writer?.close() } catch {}; await session?.dispose()
    assert.equal(path.dirname(base), os.tmpdir()); assert.ok(path.basename(base).startsWith('tv-pagination-benchmark-'))
    await fs.rm(base, { recursive: true, force: true })
  }
}
main().catch(error => { console.error(error); process.exitCode = 1 })
