const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { reviewCleanupCandidates } = require('../electron/cleanup-semantic-guard')

async function run() {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'tv-review-bench-'))
  try {
    const rows = Array.from({ length: 1500 }, (_, i) => ({ id: String(i), path: path.join(base, `cache-${i}.tmp`), itemKind: 'file', risk: 'safe', explanationKind: 'temporary-file' }))
    for (const row of rows) await fs.writeFile(row.path, '')
    const samples = []
    for (let round = 0; round < 3; round++) {
      let active = 0, peak = 0
      const start = performance.now()
      const result = await reviewCleanupCandidates(rows, { lstat: async target => {
        peak = Math.max(peak, ++active)
        try { return await fs.lstat(target) } finally { active-- }
      } })
      samples.push({ ms: Math.round(performance.now() - start), peak })
      assert.deepEqual(result.allowedIds, rows.map(row => row.id))
      assert.deepEqual(result.reviewIds, [])
    }
    console.log(JSON.stringify({ syntheticFiles: rows.length, samples }))
  } finally {
    assert.equal(path.dirname(base), os.tmpdir()); assert.ok(path.basename(base).startsWith('tv-review-bench-'))
    await fs.rm(base, { recursive: true, force: true })
  }
}
run().catch(error => { console.error(error); process.exitCode = 1 })
