const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const Module = require('node:module')
const { createHash } = require('node:crypto')
const { buildIndex } = require('../electron/unified-index-scan')
const { indexReader, openIndex } = require('../electron/unified-index-store')
const { inspectStoragePath } = require('../electron/file-storage-state')

async function run() {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'tv-native-win10-bench-'))
  try {
    const root = path.join(base, 'data'), count = 4000
    await fs.mkdir(root)
    for (let start = 0; start < count; start += 20) {
      const folder = path.join(root, `目录-${start}`); await fs.mkdir(folder)
      await Promise.all(Array.from({ length: 20 }, (_, i) => fs.writeFile(path.join(folder, `样本-${start + i}.tmp`), 'fixture')))
    }
    await fs.link(path.join(root, '目录-0', '样本-0.tmp'), path.join(root, '硬链接.tmp'))
    const modulePath = path.resolve(__dirname, '../electron/native-index-scan.js'), original = Module.createRequire(modulePath)
    const source = await fs.readFile(modulePath, 'utf8'), nativePath = path.join(path.dirname(modulePath), 'native-index-reader.cs'), nativeSource = await fs.readFile(nativePath, 'utf8')
    const modified = nativeSource.replace('api-ms-win-core-file-l2-1-4.dll', 'tv-test-missing-metadata-api.dll')
    assert.notEqual(modified, nativeSource)
    const compat = new Module(modulePath, module); compat.filename = modulePath; compat.paths = Module._nodeModulePaths(path.dirname(modulePath))
    compat.require = id => id === 'node:os' ? { ...original(id), release: () => '10.0.19045' }
      : id === 'node:fs/promises' ? { ...original(id), readFile: (target, ...args) => target === nativePath ? Promise.resolve(modified) : fs.readFile(target, ...args) } : original(id)
    compat._compile(source, modulePath)
    assert.equal(compat.exports.supportedHost(), true)
    assert.equal((await inspectStoragePath(root)).allowed, true)
    const initial = await fs.lstat(root, { bigint: true }), runs = []; let expected
    for (const mode of ['ordinary', 'compat', 'compat', 'ordinary']) {
      const filename = path.join(base, `index-${runs.length}.sqlite`), start = performance.now()
      const state = mode === 'ordinary' ? await buildIndex(root, filename, { native: false }) : await compat.exports.scanNativeIndex(root, filename, { initial })
      const elapsedMs = Math.round(performance.now() - start)
      assert.equal(state.files, count + 1); assert.equal(state.partial, false)
      const reader = indexReader(filename), db = openIndex(filename)
      try {
        const files = [...reader.files()].map(({ id, ...row }) => JSON.stringify(row)).sort()
        const folders = db.prepare('SELECT path,CAST(mtime AS TEXT) AS mtime,CAST(ctime AS TEXT) AS ctime,CAST(birth AS TEXT) AS birth,dev,hex(ino) AS ino FROM folders ORDER BY path').all().map(row => JSON.stringify(row))
        const digest = createHash('sha256').update(JSON.stringify([files, folders])).digest('hex')
        expected ||= digest; assert.equal(digest, expected)
      } finally { reader.close(); db.close() }
      runs.push({ mode, elapsedMs })
    }
    console.log(JSON.stringify({ simulatedMissingApi: true, actualOperatingSystem: os.release(), isolatedFiles: count + 1, recordsEquivalent: true, runs }))
  } finally {
    assert.equal(path.dirname(base), os.tmpdir()); assert.ok(path.basename(base).startsWith('tv-native-win10-bench-'))
    await fs.rm(base, { recursive: true, force: true })
  }
}
run().catch(error => { console.error(error); process.exitCode = 1 })
