const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { createHash } = require('node:crypto')
const { indexReader, indexWriter } = require('../electron/unified-index-store')

async function run() {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'tv-monitor-input-bench-'))
  let writer, reader
  try {
    const root = path.join(base, 'data'), filename = path.join(base, 'index.sqlite'), count = 100000
    const stat = { size: 1n, dev: 9007199254740993n, ino: 1n, nlink: 1n, mtimeNs: 1700000000123456789n, ctimeNs: 1700000000234567890n, birthtimeNs: 1700000000345678901n }
    writer = indexWriter(filename); const rootId = writer.directory(root, stat)
    const folders = Array.from({ length: 100 }, (_, i) => { const target = path.join(root, `目录-${i}`); return { target, id: writer.directory(target, { ...stat, ino: BigInt(i + 2) }, rootId) } })
    for (let i = 0; i < count; i++) {
      const folder = folders[i % folders.length]
      writer.file(path.join(folder.target, `样本-${i}.tmp`), { ...stat, size: BigInt(i % 8192), ino: i % 997 === 0 ? 0n : BigInt(i % 50000 + 1000), nlink: i % 50000 === 0 ? 2n : 1n }, folder.id)
    }
    writer.finish({ root, files: count, partial: false }); writer = null
    reader = indexReader(filename)
    const samples = []; let expected
    for (let round = 0; round < 2; round++) for (const mode of round ? ['lean', 'full'] : ['full', 'lean']) {
      const hash = createHash('sha256'), start = performance.now(); let seen = 0
      const rows = mode === 'full' ? reader.files(root) : reader.monitorFiles(root)
      for (const row of rows) {
        const identity = mode === 'lean' ? row.identity : row.fileIdentity.ino !== '0' ? `${row.fileIdentity.dev}:${row.fileIdentity.ino}:${row.birthtimeNs}` : 'path:' + row.path.toLowerCase()
        hash.update(JSON.stringify([row.path, Number(row.bytes), identity]) + '\n'); seen++
      }
      const digest = hash.digest('hex'); expected ||= digest; assert.equal(digest, expected); assert.equal(seen, count)
      samples.push({ mode, round, elapsedMs: Math.round(performance.now() - start) })
    }
    console.log(JSON.stringify({ syntheticOnly: true, files: count, exactPathsSizesAndIdentities: true, samples }))
  } finally {
    reader?.close(); try { writer?.close() } catch {}
    assert.equal(path.dirname(base), os.tmpdir()); assert.ok(path.basename(base).startsWith('tv-monitor-input-bench-'))
    await fs.rm(base, { recursive: true, force: true })
  }
}
run().catch(error => { console.error(error); process.exitCode = 1 })
