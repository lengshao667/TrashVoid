const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const Module = require('node:module')
const { createHash } = require('node:crypto')
const repo = path.resolve(__dirname, '../electron')
const { indexReader, openIndex, indexWriter } = require('../electron/unified-index-store')

function load(filename, source, overrides = {}) {
  const target = path.join(repo, filename), instance = new Module(target, module), original = Module.createRequire(target)
  instance.filename = target; instance.paths = Module._nodeModulePaths(repo)
  instance.require = id => Object.hasOwn(overrides, id) ? overrides[id] : original(id)
  instance._compile(source, target); return instance.exports
}
async function main() {
  const count = Number(process.argv[2] || 2000), parent = path.resolve(process.argv[3] || os.tmpdir())
  if (!Number.isSafeInteger(count) || count < 1000 || count > 30000 || count % 20) throw Error('Sample count must be a multiple of 20 from 1000 to 30000')
  if ((await fs.realpath(parent)).toLowerCase() !== parent.toLowerCase()) throw Error('Benchmark parent must resolve to itself')
  if (process.env.TV_BENCH_AFFINITY_GATE) {
    const gate = path.resolve(process.env.TV_BENCH_AFFINITY_GATE)
    if (path.dirname(gate).toLowerCase() !== parent.toLowerCase() || path.basename(gate) !== 'affinity-ready') throw Error('Invalid benchmark affinity gate')
    let ready = false
    for (let i = 0; i < 200 && !ready; i++) { ready = await fs.access(gate).then(() => true, () => false); if (!ready) await new Promise(resolve => setTimeout(resolve, 50)) }
    if (!ready) throw Error('Benchmark affinity was not confirmed')
  }
  const base = await fs.mkdtemp(path.join(parent, 'tv-prewarm-lab-')), root = path.join(base, 'data')
  try {
    await fs.mkdir(root)
    const bufferMode = ['buffers', 'local-records-dirs', 'merge-records-dirs'].includes(process.argv[4])
    const smallCount = bufferMode ? Math.floor(count / 6) : 0
    let expectedFolders = 1
    for (let start = 0; start < count;) {
      const groupSize = bufferMode ? (start < smallCount ? 1 : 100) : 20
      const folder = path.join(root, `folder-${start}`); await fs.mkdir(folder)
      const actual = Math.min(groupSize, count - start)
      await Promise.all(Array.from({ length: actual }, (_, i) => fs.writeFile(path.join(folder, `样本-${start + i}.tmp`), 'isolated')))
      expectedFolders++; start += actual
    }
    if (bufferMode) for (let i = 0; i < smallCount; i++) { await fs.mkdir(path.join(root, `empty-${i}`)); expectedFolders++ }
    await fs.link(path.join(root, 'folder-0', '样本-0.tmp'), path.join(root, 'hardlink.tmp'))
    const [nativeSource, scopedSource, scanSource, storageSource] = await Promise.all(['native-index-scan.js', 'scoped-index-scan.js', 'unified-index-scan.js', 'file-storage-state.js'].map(name => fs.readFile(path.join(repo, name), 'utf8')))
    const gate = 'options.native !== false && io === fs && probe === inspectStoragePath && scopes.length === 1 && key(scopes[0]) === key(root)'
    assert.ok(scopedSource.includes(gate))
    const runs = []; let digest
    const profiling = ['profile', 'probe', 'paths', 'buffers', 'scope-write', 'local-records', 'local-records-dirs', 'merge-records-dirs'].includes(process.argv[4])
    const scenarios = process.argv[4] === 'matrix' ? [8, 4, 2, 1, 1, 2, 4, 8].map(concurrency => ({ mode: 'prewarm', concurrency }))
      : process.argv[4] === 'probe' ? ['source-probe', 'compiled-probe', 'compiled-probe', 'source-probe'].map(mode => ({ mode, concurrency: 8 }))
      : process.argv[4] === 'paths' ? ['original-path', 'candidate-path', 'candidate-path', 'original-path'].map(mode => ({ mode, concurrency: 8 }))
      : process.argv[4] === 'scope-write' ? ['original-write', 'candidate-write', 'candidate-write', 'original-write'].map(mode => ({ mode, concurrency: 8 }))
      : process.argv[4] === 'merge-records-dirs' ? ['original-records', 'merge-records', 'merge-records', 'original-records'].map(mode => ({ mode, concurrency: 8 }))
      : process.argv[4] === 'local-records-dirs' ? ['original-records', 'local-records', 'local-records', 'original-records'].map(mode => ({ mode, concurrency: 8 }))
      : process.argv[4] === 'local-records' ? ['original-records', 'local-records', 'local-records', 'original-records'].map(mode => ({ mode, concurrency: 8 }))
      : bufferMode ? [262144, 16384, 65536, 4096, 4096, 65536, 16384, 262144].map(bytes => ({ mode: `buffer-${bytes}`, concurrency: 8 }))
      : ['baseline', 'prewarm', 'prewarm', 'baseline'].map(mode => ({ mode, concurrency: 8 }))
    for (const { mode, concurrency } of scenarios) {
      let prepared = false, profile
      const outer = { directoryMs: 0, fileMs: 0, issueMs: 0, countsMs: 0, finishMs: 0 }
      const sync = require('node:fs'), withoutAssembly = { ...sync, readFileSync: (target, ...args) => String(target).endsWith('storage-probe-precompiled.json')
        ? (() => { throw Object.assign(Error('source-only benchmark'), { code: 'ENOENT' }) })() : sync.readFileSync(target, ...args) }
      const storage = load('file-storage-state.js', storageSource, mode === 'source-probe' ? { 'node:fs': withoutAssembly } : {})
      let selectedNative = nativeSource
      if (mode === 'candidate-path') {
        for (const [before, after] of [
          ['const targetPath = target => {', 'const targetPath = (target, constructed = false) => {'],
          ['const resolved = path.resolve(target), normalized = fold(resolved)', 'const resolved = constructed ? target : path.resolve(target), normalized = fold(resolved)'],
          ['const location = targetPath(target), stat = nativeStat(row)', 'const location = targetPath(target, true), stat = nativeStat(row)']
        ]) { assert.ok(selectedNative.includes(before)); selectedNative = selectedNative.replace(before, after) }
      }
      const customFs = mode.startsWith('buffer-') || mode.endsWith('-records') ? { ...fs, readFile: async (name, ...args) => {
        const value = await fs.readFile(name, ...args)
        if (path.basename(name) !== 'native-index-reader.cs') return value
        if (mode.endsWith('-records')) return (mode === 'original-records' ? String(value) : require('./experimental-native-buffer.cjs')(String(value), mode === 'merge-records')) + '\n// benchmark source-only\n'
        const source = String(value), replacement = `const int BulkBufferBytes = ${mode.slice('buffer-'.length)};`
        assert.ok(source.includes('const int BulkBufferBytes = 256 * 1024;'))
        return source.replace('const int BulkBufferBytes = 256 * 1024;', replacement)
      } } : fs
      const native = load('native-index-scan.js', selectedNative, { './file-storage-state': storage, 'node:fs/promises': customFs })
      const tracked = { ...native, prepareNativeIndex: async (...args) => { prepared = true; return native.prepareNativeIndex(...args) },
        scanNativeIndex: async (target, output, options) => {
          const state = await native.scanNativeIndex(target, output, { ...options, profiling })
          if (profiling && state) profile = { timingsAfterHandoff: state.timings, native: state.nativeProfile }
          return state
        } }
      const scan = load('unified-index-scan.js', scanSource, { './file-storage-state': storage, './native-index-scan': tracked })
      let selectedScoped = mode === 'baseline' ? scopedSource.replace(gate, 'false') : scopedSource
      if (mode === 'candidate-write') {
        const before = "const write = async (name, ...args) => {\n    try { return await writer[name](...args) }\n    catch (error) { error.indexWriteFailure = true; throw error }\n  }"
        const after = "const write = (name, ...args) => {\n    const fail = error => { error.indexWriteFailure = true; throw error }\n    try { const value = writer[name](...args); return value && typeof value.then === 'function' ? Promise.resolve(value).catch(fail) : value }\n    catch (error) { return fail(error) }\n  }"
        assert.ok(selectedScoped.includes(before)); selectedScoped = selectedScoped.replace(before, after)
      }
      const scoped = load('scoped-index-scan.js', selectedScoped,
        { './file-storage-state': storage, './unified-index-scan': scan, './native-index-scan': tracked })
      const filename = path.join(base, `scan-${runs.length}.sqlite`), before = performance.now()
      const options = { scopes: [root], concurrency }
      if (profiling) options.writerFactory = target => {
        const writer = indexWriter(target), measured = { ...writer }
        for (const name of ['directory', 'file', 'issue', 'counts', 'finish']) measured[name] = (...args) => {
          const started = performance.now()
          try { return writer[name](...args) } finally { outer[name + 'Ms'] += performance.now() - started }
        }
        return measured
      }
      const state = await scoped.buildScopedIndex(root, filename, options)
      const elapsedMs = Math.round(performance.now() - before)
      assert.equal(state.files, count + 1); assert.equal(state.partial, false); assert.equal(prepared, mode !== 'baseline')
      const reader = indexReader(filename)
      try {
        const rows = [...reader.files()].map(row => JSON.stringify([row.path, row.bytes, row.mtimeNs, row.ctimeNs, row.birthtimeNs, row.fileIdentity, row.links])).sort()
        const db = openIndex(filename)
        let directories
        try { directories = db.prepare('SELECT id,parent,path,CAST(mtime AS TEXT) AS mtime,CAST(ctime AS TEXT) AS ctime,CAST(birth AS TEXT) AS birth,dev,hex(ino) AS ino FROM folders').all() }
        finally { db.close() }
        const byId = new Map(directories.map(row => [row.id, row.path]))
        const folders = directories.map(row => JSON.stringify([row.path, row.parent == null ? null : byId.get(row.parent), row.mtime, row.ctime, row.birth, row.dev, row.ino])).sort()
        assert.equal(folders.length, expectedFolders)
        const value = createHash('sha256').update(JSON.stringify([rows, folders])).digest('hex'); digest ||= value; assert.equal(value, digest)
      } finally { reader.close() }
      if (profiling) assert.ok(profile?.native?.measured)
      runs.push({ mode, concurrency, elapsedMs, ...(profiling ? { profile, outer } : {}) })
    }
    console.log(JSON.stringify({ syntheticOnly: true, warmFilesystemCache: true, freshAttributeHelperEachRun: true, profiling, files: count + 1, exactRecordsMatch: true, runs, passed: true }))
  } finally {
    assert.equal(path.dirname(path.resolve(base)).toLowerCase(), parent.toLowerCase()); assert.equal((await fs.realpath(base)).toLowerCase(), path.resolve(base).toLowerCase()); assert.ok(path.basename(base).startsWith('tv-prewarm-lab-'))
    await fs.rm(base, { recursive: true, force: true })
  }
}
main().catch(error => { console.error(error); process.exitCode = 1 })
