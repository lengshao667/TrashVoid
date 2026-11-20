const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const storage = require('../electron/file-storage-state')
let profile = null
for (const [object, names] of [[fs, ['lstat', 'stat', 'realpath']], [storage, ['assertLocalStoragePath']]]) {
  for (const name of names) {
    const original = object[name]
    object[name] = async function (...args) {
      if (!profile) return original.apply(this, args)
      const start = performance.now()
      try { return await original.apply(this, args) } finally {
        const row = profile[name] ||= { calls: 0, cumulativeMs: 0 }
        row.calls++; row.cumulativeMs += performance.now() - start
      }
    }
  }
}
const { trashSafeItems } = require('../electron/cleanup-engine')

async function run() {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'tv-ignore-check-bench-'))
  try {
    const rows = Array.from({ length: 200 }, (_, i) => ({ id: String(i), path: path.join(base, `file-${i}.tmp`), itemKind: 'file', type: 'cache', risk: 'safe' }))
    for (const row of rows) await fs.writeFile(row.path, 'fixture')
    const exclusions = Array.from({ length: 1000 }, (_, i) => ({ path: path.join(base, `other-${i}.tmp`) }))
    exclusions.push({ path: rows[0].path })
    assert.equal((await storage.inspectStoragePath(base)).allowed, true)
    const samples = []
    for (const concurrency of [1, 6, 12]) {
      const moved = [], started = performance.now()
      profile = {}
      const result = await trashSafeItems(rows, async target => { moved.push(target) }, undefined, { exclusions, concurrency })
      const elapsedMs = Math.round(performance.now() - started)
      const calls = Object.fromEntries(Object.entries(profile).map(([name, row]) => [name, { calls: row.calls, cumulativeMs: Math.round(row.cumulativeMs) }]))
      profile = null
      samples.push({ concurrency, elapsedMs, calls })
      assert.equal(result.count, 199); assert.equal(result.failed, 1)
      assert.equal(moved.includes(rows[0].path), false)
      assert.equal(new Set(moved).size, 199)
    }
    for (const row of rows) assert.equal(await fs.readFile(row.path, 'utf8'), 'fixture')
    console.log(JSON.stringify({ syntheticOnly: true, files: rows.length, exclusions: exclusions.length, mockRecycle: true, samplesMs: samples, protectedFiles: 1 }))
  } finally {
    assert.equal(path.dirname(base), os.tmpdir()); assert.ok(path.basename(base).startsWith('tv-ignore-check-bench-'))
    await fs.rm(base, { recursive: true, force: true })
  }
}
run().catch(error => { console.error(error); process.exitCode = 1 })
