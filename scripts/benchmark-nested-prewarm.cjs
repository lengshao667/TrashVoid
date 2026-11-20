const fs = require('node:fs/promises'), os = require('node:os'), path = require('node:path')
const assert = require('node:assert/strict'), Module = require('node:module'), { createHash } = require('node:crypto')
const filename = path.resolve(__dirname, '../electron/scoped-index-scan.js'), { indexReader } = require('../electron/unified-index-store')
async function main() {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'tv-nested-prewarm-')), root = path.join(base, 'data'), target = path.join(root, 'a', 'b', 'c', 'nested')
  try {
    await fs.mkdir(target, { recursive: true })
    for (let i = 0; i < 2000; i += 20) {
      const dir = path.join(target, `folder-${i}`); await fs.mkdir(dir)
      await Promise.all(Array.from({ length: 20 }, (_, n) => fs.writeFile(path.join(dir, `sample-${i + n}.tmp`), 'fixture')))
    }
    const source = (await fs.readFile(filename, 'utf8')).replace(/\r\n/g, '\n')
    const added = "        if (!preparation && initialScope.isDirectory() && options.native !== false && io === fs && probe === inspectStoragePath) {\n          preparation = require('./native-index-scan').prepareNativeIndex({ signal }).catch(() => null)\n        }\n"
    const marker = '        const parent = key(target) === key(root) ? null : await parentDirectory(path.dirname(target))'
    assert.ok(source.includes(marker)); assert.ok(source.includes('  const preparation ='))
    const original = Module.createRequire(filename), instance = new Module(filename, module)
    instance.filename = filename; instance.paths = Module._nodeModulePaths(path.dirname(filename)); instance.require = original
    instance._compile(source.replace('  const preparation =', '  let preparation =').replace(marker, added + marker), filename)
    const engines = { baseline: require(filename).buildScopedIndex, optimized: instance.exports.buildScopedIndex }, runs = []
    let digest
    for (const mode of ['baseline', 'optimized', 'optimized', 'baseline', 'optimized', 'baseline', 'baseline', 'optimized']) {
      const record = path.join(base, `index-${runs.length}.sqlite`), start = performance.now()
      const state = await engines[mode](root, record, { scopes: [target] }), elapsedMs = Math.round(performance.now() - start)
      const reader = indexReader(record)
      try {
        const files = [...reader.files()].map(({ id, ...row }) => JSON.stringify(row)).sort()
        assert.equal(files.length, 2000); assert.equal(state.partial, false)
        const directories = [...reader.capacityFolders()]
        const paths = new Map(directories.map(row => [row.id, row.path]))
        const folders = directories.map(row => JSON.stringify([row.path, row.parent == null ? null : paths.get(row.parent), row.mtime])).sort()
        const value = createHash('sha256').update(JSON.stringify([files, folders])).digest('hex'); digest ||= value; assert.equal(value, digest)
      } finally { reader.close() }
      runs.push({ mode, elapsedMs, files: state.files })
    }
    console.log(JSON.stringify({ syntheticOnly: true, warmFilesystemCache: true, exactFileAndDirectoryRecordsMatch: true, runs }))
  } finally {
    assert.equal(path.dirname(base), os.tmpdir()); assert.ok(path.basename(base).startsWith('tv-nested-prewarm-'))
    await fs.rm(base, { recursive: true, force: true })
  }
}
main().catch(error => { console.error(error); process.exitCode = 1 })
