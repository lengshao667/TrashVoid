const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { indexWriter, stamp } = require('../electron/unified-index-store')
const { createCapacitySession } = require('../electron/capacity-session')

async function run() {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'tv-capacity-page-bench-'))
  const root = path.join(base, 'data'), target = path.join(root, 'zzzz-final'), filename = path.join(base, 'index.sqlite')
  let writer, session
  try {
    await fs.mkdir(root)
    const stat = await fs.lstat(root, { bigint: true }), synthetic = { ...stat, size: 1n, nlink: 1n }
    writer = indexWriter(filename)
    const rootId = writer.directory(root, stat)
    for (let i = 0; i < 60000; i++) {
      const folder = path.join(root, `folder-${String(i).padStart(5, '0')}`)
      const id = writer.directory(folder, { ...synthetic, ino: BigInt(i + 10) }, rootId)
      writer.file(path.join(folder, 'item.tmp'), { ...synthetic, size: 1000n, ino: BigInt(i + 100000) }, id)
    }
    const targetId = writer.directory(target, { ...synthetic, ino: 200001n }, rootId)
    for (let i = 0; i < 300; i++) {
      const child = path.join(target, `child-${i}`)
      const id = writer.directory(child, { ...synthetic, ino: BigInt(i + 200002) }, targetId)
      writer.file(path.join(child, 'item.tmp'), { ...synthetic, ino: BigInt(i + 300002) }, id)
    }
    writer.finish({ root, rootIdentity: stamp(stat), files: 60300, partial: false }); writer = null
    session = createCapacitySession(root, { workerData: { indexFilename: filename } })
    const result = await session.result
    assert.equal(result.files, 60300); assert.equal(result.rootCount, 60001)
    const elapsed = [], paths = []
    for (let i = 0; i < 10; i++) {
      const start = performance.now(), page = await session.getPage(target, i * 30, 30)
      elapsed.push(Math.round((performance.now() - start) * 100) / 100)
      assert.equal(page.total, 300); assert.equal(page.children.length, 30)
      paths.push(...page.children.map(row => row.path))
    }
    assert.equal(new Set(paths).size, 300)
    assert.equal((await session.getPage(root)).total, 60001)
    assert.equal((await session.getPage(target)).total, 300)
    await assert.rejects(session.getPage(path.dirname(root)), /没有找到/)
    console.log(JSON.stringify({ syntheticOnly: true, siblingFolders: 60000, repeatedPages: 10, pageMs: elapsed, totalMs: Math.round(elapsed.reduce((a, b) => a + b, 0) * 100) / 100, exactUniquePaths: paths.length }))
  } finally {
    await session?.dispose(); try { writer?.close() } catch {}
    assert.equal(path.dirname(base), os.tmpdir()); assert.ok(path.basename(base).startsWith('tv-capacity-page-bench-'))
    await fs.rm(base, { recursive: true, force: true })
  }
}
run().catch(error => { console.error(error); process.exitCode = 1 })
