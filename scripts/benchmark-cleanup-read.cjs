const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { createHash } = require('node:crypto')
const { indexWriter, indexReader, stamp } = require('../electron/unified-index-store')

async function run() {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'tv-cleanup-read-bench-')), root = path.join(base, 'data'), file = path.join(base, 'index.sqlite'), count = 100000
  let writer, reader
  try {
    await fs.mkdir(root)
    const stat = await fs.lstat(root, { bigint: true }); writer = indexWriter(file)
    const folder = writer.directory(root, stat)
    for (let i = 0; i < count; i++) writer.file(path.join(root, `item-${i}.tmp`), { ...stat, size: BigInt(i), nlink: 1n, ino: BigInt(i + 1) }, folder)
    writer.finish({ root, rootIdentity: stamp(stat), files: count, partial: false }); writer = null
    reader = indexReader(file)
    const samples = []
    for (let round = 0; round < 2; round++) {
      let expected
      for (const mode of round ? ['joined', 'lookups'] : ['lookups', 'joined']) {
        const digest = createHash('sha256'), start = performance.now(); let processed = 0
        const rows = mode === 'joined' ? reader.files(root) : reader.references(root)
        for (const row of rows) {
          const item = mode === 'joined' ? row : reader.fileById(row.id)
          digest.update(JSON.stringify(item)); processed++
        }
        const hash = digest.digest('hex'); assert.equal(processed, count)
        if (expected) assert.equal(hash, expected); else expected = hash
        samples.push({ mode, round, elapsedMs: Math.round(performance.now() - start) })
      }
    }
    console.log(JSON.stringify({ syntheticOnly: true, count, equivalentMetadata: true, samples }))
  } finally {
    reader?.close(); try { writer?.close() } catch {}
    assert.equal(path.dirname(base), os.tmpdir()); assert.ok(path.basename(base).startsWith('tv-cleanup-read-bench-'))
    await fs.rm(base, { recursive: true, force: true })
  }
}
run().catch(error => { console.error(error); process.exitCode = 1 })
