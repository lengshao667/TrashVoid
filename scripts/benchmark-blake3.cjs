const fs = require('node:fs/promises'), os = require('node:os'), path = require('node:path'), Module = require('node:module')
const assert = require('node:assert/strict'), { createHash } = require('node:crypto')
const wasm = process.argv.includes('--wasm')
const packagePath = process.env.TV_BLAKE3_PACKAGE || (wasm ? 'D:/Tools/REA-Codex/benchmarks/blake3-eval-1.4.0/node_modules/hash-wasm' : 'D:/Tools/REA-Codex/benchmarks/blake3-eval-1.4.0/node_modules/@napi-rs/blake-hash')
if (!path.isAbsolute(packagePath)) throw Error('An explicit package path is required')
const pkg = require(packagePath), newBlake = async () => wasm ? pkg.createBLAKE3() : new pkg.Blake3Hasher()
const vectors = [
  [0, 'af1349b9f5f9a1a6a0404dea36dcc9499bcb25c9adc112b7cc9a93cae41f3262'],
  [1, '2d3adedff11b61f14c886e35afa036736dcd87a74d27b5c1510225d0f592e213'],
  [1024, '42214739f095a406f3fc83deb889744ac00df831c10daa55189b5d121c855af7'],
  [1025, 'd00278ae47eb27b34faecf67b4fe263f82d5412916c1ffd97c8cb7fb814b8444'],
  [102400, 'bc3e3d41a1146b069abffad3c0d44860cf664390afce4d9661f7902e7943e085']
]
async function run() {
for (const [length, expected] of vectors) {
  const data = Buffer.alloc(length); for (let i = 0; i < length; i++) data[i] = i % 251
  const hash = await newBlake()
  for (let i = 0; i < length; i += 333) hash.update(data.subarray(i, i + 333))
  assert.equal(hash.digest('hex'), expected)
}
if (process.argv.includes('--vectors-only')) { console.log(JSON.stringify({ implementation: wasm ? 'wasm' : 'native', vectorsPassed: vectors.length, node: process.versions.node, electron: process.versions.electron || null })); return }
const memory = Buffer.alloc(8 * 1024 * 1024, 65), memoryRuns = []
for (const mode of ['sha256', 'blake3', 'blake3', 'sha256']) {
  const hash = mode === 'sha256' ? createHash('sha256') : await newBlake(), start = performance.now()
  for (let i = 0; i < 16; i++) for (let offset = 0; offset < memory.length; offset += 256 * 1024) hash.update(memory.subarray(offset, offset + 256 * 1024))
  const ms = Math.round(performance.now() - start); assert.match(hash.digest('hex'), /^[a-f0-9]{64}$/)
  memoryRuns.push({ mode, bytes: memory.length * 16, ms })
}
function load(filename, source, overrides = {}) {
  const m = new Module(filename, module), original = Module.createRequire(filename)
  m.filename = filename; m.paths = Module._nodeModulePaths(path.dirname(filename)); m.require = id => Object.hasOwn(overrides, id) ? overrides[id] : original(id)
  m._compile(source, filename); return m.exports
}
async function main() {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'tv-blake3-bench-')); let index
  try {
    const root = path.join(base, 'data'), count = 8, size = 16 * 1024 * 1024, body = Buffer.alloc(size, 65)
    await fs.mkdir(root)
    for (let i = 0; i < count; i++) await fs.writeFile(path.join(root, `copy-${i}.tmp`), body)
    const sha = createHash('sha256').update(body).digest('hex'), b3 = await newBlake(); b3.update(body); const blake = b3.digest('hex')
    const { createUnifiedIndex } = require('../electron/unified-index'), { configureUnifiedRuntime } = require('../electron/unified-runtime')
    index = createUnifiedIndex({ directory: path.join(base, 'records'), scan: (target, filename) => require('../electron/unified-index-scan').buildIndex(target, filename, { probe: async () => ({ allowed: true }) }) })
    configureUnifiedRuntime(index); await index.ensure(root)
    const guardPath = path.resolve(__dirname, '../electron/file-operation-guard.js'), dupPath = path.resolve(__dirname, '../electron/indexed-duplicates.js')
    const source = await fs.readFile(guardPath, 'utf8'), dupSource = await fs.readFile(dupPath, 'utf8'), before = "const hash = createHash('sha256'), buffer = Buffer.alloc"
    const creation = wasm ? `await require(${JSON.stringify(packagePath)}).createBLAKE3()` : `new (require(${JSON.stringify(packagePath)}).Blake3Hasher)()`
    const after = `const hash = sample ? createHash('sha256') : ${creation}, buffer = Buffer.alloc`
    assert.ok(source.includes(before))
    const guard = load(guardPath, source.replace(before, after)), candidate = load(dupPath, dupSource, { './file-operation-guard': guard }).findIndexedDuplicates
    const engines = { sha256: require(dupPath).findIndexedDuplicates, blake3: candidate }, runs = []; let paths
    for (const mode of ['sha256', 'blake3', 'blake3', 'sha256']) {
      const start = performance.now(), cpu = process.cpuUsage(), result = await engines[mode]([root]), ms = Math.round(performance.now() - start), cpuUsed = process.cpuUsage(cpu)
      try {
        assert.equal(result.partial, false); assert.equal(result.total, 1); assert.equal(result.groups[0].count, count)
        assert.equal(result.groups[0].hash, mode === 'sha256' ? sha : blake)
        assert.equal(result.verification.fullHashFiles, count); assert.equal(result.verification.fullReadBytes, count * size)
        const actual = result.loadCopies(result.groups[0].id, 0).copies.map(row => row.path).sort(); paths ||= actual; assert.deepEqual(actual, paths)
        runs.push({ mode, ms, nodeCpuMs: Math.round((cpuUsed.user + cpuUsed.system) / 1000), fullBytes: result.verification.fullReadBytes })
      } finally { await result.dispose() }
    }
    console.log(JSON.stringify({ implementation: wasm ? 'wasm' : 'native', syntheticOnly: true, warmFilesystemCache: true, vectorsPassed: vectors.length, records: count, bytesPerFile: size,
      node: process.versions.node, electron: process.versions.electron || null, groupsEquivalent: true, memoryRuns, fileRuns: runs }))
  } finally {
    require('../electron/unified-runtime').configureUnifiedRuntime(null); await index?.dispose()
    assert.equal(path.dirname(base), os.tmpdir()); assert.ok(path.basename(base).startsWith('tv-blake3-bench-')); await fs.rm(base, { recursive: true, force: true })
  }
}
await main()
}
run().catch(error => { console.error(error); process.exitCode = 1 })
