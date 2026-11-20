const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { indexWriter, stamp } = require('../electron/unified-index-store')
const { createCapacitySession } = require('../electron/capacity-session')

async function run() {
  const count = Number(process.env.TV_CAPACITY_BENCH_COUNT || 60000)
  const parent = path.resolve(process.env.TV_CAPACITY_BENCH_PARENT || os.tmpdir())
  if (!Number.isSafeInteger(count) || count < 300 || count > 1000000 || path.parse(parent).root === parent) throw Error('Invalid isolated benchmark parameters')
  const parentStat = await fs.lstat(parent)
  if (!parentStat.isDirectory() || parentStat.isSymbolicLink()) throw Error('Benchmark parent must be an ordinary directory')
  const base = await fs.mkdtemp(path.join(parent, 'tv-capacity-files-bench-'))
  const root = path.join(base, 'data'), folder = path.join(root, 'folder'), filename = path.join(base, 'index.sqlite')
  let writer, session
  try {
    await fs.mkdir(folder, { recursive: true })
    const rootStat = await fs.lstat(root, { bigint: true }), stat = await fs.lstat(folder, { bigint: true })
    writer = indexWriter(filename)
    const rootId = writer.directory(root, rootStat), folderId = writer.directory(folder, stat, rootId)
    for (let i = 0; i < count; i++) writer.file(path.join(folder, `item-${String(i).padStart(7, '0')}.tmp`),
      { ...stat, size: BigInt(i + 1), nlink: 1n, ino: BigInt(i + 2) }, folderId)
    writer.finish({ root, rootIdentity: stamp(rootStat), files: count, directories: 2, partial: false }); writer = null
    session = createCapacitySession(root, { workerData: { indexFilename: filename } })
    const result = await session.result
    assert.equal(result.files, count); assert.equal(result.roots[0].hasChildren, true)
    const times = [], items = []
    for (let i = 0; i < 10; i++) {
      const started = performance.now(), page = await session.getPage(folder, i * 30, 30)
      times.push(Math.round((performance.now() - started) * 100) / 100)
      assert.equal(page.total, count); assert.equal(page.children.length, 30)
      items.push(...page.children)
    }
    assert.equal(new Set(items.map(item => item.path)).size, 300)
    assert.ok(items.every((item, i) => !i || items[i - 1].bytes >= item.bytes))
    const deepPages = []
    for (const offset of [Math.floor(count / 2), count - 30, 0, 30]) {
      const started = performance.now(), page = await session.getPage(folder, offset, 30)
      assert.equal(page.total, count); assert.equal(page.children.length, 30)
      assert.equal(page.children[0].bytes, count - offset)
      deepPages.push({ offset, elapsedMs: Math.round((performance.now() - started) * 100) / 100 })
    }
    let backgroundReadyMs = null
    if (process.env.TV_CAPACITY_WAIT_ORDER === '1') {
      const waiting = performance.now()
      while (performance.now() - waiting < 30000) {
        await new Promise(resolve => setTimeout(resolve, 500))
        const began = performance.now(), page = await session.getPage(folder, 0, 30)
        assert.equal(page.total, count); assert.equal(page.children[0].bytes, count)
        if (performance.now() - began < 80) { backgroundReadyMs = Math.round(performance.now() - waiting); break }
      }
      assert.notEqual(backgroundReadyMs, null, 'background ordering did not become available')
    }
    console.log(JSON.stringify({ syntheticOnly: true, files: count, pages: 10, pageMs: times, totalMs: Math.round(times.reduce((a, b) => a + b, 0) * 100) / 100, deepPages, backgroundReadyMs }))
  } finally {
    await session?.dispose(); try { writer?.close() } catch {}
    assert.equal(path.dirname(base), parent); assert.ok(path.basename(base).startsWith('tv-capacity-files-bench-'))
    await fs.rm(base, { recursive: true, force: true })
  }
}
run().catch(error => { console.error(error); process.exitCode = 1 })
