const fs = require('node:fs/promises'), os = require('node:os'), path = require('node:path')
const assert = require('node:assert/strict'), Module = require('node:module'), { createHash } = require('node:crypto')
const repo = path.resolve(__dirname, '../electron'), nativePath = path.join(repo, 'native-index-scan.js'), scanPath = path.join(repo, 'unified-index-scan.js')
const { indexReader } = require('../electron/unified-index-store')
function load(filename, source, overrides) {
  const instance = new Module(filename, module), original = Module.createRequire(filename)
  instance.filename = filename; instance.paths = Module._nodeModulePaths(repo)
  instance.require = id => Object.hasOwn(overrides, id) ? overrides[id] : original(id)
  instance._compile(source, filename); return instance.exports
}
async function main() {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'tv-project-scan-'))
  try {
    const [nativeSource, scanSource] = await Promise.all([fs.readFile(nativePath, 'utf8'), fs.readFile(scanPath, 'utf8')])
    const noAssembly = { ...fs, readFile: (filename, ...args) => path.basename(filename) === 'native-index-precompiled.json'
      ? Promise.reject(Object.assign(Error('source-only benchmark'), { code: 'ENOENT' })) : fs.readFile(filename, ...args) }
    const fallback = load(scanPath, scanSource, { './native-index-scan': load(nativePath, nativeSource, { 'node:fs/promises': noAssembly }) }).buildIndex
    const engines = { source: fallback, compiled: require(scanPath).buildIndex }, runs = []
    let reference
    for (const mode of ['source', 'compiled', 'compiled', 'source']) {
      const filename = path.join(base, `index-${runs.length}.sqlite`), start = performance.now()
      const state = await engines[mode](repo, filename, { profiling: true })
      const elapsedMs = Math.round(performance.now() - start), reader = indexReader(filename)
      try {
        const files = [...reader.files()].map(({ id, ...row }) => JSON.stringify(row)).sort()
        const folders = [...reader.capacityFolders()].map(row => JSON.stringify([row.path, row.mtime])).sort()
        const digest = createHash('sha256').update(JSON.stringify([files, folders])).digest('hex')
        reference ||= digest; assert.equal(digest, reference, 'Project changed or results differ between runs')
        assert.equal(state.files, files.length); assert.equal(state.scanMethod, 'windows-native-metadata-stream')
      } finally { reader.close() }
      runs.push({ mode, files: state.files, directories: state.directories, partial: state.partial, unreadable: state.unreadable,
        elapsedMs, initializationMs: state.timings.initializationMs })
    }
    console.log(JSON.stringify({ scope: 'project electron source directory', readOnlySource: true, warmFilesystemCache: true, exactRecordsMatch: true, runs }))
  } finally {
    assert.equal(path.dirname(base), os.tmpdir()); assert.ok(path.basename(base).startsWith('tv-project-scan-'))
    await fs.rm(base, { recursive: true, force: true })
  }
}
main().catch(error => { console.error(error); process.exitCode = 1 })
