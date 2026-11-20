const fs = require('node:fs/promises'), os = require('node:os'), path = require('node:path')
const assert = require('node:assert/strict'), Module = require('node:module'), { createHash } = require('node:crypto')
const filename = path.resolve(__dirname, '../electron/unified-index-store.js')
function load(source) {
  const instance = new Module(filename), original = Module.createRequire(filename)
  instance.filename = filename; instance.paths = Module._nodeModulePaths(path.dirname(filename)); instance.require = original
  instance._compile(source, filename); return instance.exports
}
async function main() {
  const count = Number(process.argv[2] || 200000)
  if (!Number.isSafeInteger(count) || count < 1000 || count > 1000000 || count % 100) throw Error('Invalid sample count')
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'tv-search-folding-')), root = path.join(base, 'PROJECT_资料')
  try {
    const source = (await fs.readFile(filename, 'utf8')).replace(/\r\n/g, '\n')
    const original = "      for (const row of rows) {\n        if (needle && !(row.path + (row.path.endsWith(path.sep) ? '' : path.sep) + row.name).toLowerCase().includes(needle)) continue"
    const replacement = "      const prefixes = needle ? new Map() : null\n      for (const row of rows) {\n        if (needle) {\n          let prefix = prefixes.get(row.path)\n          if (prefix === undefined) { prefix = (row.path + (row.path.endsWith(path.sep) ? '' : path.sep)).toLowerCase(); prefixes.set(row.path, prefix) }\n          if (!prefix.includes(needle) && !(prefix + row.name.toLowerCase()).includes(needle)) continue\n        }"
    const oldColumns = 'SELECT f.id,f.bytes,d.path,f.name FROM files f JOIN folders d'
    const newColumns = "SELECT ${needle ? 'f.id,f.bytes,d.path,f.name' : 'f.id,f.bytes'} FROM files f JOIN folders d"
    let baseline, candidate
    if (process.argv[3] === 'projection') {
      assert.ok(source.includes(oldColumns) || source.includes(newColumns))
      baseline = source.replace(newColumns, oldColumns); candidate = source.replace(oldColumns, newColumns)
    } else {
      assert.ok(source.includes(replacement)); baseline = source.replace(replacement, original); candidate = source
    }
    const engines = { baseline: load(baseline), candidate: load(candidate) }, snapshot = path.join(base, 'index.sqlite')
    const stat = { size: 9n, dev: 1n, ino: 1n, nlink: 1n, mtimeNs: 1n, ctimeNs: 1n, birthtimeNs: 1n }
    const writer = engines.baseline.indexWriter(snapshot), parent = writer.directory(root, stat)
    let folderId
    for (let i = 0; i < count; i++) {
      const folder = Math.floor(i / 100)
      if (i % 100 === 0) folderId = writer.directory(path.join(root, `目录-${folder}-ΟΣ`), stat, parent)
      const name = i % 5 === 0 ? `ΣAMPLE-${i}.文件` : `Example-${i}.tmp`
      writer.file(path.join(root, `目录-${folder}-ΟΣ`, name), { ...stat, ino: BigInt(i + 2) }, folderId)
    }
    writer.finish({ root, files: count, partial: false })
    const queries = ['example-19', 'project_', 'σample', '目录-1', 'not-found', '', 'ος' + path.sep + 'σa']
    const expected = new Map(), runs = []
    for (const mode of ['baseline', 'candidate', 'candidate', 'baseline']) {
      const reader = engines[mode].indexReader(snapshot)
      try {
        for (const query of queries) {
          const start = performance.now(), hash = createHash('sha256'); let matches = 0, scanned = 0
          for (const row of reader.searchFiles(root, { query, yieldProgress: true })) {
            if (row.batchComplete) scanned = row.scanned
            else { hash.update(`${row.id}:${row.bytes}\n`); matches++ }
          }
          const elapsedMs = Math.round(performance.now() - start), value = hash.digest('hex')
          assert.equal(scanned, count)
          if (expected.has(query)) assert.deepEqual({ matches, value }, expected.get(query)); else expected.set(query, { matches, value })
          runs.push({ mode, query, matches, elapsedMs })
        }
      } finally { reader.close() }
    }
    console.log(JSON.stringify({ syntheticOnly: true, records: count, exactMatchesAndProgress: true, runs }))
  } finally {
    assert.equal(path.dirname(base), os.tmpdir()); assert.ok(path.basename(base).startsWith('tv-search-folding-'))
    await fs.rm(base, { recursive: true, force: true })
  }
}
main().catch(error => { console.error(error); process.exitCode = 1 })
