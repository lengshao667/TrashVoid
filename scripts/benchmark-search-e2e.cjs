const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { createScopedRuntime } = require('../electron/scoped-runtime')
const { configureUnifiedRuntime } = require('../electron/unified-runtime')
const { searchLocal } = require('../electron/local-search')
const { buildIndex } = require('../electron/unified-index-scan')

async function exercise(parent, count) {
  const resolvedParent = path.resolve(parent), realParent = await fs.realpath(resolvedParent)
  if (realParent.toLowerCase() !== resolvedParent.toLowerCase()) throw Error('Benchmark parent must be a real directory')
  const base = await fs.mkdtemp(path.join(resolvedParent, 'tv-search-e2e-')), root = path.join(base, 'data')
  let service
  try {
    await fs.mkdir(root)
    for (let start = 0; start < count; start += 50) {
      const folder = path.join(root, `folder-${start / 50}`); await fs.mkdir(folder)
      await Promise.all(Array.from({ length: Math.min(50, count - start) }, (_, i) => {
        const n = start + i, name = `marker-${n % 2 ? 'other' : 'needle'}-${n}.tmp`
        return fs.writeFile(path.join(folder, name), 'isolated benchmark sample')
      }))
    }
    service = createScopedRuntime({ directory: path.join(base, 'records') })
    configureUnifiedRuntime(service)
    const runs = []
    for (const [label, query, expected] of [['all', 'marker-', count], ['half', 'needle-', count / 2], ['none', 'no-match-xyz', 0]]) {
      let entered, gap = 0, last = performance.now()
      const timer = setInterval(() => { const now = performance.now(); gap = Math.max(gap, now - last); last = now }, 10)
      const started = performance.now()
      let result
      try {
        result = await service.run({ label: '搜索测速', root, scopes: [root] }, async (_snapshot, signal) => {
          entered = performance.now()
          return searchLocal([root], query, signal, () => {}, { kind: 'file', minFileMB: 0 }, { fileContext: async () => ({ apps: [], exclusions: [] }) })
        })
        const ended = performance.now()
        await new Promise(resolve => setTimeout(resolve, 20))
        const timedGap = gap
        assert.equal(result.total, expected); assert.equal(result.checked, count); assert.equal(result.partial, false)
        const names = new Set()
        for (let offset = 0; offset < result.total; offset += 50) {
          const page = offset === 0 ? result : await result.loadPage(offset, false, 'file')
          for (const item of page.items) {
            assert.ok(path.resolve(item.path).startsWith(path.resolve(root) + path.sep)); assert.ok(path.basename(item.path).includes(query))
            names.add(item.path)
          }
        }
        assert.equal(names.size, expected)
        runs.push({ scenario: label, files: count, matches: expected, totalMs: Math.round(ended - started),
          scanMs: Math.round(entered - started), analysisAndFirstPageMs: Math.round(ended - entered), worstTimerGapMs: Math.round(timedGap) })
      } finally { clearInterval(timer); await result?.dispose() }
    }
    const profile = await buildIndex(root, path.join(base, 'profile.sqlite'), { profiling: true })
    assert.equal(profile.files, count); assert.equal(profile.partial, false)
    return { volume: path.parse(resolvedParent).root, runs, standaloneNativeProfile: { scanMethod: profile.scanMethod, timings: profile.timings } }
  } finally {
    configureUnifiedRuntime(null); await service?.dispose()
    assert.equal(path.dirname(base).toLowerCase(), resolvedParent.toLowerCase()); assert.ok(path.basename(base).startsWith('tv-search-e2e-'))
    await fs.rm(base, { recursive: true, force: true })
  }
}

async function main() {
  const count = Number(process.argv[2] || 2000)
  if (!Number.isSafeInteger(count) || count < 100 || count > 10000 || count % 2) throw Error('Sample count must be even and between 100 and 10000')
  const runs = []
  for (const parent of [os.tmpdir(), 'D:\\']) runs.push(await exercise(parent, count))
  console.log(JSON.stringify({ syntheticFilesOnly: true, createdImmediatelyBeforeScan: true, warmFilesystemCache: true,
    samePhysicalDiskNotIndependentDevices: true, exactResultsVerified: true, runs, passed: true }))
}
main().catch(error => { console.error(error); process.exitCode = 1 })
