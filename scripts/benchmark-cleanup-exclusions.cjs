const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { indexWriter, indexReader, stamp } = require('../electron/unified-index-store')

async function run() {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'tv-exclusions-bench-'))
  let writer, baseline, batched
  try {
    const root = path.join(base, 'data'), filename = path.join(base, 'index.sqlite'), count = 5000
    await fs.mkdir(root)
    const stat = await fs.lstat(root, { bigint: true })
    writer = indexWriter(filename); const folder = writer.directory(root, stat)
    for (let i = 0; i < count; i++) writer.file(path.join(root, `item-${i}.tmp`), { ...stat, size: 1n, nlink: 1n, ino: BigInt(i + 1) }, folder)
    writer.finish({ root, rootIdentity: stamp(stat), files: count, partial: false }); writer = null
    const targets = [root, ...Array.from({ length: count }, (_, i) => path.join(root, `item-${i}.tmp`)), path.join(root, 'missing')]
    baseline = indexReader(filename); batched = indexReader(filename)
    function check(reader, target) { try { return reader.stat(target).isDirectory() } catch (error) { if (error.code === 'ENOENT') return false; throw error } }
    let start = performance.now(); const expected = targets.map(target => check(baseline, target)), baselineMs = Math.round(performance.now() - start)
    start = performance.now(); const actual = []
    for (let i = 0; i < targets.length; i += 256) actual.push(...batched.directoryFlags(targets.slice(i, i + 256)))
    const batchedMs = Math.round(performance.now() - start)
    assert.deepEqual(actual, expected)
    console.log(JSON.stringify({ syntheticOnly: true, count: targets.length, baselineMs, batchedMs, equivalent: true }))
  } finally {
    baseline?.close(); batched?.close(); try { writer?.close() } catch {}
    assert.equal(path.dirname(base), os.tmpdir()); assert.ok(path.basename(base).startsWith('tv-exclusions-bench-'))
    await fs.rm(base, { recursive: true, force: true })
  }
}
run().catch(error => { console.error(error); process.exitCode = 1 })
