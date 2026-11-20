const assert = require('node:assert/strict'), fs = require('node:fs/promises'), os = require('node:os'), path = require('node:path'), Module = require('node:module')
const { createHash } = require('node:crypto'), { createUnifiedIndex } = require('../electron/unified-index'), { configureUnifiedRuntime } = require('../electron/unified-runtime'), { buildIndex } = require('../electron/unified-index-scan')
function load(filename, source, overrides = {}) {
  const m = new Module(filename, module), original = Module.createRequire(filename)
  m.filename = filename; m.paths = Module._nodeModulePaths(path.dirname(filename)); m.require = id => Object.hasOwn(overrides, id) ? overrides[id] : original(id)
  m._compile(source, filename); return m.exports
}
async function main() {
  const count = Number(process.argv[2] || 200), size = Number(process.argv[3] || 8192)
  if (!Number.isSafeInteger(count) || !Number.isSafeInteger(size) || count < 2 || count > 1000 || size < 1 || count * size > 512 * 1024 * 1024) throw Error('Invalid fixture size')
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'tv-duplicate-alloc-')); let index
  try {
    const root = path.join(base, 'data'); await fs.mkdir(root)
    const body = Buffer.alloc(size, 65), expected = createHash('sha256').update(body).digest('hex')
    for (let i = 0; i < count; i++) await fs.writeFile(path.join(root, `copy-${i}.tmp`), body)
    index = createUnifiedIndex({ directory: path.join(base, 'records'), scan: (target, filename) => buildIndex(target, filename, { probe: async () => ({ allowed: true }) }) })
    configureUnifiedRuntime(index); await index.ensure(root)
    const guardPath = path.resolve(__dirname, '../electron/file-operation-guard.js'), dupPath = path.resolve(__dirname, '../electron/indexed-duplicates.js')
    const guardSource = await fs.readFile(guardPath, 'utf8'), dupSource = await fs.readFile(dupPath, 'utf8')
    const before = 'Buffer.alloc(sample ? 4096 : 1024 * 1024)', after = 'Buffer.alloc(sample ? 4096 : Math.min(item.bytes, 1024 * 1024))'
    assert.ok(guardSource.includes(after))
    const instrument = (source, expression) => source.replace(expression, `(global.__tvHashBufferBytes += (${expression.slice('Buffer.alloc('.length, -1)}), ${expression})`)
    const fixedGuard = load(guardPath, instrument(guardSource.replace(after, before), before)), boundedGuard = load(guardPath, instrument(guardSource, after))
    const engines = { fixed: load(dupPath, dupSource, { './file-operation-guard': fixedGuard }).findIndexedDuplicates,
      bounded: load(dupPath, dupSource, { './file-operation-guard': boundedGuard }).findIndexedDuplicates }, runs = []
    for (const mode of ['fixed', 'bounded', 'bounded', 'fixed']) {
      global.__tvHashBufferBytes = 0
      const started = performance.now(), result = await engines[mode]([root]), elapsedMs = Math.round(performance.now() - started)
      try {
        assert.equal(result.partial, false); assert.equal(result.total, 1); assert.equal(result.groups[0].count, count); assert.equal(result.groups[0].hash, expected)
        assert.equal(result.verification.fullHashFiles, count); assert.equal(result.verification.fullReadBytes, count * size)
        runs.push({ mode, elapsedMs, hashBufferBytesAllocated: global.__tvHashBufferBytes })
      } finally { await result.dispose() }
    }
    delete global.__tvHashBufferBytes
    console.log(JSON.stringify({ syntheticOnly: true, warmFilesystemCache: true, files: count, bytesPerFile: size, fullResultsMatch: true, runs }))
  } finally {
    configureUnifiedRuntime(null); await index?.dispose()
    assert.equal(path.dirname(base), os.tmpdir()); assert.ok(path.basename(base).startsWith('tv-duplicate-alloc-'))
    await fs.rm(base, { recursive: true, force: true })
  }
}
main().catch(error => { console.error(error); process.exitCode = 1 })
