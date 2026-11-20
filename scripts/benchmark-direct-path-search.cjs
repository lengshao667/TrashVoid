const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { createScopedRuntime } = require('../electron/scoped-runtime')
const { configureUnifiedRuntime } = require('../electron/unified-runtime')
const { searchLocal } = require('../electron/local-search')

async function run() {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'tv-direct-search-bench-'))
  let service
  try {
    const root = path.join(base, 'data'), count = 4000
    await fs.mkdir(root)
    for (let start = 0; start < count; start += 50) {
      const folder = path.join(root, `目录-${start / 50}`); await fs.mkdir(folder)
      await Promise.all(Array.from({ length: 50 }, (_, i) => fs.writeFile(path.join(folder, `样本-${start + i}.tmp`), 'fixture')))
    }
    const target = path.join(root, '目录-0', '样本-0.tmp')
    service = createScopedRuntime({ directory: path.join(base, 'records') }); configureUnifiedRuntime(service)
    const samples = []
    for (const mode of ['whole-scope', 'direct', 'direct', 'whole-scope']) {
      const started = performance.now(); let result
      try {
        const measured = await service.run({ label: '搜索测速', owner: 'fixture', root, scopes: [mode === 'direct' ? target : root] }, async (snapshot, signal) => {
          result = await searchLocal([root], target, signal, () => {}, { kind: 'file', minFileMB: 0 }, { fileContext: async () => ({ apps: [], exclusions: [] }) })
          return { scanned: snapshot.state.files, checked: result.checked, total: result.total, paths: result.items.map(item => item.path) }
        })
        assert.equal(measured.scanned, mode === 'direct' ? 1 : count)
        assert.equal(measured.checked, 1); assert.equal(measured.total, 1); assert.deepEqual(measured.paths, [target])
        samples.push({ mode, elapsedMs: Math.round(performance.now() - started), scannedFiles: measured.scanned })
      } finally { await result?.dispose() }
    }
    assert.equal(await fs.readFile(target, 'utf8'), 'fixture')
    console.log(JSON.stringify({ syntheticFilesOnly: true, filesInSelectedFolder: count, identicalSearchResult: true, samples }))
  } finally {
    configureUnifiedRuntime(null); await service?.dispose()
    assert.equal(path.dirname(base), os.tmpdir()); assert.ok(path.basename(base).startsWith('tv-direct-search-bench-'))
    await fs.rm(base, { recursive: true, force: true })
  }
}
run().catch(error => { console.error(error); process.exitCode = 1 })
