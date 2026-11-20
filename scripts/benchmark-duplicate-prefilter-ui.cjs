const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { createHash } = require('node:crypto')
const { createUnifiedIndex } = require('../electron/unified-index')
const { configureUnifiedRuntime } = require('../electron/unified-runtime')
const { buildIndex } = require('../electron/unified-index-scan')
const { findIndexedDuplicates } = require('../electron/indexed-duplicates')

async function run() {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'tv-prefilter-bench-'))
  let index
  try {
    const root = path.join(base, 'data'); await fs.mkdir(root)
    const count = 60, size = 270 * 1024, duplicate = Buffer.alloc(size, 200)
    for (let i = 0; i < count; i++) await fs.writeFile(path.join(root, `sample-${i}.bin`), i < 50 ? Buffer.alloc(size, i) : duplicate)
    index = createUnifiedIndex({ directory: path.join(base, 'records'), scan: (target, filename) => buildIndex(target, filename, { probe: async () => ({ allowed: true }) }) })
    configureUnifiedRuntime(index); await index.ensure(root)
    const expectedHash = createHash('sha256').update(duplicate).digest('hex'), samples = []
    for (let i = 0; i < 2; i++) {
      const start = performance.now(), result = await findIndexedDuplicates([root])
      try {
        assert.equal(result.partial, false); assert.equal(result.total, 1)
        assert.equal(result.groups[0].hash, expectedHash); assert.equal(result.groups[0].count, 10)
        assert.equal(result.verification.sampledFiles, count); assert.equal(result.verification.fullHashFiles, 10)
        samples.push({ elapsedMs: Math.round(performance.now() - start), ...result.verification })
      } finally { await result.dispose() }
    }
    for (let i = 0; i < count; i++) assert.equal((await fs.stat(path.join(root, `sample-${i}.bin`))).size, size)
    console.log(JSON.stringify({ syntheticOnly: true, warmFilesystemCache: true, files: count, size, samples }))
  } finally {
    configureUnifiedRuntime(null); await index?.dispose()
    assert.equal(path.dirname(base), os.tmpdir()); assert.ok(path.basename(base).startsWith('tv-prefilter-bench-'))
    await fs.rm(base, { recursive: true, force: true })
  }
}
run().catch(error => { console.error(error); process.exitCode = 1 })
