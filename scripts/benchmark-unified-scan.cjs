const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const path = require('node:path')
const os = require('node:os')
const Module = require('node:module')
const { execFileSync } = require('node:child_process')
const { createHash } = require('node:crypto')
const { buildIndex } = require('../electron/unified-index-scan')
const { indexReader } = require('../electron/unified-index-store')
const { inspectStoragePath } = require('../electron/file-storage-state')

// Compare the unchanged committed implementation against the working tree on
// the same explicit temporary sample tree, not a real user volume.
function baselineModule(relative, overrides = {}) {
  const filename = path.resolve(relative), instance = new Module(filename, module)
  instance.filename = filename; instance.paths = Module._nodeModulePaths(path.dirname(filename))
  const load = Module.createRequire(filename)
  instance.require = id => Object.hasOwn(overrides, id) ? overrides[id] : load(id)
  instance._compile(execFileSync('git', ['show', 'HEAD:' + relative], { encoding: 'utf8' }), filename)
  return instance.exports
}
async function run() {
  const count = Number(process.argv[2] || 8000)
  if (!Number.isSafeInteger(count) || count < 1000 || count > 100000) throw Error('Expected 1000–100000 isolated sample files')
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'tv-scan-comparison-')), root = path.join(base, 'samples')
  const oldStore = baselineModule('electron/unified-index-store.js')
  const oldStorage = baselineModule('electron/file-storage-state.js')
  const oldScan = baselineModule('electron/unified-index-scan.js', { './unified-index-store': oldStore, './file-storage-state': oldStorage }).buildIndex
  try {
    await fs.mkdir(root)
    for (let start = 0; start < count; start += 100) {
      const directory = path.join(root, 'sample-folder-' + start)
      await fs.mkdir(directory)
      await Promise.all(Array.from({ length: Math.min(100, count - start) }, (_, i) => fs.writeFile(path.join(directory, '文件-' + (start + i) + '.tmp'), 'synthetic sample')))
    }
    await fs.link(path.join(root, 'sample-folder-0', '文件-0.tmp'), path.join(root, 'hardlink.tmp'))
    assert.equal((await inspectStoragePath(root)).allowed, true)
    const runs = []
    let digest
    for (const mode of ['baseline', 'optimized', 'optimized', 'baseline']) {
      assert.equal((await (mode === 'baseline' ? oldStorage.inspectStoragePath : inspectStoragePath)(root)).allowed, true)
      const filename = path.join(base, 'run-' + runs.length + '.sqlite'), start = performance.now()
      const state = await (mode === 'baseline' ? oldScan : buildIndex)(root, filename)
      const elapsedMs = Math.round(performance.now() - start)
      assert.equal(state.files, count + 1); assert.equal(state.partial, false)
      const reader = indexReader(filename)
      try {
        const records = [...reader.files()].map(row => JSON.stringify([row.path, row.bytes, row.mtimeNs, row.ctimeNs, row.birthtimeNs, row.fileIdentity.dev, row.fileIdentity.ino, row.links])).sort()
        const hash = createHash('sha256').update(records.join('\n')).digest('hex')
        digest ||= hash; assert.equal(hash, digest, 'names, exact identities, times and every hardlink path must match')
      } finally { reader.close() }
      runs.push({ mode, elapsedMs }); console.log(JSON.stringify({ checkpoint: 'scan-comparison', mode, elapsedMs }))
    }
    const mean = mode => runs.filter(run => run.mode === mode).reduce((sum, run) => sum + run.elapsedMs, 0) / 2
    console.log(JSON.stringify({ passed: true, isolatedSamplesOnly: true, warmFilesystemCache: true, nativeWindowsStorageChecks: process.platform === 'win32',
      files: count + 1, runs, improvementPercent: Number(((1 - mean('optimized') / mean('baseline')) * 100).toFixed(1)),
      sameExactRecords: true, fixtureRemoved: true }))
  } finally {
    assert.equal(path.dirname(base), os.tmpdir()); assert.ok(path.basename(base).startsWith('tv-scan-comparison-'))
    await fs.rm(base, { recursive: true, force: true })
  }
}
run().catch(error => { console.error(error); process.exitCode = 1 })
