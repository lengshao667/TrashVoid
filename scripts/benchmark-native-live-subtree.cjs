const fs = require('node:fs/promises'), path = require('node:path'), Module = require('node:module'), assert = require('node:assert/strict')
const { createHash, randomUUID } = require('node:crypto'), { indexReader, openIndex } = require('../electron/unified-index-store')
const { sourceTree } = require('./benchmark-first-index.cjs')

function load(filename, source, overrides) {
  const m = new Module(filename, module), original = Module.createRequire(filename)
  m.filename = filename; m.paths = Module._nodeModulePaths(path.dirname(filename)); m.require = id => Object.hasOwn(overrides, id) ? overrides[id] : original(id)
  m._compile(source, filename); return m.exports
}
async function main() {
  const parent = path.resolve('D:/Tools/REA-Codex/benchmarks'), parentStat = await fs.lstat(parent)
  if (!parentStat.isDirectory() || parentStat.isSymbolicLink() || (await fs.realpath(parent)).toLowerCase() !== parent.toLowerCase()) throw Error('Benchmark parent is not a verified directory')
  const root = path.join(process.env.SystemRoot || 'C:\\Windows', 'WinSxS'), rootStat = await fs.lstat(root, { bigint: true })
  if (!rootStat.isDirectory() || rootStat.isSymbolicLink()) throw Error('Benchmark root is not an ordinary directory')
  const base = await fs.mkdtemp(path.join(parent, 'tv-native-live-')), project = path.resolve(__dirname, '..'), nativePath = path.join(project, 'electron/native-index-scan.js')
  await fs.writeFile(path.join(base, 'owner.json'), JSON.stringify({ kind: 'TV-native-live-benchmark-v1', root, purpose: 'read-only metadata comparison' }), { flag: 'wx' })
  console.log(JSON.stringify({ benchmarkDirectory: base, root, readOnly: true, administratorRequested: false }))
  const before = await sourceTree(project), nativeSource = await fs.readFile(nativePath, 'utf8'), runs = []; let expected
  try {
    for (const mode of ['original', 'merged', 'merged', 'original']) {
      const customFs = { ...fs, readFile: async (filename, ...args) => {
        const value = await fs.readFile(filename, ...args)
        if (path.basename(filename) !== 'native-index-reader.cs') return value
        const original = String(value).replace(/\r\n/g, '\n')
        return (mode === 'merged' ? require('./experimental-native-buffer.cjs')(original, true) : original) + '\n// benchmark source-only\n'
      } }
      const scan = load(nativePath, nativeSource, { 'node:fs/promises': customFs }).scanNativeIndex
      const filename = path.join(base, `snapshot-${randomUUID()}.sqlite`), started = performance.now(); let last = 0
      const initial = await fs.lstat(root, { bigint: true })
      const state = await scan(root, filename, { initial, profiling: true, onProgress: value => {
        if (Date.now() - last >= 15000) { last = Date.now(); console.log(JSON.stringify({ mode, elapsedMs: Math.round(performance.now() - started), files: value.files, directories: value.directories, unreadable: value.unreadable })) }
      } })
      if (!state) throw Error('Native scanner unavailable for this root')
      const scanMs = Math.round(performance.now() - started), db = openIndex(filename), digest = createHash('sha256'); let files = 0
      try {
        for (const row of db.prepare(`SELECT d.path,f.name,f.bytes,CAST(f.mtime AS TEXT) mtime,CAST(f.ctime AS TEXT) ctime,CAST(f.birth AS TEXT) birth,f.dev,hex(f.ino) ino,f.links
          FROM folders d JOIN files f ON f.folder=d.id ORDER BY d.path,f.name`).iterate()) { digest.update(JSON.stringify(row) + '\n'); files++ }
        for (const row of db.prepare('SELECT path,code FROM issues ORDER BY path').iterate()) digest.update(JSON.stringify(row) + '\n')
      } finally { db.close() }
      assert.equal(files, state.files)
      const reader = indexReader(filename)
      try { assert.equal(reader.state.root, root) } finally { reader.close() }
      const value = digest.digest('hex'); expected ||= value
      const same = value === expected
      runs.push({ mode, scanMs, files, directories: state.directories, unreadable: state.unreadable, partial: state.partial, recordsMatchFirst: same,
        lockWaitMs: state.nativeProfile.recordLockWaitMs, pipeMs: state.nativeProfile.pipeWriteMs, frames: state.nativeProfile.outputFramesBeforeDone,
        helperPeakBytes: state.nativeProfile.helperPeakWorkingSetBytes, snapshot: path.basename(filename) })
      console.log(JSON.stringify(runs.at(-1)))
      if (!same) throw Error('Live directory contents or metadata changed; timing comparison is invalid')
    }
    assert.deepEqual(await sourceTree(project), before, 'Source changed during comparison')
    await fs.writeFile(path.join(base, 'report.json'), JSON.stringify({ kind: 'TV-native-live-benchmark-v1', root, readOnly: true, administratorRequested: false,
      osCacheWasNotCleared: true, sourcesUnchanged: true, recordsMatch: true, runs }, null, 2), { flag: 'wx' })
    console.log(JSON.stringify({ passed: true, benchmarkDirectory: base, recordsMatch: true, runs }))
  } catch (error) {
    await fs.writeFile(path.join(base, 'failure.json'), JSON.stringify({ message: error.message, runs }, null, 2), { flag: 'wx' }).catch(() => {})
    throw error
  }
}
main().catch(error => { console.error(error); process.exitCode = 1 })
