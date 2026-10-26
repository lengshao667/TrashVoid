const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const syncFs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const Module = require('node:module')
const { createHash } = require('node:crypto')
const SOURCE_FILES = ['electron/file-storage-state.js', 'electron/unified-index-store.js', 'electron/unified-index-scan.js']
const SOURCE_DIRECTORIES = ['electron', 'src', 'scripts', 'dist', 'public']
const ROOT_FILES = ['package.json', 'pnpm-lock.yaml', 'index.html', 'vite.config.js', 'vite.config.mjs', 'vite.config.ts', 'build/trashvoid.ico']
const hash = value => createHash('sha256').update(value).digest('hex')
async function fileHash(filename) {
  const digest = createHash('sha256')
  for await (const chunk of syncFs.createReadStream(filename)) digest.update(chunk)
  return digest.digest('hex')
}

async function sourceTree(project) {
  const files = {}
  async function visit(relative) {
    const target = path.join(project, relative), stat = await fs.lstat(target).catch(error => { if (error.code === 'ENOENT') return null; throw error })
    if (!stat) return
    if (stat.isSymbolicLink()) throw Error('A frozen source tree cannot contain directory links: ' + relative)
    if (stat.isDirectory()) {
      for (const name of (await fs.readdir(target)).sort()) await visit(path.posix.join(relative.replaceAll('\\', '/'), name))
    } else if (stat.isFile()) files[relative.replaceAll('\\', '/')] = hash(await fs.readFile(target))
    else throw Error('Unsupported source entry: ' + relative)
  }
  for (const relative of [...SOURCE_DIRECTORIES, ...ROOT_FILES]) await visit(relative)
  return Object.fromEntries(Object.entries(files).sort(([a], [b]) => a.localeCompare(b)))
}
async function runtimeFiles(project) {
  const candidates = { node: process.execPath }
  if (process.platform === 'win32') {
    const windows = process.env.SystemRoot || 'C:\\Windows'
    candidates.powershell = path.join(windows, 'System32/WindowsPowerShell/v1.0/powershell.exe')
    candidates.csharpCompiler = path.join(windows, 'Microsoft.NET/Framework64/v4.0.30319/csc.exe')
    candidates.electron = path.join(project, 'node_modules/electron/dist/electron.exe')
  }
  const files = {}
  for (const [name, filename] of Object.entries(candidates)) {
    try { files[name] = { path: filename, sha256: await fileHash(filename) } }
    catch (error) { if (error.code === 'ENOENT' && name !== 'node') files[name] = { path: filename, sha256: null, status: 'not-present' }; else throw error }
  }
  return files
}
async function captureBaseline(project = process.cwd(), parent = os.tmpdir()) {
  project = path.resolve(project); parent = path.resolve(parent)
  if ((await fs.lstat(parent)).isSymbolicLink() || path.resolve(await fs.realpath(parent)).toLowerCase() !== parent.toLowerCase()) throw Error('Baseline parent must be a real local directory')
  const before = await sourceTree(project), runtimes = await runtimeFiles(project)
  for (const required of SOURCE_FILES) assert.equal(typeof before[required], 'string', 'Missing scan dependency: ' + required)
  const directory = await fs.mkdtemp(path.join(parent, 'tv-first-index-source-')), snapshotDirectory = path.join(directory, 'source')
  await fs.writeFile(path.join(directory, 'owner.json'), JSON.stringify({ kind: 'TV-first-index-benchmark-source-v2', project, purpose: 'Frozen scan and UI dependency baseline, not a user-data backup' }), { flag: 'wx' })
  for (const [relative, expected] of Object.entries(before)) {
    const contents = await fs.readFile(path.join(project, relative))
    assert.equal(hash(contents), expected, 'Source changed while freezing: ' + relative)
    const target = path.join(snapshotDirectory, relative)
    await fs.mkdir(path.dirname(target), { recursive: true })
    await fs.writeFile(target, contents, { flag: 'wx' })
  }
  assert.deepEqual(await sourceTree(project), before, 'Source tree changed during capture; do not use this candidate')
  assert.deepEqual(await runtimeFiles(project), runtimes, 'Runtime changed during capture')
  const manifest = { kind: 'TV-first-index-benchmark-source-v2', project, snapshotDirectory, capturedAt: new Date().toISOString(),
    files: before, runtimes, runtimeVersions: { node: process.versions.node, platform: process.platform, arch: process.arch, osRelease: os.release() } }
  const filename = path.join(directory, 'source.json')
  await fs.writeFile(filename, JSON.stringify(manifest, null, 2), { flag: 'wx' })
  await verifyBaseline(manifest)
  return { filename, manifest }
}
async function verifyBaseline(manifest) {
  if (manifest?.kind !== 'TV-first-index-benchmark-source-v2') throw Error('Recapture a v2 baseline: three JS strings do not freeze native helpers and dependencies')
  if (path.basename(manifest.snapshotDirectory || '') !== 'source' || !path.basename(path.dirname(manifest.snapshotDirectory)).startsWith('tv-first-index-source-')) throw Error('Unrecognized source snapshot location')
  assert.deepEqual(await sourceTree(manifest.snapshotDirectory), manifest.files, 'Frozen source files changed; this comparison is invalid')
  assert.deepEqual(await runtimeFiles(manifest.project), manifest.runtimes, 'Runtime changed; this comparison is invalid')
}

// Capture the working implementation before editing, not an older Git revision.
function capture(relative, overrides = {}, source, project = process.cwd()) {
  const filename = path.resolve(project, relative), instance = new Module(filename, module)
  instance.filename = filename; instance.paths = Module._nodeModulePaths(path.dirname(filename))
  const load = Module.createRequire(filename)
  instance.require = id => Object.hasOwn(overrides, id) ? overrides[id] : load(id)
  instance._compile(source ?? syncFs.readFileSync(filename, 'utf8'), filename)
  return instance.exports
}
function implementation(sources = {}, project = process.cwd()) {
  const storage = capture(SOURCE_FILES[0], {}, sources[SOURCE_FILES[0]], project), store = capture(SOURCE_FILES[1], {}, sources[SOURCE_FILES[1]], project)
  const calls = { directoryProbes: 0, siblingBatches: 0, lstat: 0, directoriesWritten: 0, filesWritten: 0 }
  const timings = { directoryProbeMs: 0, siblingProbeMs: 0, lstatWaitMs: 0, directoryOpenMs: 0, enumerationWaitMs: 0, databaseWriteMs: 0, databaseFinalizeMs: 0 }
  async function timed(field, operation) { const began = performance.now(); try { return await operation() } finally { timings[field] += performance.now() - began } }
  const wrappedStorage = { ...storage,
    inspectStoragePath: async (...args) => { calls.directoryProbes++; return timed('directoryProbeMs', () => storage.inspectStoragePath(...args)) },
    readWindowsSiblingStates: async (...args) => { calls.siblingBatches++; return timed('siblingProbeMs', () => storage.readWindowsSiblingStates(...args)) } }
  const wrappedStore = { ...store, indexWriter: (...args) => {
    const writer = store.indexWriter(...args)
    const measured = { ...writer }
    for (const name of ['directory', 'file', 'issue', 'finish']) measured[name] = (...args) => {
      if (name === 'directory') calls.directoriesWritten++
      if (name === 'file') calls.filesWritten++
      const began = performance.now()
      try { return writer[name](...args) } finally { timings[name === 'finish' ? 'databaseFinalizeMs' : 'databaseWriteMs'] += performance.now() - began }
    }
    return measured
  } }
  const io = { ...fs, nativeIndexPassthrough: true,
    lstat: (...args) => { calls.lstat++; return timed('lstatWaitMs', () => fs.lstat(...args)) },
    opendir: async (...args) => {
      const directory = await timed('directoryOpenMs', () => fs.opendir(...args)), iterator = directory[Symbol.asyncIterator]()
      return { [Symbol.asyncIterator]() { return this }, next: () => timed('enumerationWaitMs', () => iterator.next()), return: () => iterator.return() }
    }
  }
  return { storage, store, calls, timings, io, scan: capture(SOURCE_FILES[2], { './file-storage-state': wrappedStorage, './unified-index-store': wrappedStore }, sources[SOURCE_FILES[2]], project).buildIndex }
}
async function run() {
  if (process.argv[2] === '--capture-baseline') {
    const outputOption = process.argv.indexOf('--output-parent')
    const { filename, manifest } = await captureBaseline(process.cwd(), outputOption >= 0 ? process.argv[outputOption + 1] : os.tmpdir())
    console.log(JSON.stringify({ capturedBaseline: filename, files: Object.keys(manifest.files).length, snapshotDirectory: manifest.snapshotDirectory })); return
  }
  const count = Number(process.argv[2] || 8000)
  if (!Number.isSafeInteger(count) || count < 1000 || count > 50000) throw Error('Expected 1000–50000 isolated files')
  let saved
  const baselineOption = process.argv.indexOf('--baseline')
  if (baselineOption >= 0) {
    const filename = path.resolve(process.argv[baselineOption + 1])
    assert.equal(path.basename(filename), 'source.json')
    saved = JSON.parse(await fs.readFile(filename, 'utf8'))
    assert.equal(saved.project, process.cwd()); await verifyBaseline(saved)
  }
  if (!saved) throw Error('Capture and pass --baseline before comparing implementations')
  const currentBefore = await sourceTree(process.cwd()), runtimesBefore = await runtimeFiles(process.cwd())
  const baseline = implementation({}, saved.snapshotDirectory), base = await fs.mkdtemp(path.join(os.tmpdir(), 'tv-first-index-comparison-')), root = path.join(base, 'data')
  try {
    await fs.mkdir(root)
    // Many narrow folders expose serialized directory I/O, plus one wide folder.
    for (let i = 0; i < count; i += 4) {
      const directory = path.join(root, '分组-' + Math.floor(i / 1000), 'folder-' + i)
      await fs.mkdir(directory, { recursive: true })
      await Promise.all(Array.from({ length: Math.min(4, count - i) }, (_, j) => fs.writeFile(path.join(directory, '文件-😀-' + (i + j) + '.tmp'), 'isolated sample')))
    }
    const wide = path.join(root, 'wide'); await fs.mkdir(wide)
    for (let i = 0; i < 256; i++) await fs.writeFile(path.join(wide, i + '.txt'), 'wide sample')
    await fs.link(path.join(wide, '0.txt'), path.join(root, 'hardlink.txt'))
    let digest
    const runs = []
    async function measure(mode, target) {
      for (const name of Object.keys(target.calls)) target.calls[name] = 0
      for (const name of Object.keys(target.timings)) target.timings[name] = 0
      assert.equal((await target.storage.inspectStoragePath(root)).allowed, true)
      const probesBefore = target.storage.storageProbeDiagnostics?.()
      const filename = path.join(base, mode + '-' + runs.length + '.sqlite'), began = performance.now()
      const state = await target.scan(root, filename, { io: target.io, native: !process.argv.includes('--node-only'), profiling: process.argv.includes('--profile-native') })
      const elapsedMs = Math.round(performance.now() - began)
      assert.equal(state.files, count + 257); assert.equal(state.partial, false)
      const reader = target.store.indexReader(filename)
      try {
        const records = [...reader.files()].map(row => JSON.stringify([row.path, row.bytes, row.mtimeNs, row.ctimeNs, row.birthtimeNs, row.fileIdentity, row.links])).sort()
        const directories = [...reader.capacityFolders()].map(row => [row.path, row.mtime]).sort((a, b) => a[0].localeCompare(b[0]))
        const hash = createHash('sha256').update(JSON.stringify([records, directories])).digest('hex')
        digest ||= hash; assert.equal(hash, digest, 'Every path, time, exact file identity and link count must remain identical')
      } finally { reader.close() }
      const result = { mode, elapsedMs, files: state.files, directories: state.directories, scanMethod: state.scanMethod || 'node', calls: { ...target.calls },
        stageTimingsMs: state.timings || null,
        nativeInternals: state.nativeProfile || null, timingScope: 'JS wrapper counters; native internal API stages are unmeasured unless nativeInternals is present',
        cumulativeTimingsMs: Object.fromEntries(Object.entries(target.timings).map(([name, value]) => [name, Math.round(value)])), asyncTimingsOverlap: true,
        nativeProbeBatches: probesBefore ? Object.fromEntries(Object.entries(target.storage.storageProbeDiagnostics()).map(([name, value]) => [name, value - probesBefore[name]])) : undefined }
      runs.push(result); console.log(JSON.stringify(result))
    }
    await measure('before', baseline)
    const optimized = implementation()
    await measure('after', optimized)
    if (process.argv.includes('--balanced')) { await measure('after', optimized); await measure('before', baseline) }
    await verifyBaseline(saved)
    assert.deepEqual(await sourceTree(process.cwd()), currentBefore, 'Candidate source changed during the comparison')
    assert.deepEqual(await runtimeFiles(process.cwd()), runtimesBefore, 'Runtime changed during the comparison')
    const mean = mode => runs.filter(row => row.mode === mode).reduce((sum, row) => sum + row.elapsedMs, 0) / runs.filter(row => row.mode === mode).length
    console.log(JSON.stringify({ passed: true, isolatedFilesOnly: true, actualUserFileChanges: 0, exactRecordsMatch: true,
      warmFilesystemCache: true, storageGuardWarmupExcluded: true, nativeReaderStartupIncluded: true, completeFrozenDependencyTree: true, balancedOrder: process.argv.includes('--balanced'),
      beforeMeanMs: mean('before'), afterMeanMs: mean('after'), improvementPercent: Number(((1 - mean('after') / mean('before')) * 100).toFixed(1)), runs }))
  } finally {
    assert.equal(path.dirname(base), os.tmpdir()); assert.ok(path.basename(base).startsWith('tv-first-index-comparison-'))
    await fs.rm(base, { recursive: true, force: true })
  }
}
if (require.main === module) run().catch(error => { console.error(error); process.exitCode = 1 })
module.exports = { implementation, captureBaseline, verifyBaseline, sourceTree, runtimeFiles }
