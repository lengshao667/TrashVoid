const assert = require('node:assert/strict'), fs = require('node:fs/promises'), os = require('node:os'), path = require('node:path'), Module = require('node:module')
const { createUnifiedIndex } = require('../electron/unified-index'), { configureUnifiedRuntime } = require('../electron/unified-runtime'), { buildIndex } = require('../electron/unified-index-scan')

function load(filename, source, overrides = {}) {
  const m = new Module(filename, module), original = Module.createRequire(filename)
  m.filename = filename; m.paths = Module._nodeModulePaths(path.dirname(filename)); m.require = id => Object.hasOwn(overrides, id) ? overrides[id] : original(id)
  m._compile(source, filename); return m.exports
}
async function main() {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'tv-duplicate-middle-')); let index
  try {
    const root = path.join(base, 'data'), count = 24, size = 1024 * 1024
    await fs.mkdir(root)
    for (const kind of ['different-edges', 'different-middle', 'identical']) {
      const dir = path.join(root, kind); await fs.mkdir(dir)
      for (let i = 0; i < count; i++) {
        const body = Buffer.alloc(size, 65)
        if (kind === 'different-edges') body.writeUInt32LE(i, 0)
        if (kind === 'different-middle') body.writeUInt32LE(i, Math.floor((size - 4096) / 2))
        await fs.writeFile(path.join(dir, `file-${String(i).padStart(3, '0')}.tmp`), body)
      }
    }
    index = createUnifiedIndex({ directory: path.join(base, 'records'), scan: (target, filename) => buildIndex(target, filename, { probe: async () => ({ allowed: true }) }) })
    configureUnifiedRuntime(index); await index.ensure(root)
    const guardPath = path.resolve(__dirname, '../electron/file-operation-guard.js'), dupPath = path.resolve(__dirname, '../electron/indexed-duplicates.js')
    const guardSource = (await fs.readFile(guardPath, 'utf8')).replace(/\r\n/g, '\n'), dupSource = await fs.readFile(dupPath, 'utf8')
    const before = 'const ranges = sample ? [[0, prefix], ...(item.bytes > prefix ? [[Math.max(prefix, item.bytes - 4096), Math.min(4096, item.bytes - prefix)]] : [])] : [[0, item.bytes]]'
    const after = 'const ranges = sample ? [[0, prefix], ...(item.bytes >= 12288 ? [[Math.floor((item.bytes - 4096) / 2), 4096]] : []),\n      ...(item.bytes > prefix ? [[Math.max(prefix, item.bytes - 4096), Math.min(4096, item.bytes - prefix)]] : [])] : [[0, item.bytes]]'
    assert.ok(guardSource.includes(after))
    const guard = load(guardPath, guardSource.replace(after, before)), baseline = load(dupPath, dupSource, { './file-operation-guard': guard }).findIndexedDuplicates
    const engines = { edges: baseline, middle: require(dupPath).findIndexedDuplicates }, runs = []
    for (const kind of ['different-edges', 'different-middle', 'identical']) {
      let expected
      for (const mode of ['edges', 'middle', 'middle', 'edges']) {
        const start = performance.now(), result = await engines[mode]([path.join(root, kind)])
        const elapsedMs = Math.round(performance.now() - start)
        try {
          assert.equal(result.scannedFiles, count); assert.equal(result.partial, false)
          const groups = result.groups.map(group => ({ hash: group.hash, count: group.count, paths: result.loadCopies(group.id, 0).copies.map(copy => copy.path).sort() }))
          const serialized = JSON.stringify(groups); expected ??= serialized; assert.equal(serialized, expected)
          assert.equal(result.total, kind === 'identical' ? 1 : 0)
          if (kind === 'different-middle') assert.equal(result.verification.fullHashFiles, mode === 'edges' ? count : 0)
          runs.push({ kind, mode, elapsedMs, sampledBytes: result.verification.sampleReadBytes, fullBytes: result.verification.fullReadBytes })
        } finally { await result.dispose() }
      }
    }
    console.log(JSON.stringify({ syntheticOnly: true, warmFilesystemCache: true, filesPerScenario: count, bytesPerFile: size, groupsIdentical: true, runs }))
  } finally {
    configureUnifiedRuntime(null); await index?.dispose()
    assert.equal(path.dirname(base), os.tmpdir()); assert.ok(path.basename(base).startsWith('tv-duplicate-middle-'))
    await fs.rm(base, { recursive: true, force: true })
  }
}
main().catch(error => { console.error(error); process.exitCode = 1 })
