const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { hashFileSnapshot, prepareIgnoredExclusions, fileIdentity, statTimeMs } = require('../electron/file-operation-guard')
const { inspectStoragePath } = require('../electron/file-storage-state')

async function run() {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'tv-duplicate-ignore-bench-'))
  try {
    const items = []
    for (let i = 0; i < 80; i++) {
      const target = path.join(base, `copy-${i}.tmp`); await fs.writeFile(target, 'isolated duplicate contents')
      const stat = await fs.lstat(target, { bigint: true })
      items.push({ path: target, bytes: Number(stat.size), mtimeMs: statTimeMs(stat), mtimeNs: String(stat.mtimeNs), ctimeNs: String(stat.ctimeNs), fileIdentity: fileIdentity(stat) })
    }
    const exclusions = Array.from({ length: 1000 }, (_, i) => ({ path: path.join(base, `excluded-${i}`) }))
    assert.equal((await inspectStoragePath(base)).allowed, true)
    const samples = [], results = []
    for (const [mode, rules] of [['linear', exclusions], ['indexed', prepareIgnoredExclusions(exclusions)]]) {
      const started = performance.now(), hashes = []
      for (let i = 0; i < items.length; i += 4) hashes.push(...await Promise.all(items.slice(i, i + 4).map(item => hashFileSnapshot(item, rules))))
      samples.push({ mode, elapsedMs: Math.round(performance.now() - started) })
      results.push(hashes.map(row => ({ hash: row.hash, links: row.links, readBytes: row.readBytes })))
    }
    assert.deepEqual(results[0], results[1])
    await assert.rejects(hashFileSnapshot(items[0], prepareIgnoredExclusions([...exclusions, { path: base }])), /忽略清单/)
    for (const item of items) assert.equal(await fs.readFile(item.path, 'utf8'), 'isolated duplicate contents')
    console.log(JSON.stringify({ syntheticOnly: true, files: items.length, exclusions: exclusions.length, samples, fullHashesEqual: true, protectedParentBlocked: true }))
  } finally {
    assert.equal(path.dirname(base), os.tmpdir()); assert.ok(path.basename(base).startsWith('tv-duplicate-ignore-bench-'))
    await fs.rm(base, { recursive: true, force: true })
  }
}
run().catch(error => { console.error(error); process.exitCode = 1 })
