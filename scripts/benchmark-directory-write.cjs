const fs = require('node:fs/promises'), os = require('node:os'), path = require('node:path')
const assert = require('node:assert/strict'), Module = require('node:module'), { createHash } = require('node:crypto')
const modulePath = path.resolve(__dirname, '../electron/unified-index-store.js')
function load(source) {
  const module = new Module(modulePath), original = Module.createRequire(modulePath)
  module.filename = modulePath; module.paths = Module._nodeModulePaths(path.dirname(modulePath)); module.require = original
  module._compile(source, modulePath); return module.exports
}
async function main() {
  const count = Number(process.argv[2] || 200000)
  if (!Number.isSafeInteger(count) || count < 1000 || count > 500000) throw Error('Invalid directory count')
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'tv-directory-write-')), root = path.join(base, 'fixture')
  try {
    const source = (await fs.readFile(modulePath, 'utf8')).replace(/\r\n/g, '\n')
    const old = 'const inserted = addFolder.run(resolved, normalized, parent, ...values).changes\n    const id = folderId.get(resolved).id'
    const candidate = "const result = addFolder.run(resolved, normalized, parent, ...values)\n    const inserted = result.changes\n    const id = inserted ? result.lastInsertRowid : folderId.get(resolved).id\n    if (!Number.isSafeInteger(id) || id < 1) throw Error('目录编号超出安全范围，原记录保持不变。')"
    assert.ok(source.includes(old) || source.includes(candidate))
    const engines = { baseline: load(source.replace(candidate, old)), candidate: load(source.replace(old, candidate)) }, runs = []
    let expected
    for (const mode of ['baseline', 'candidate', 'candidate', 'baseline']) {
      const filename = path.join(base, `index-${runs.length}.sqlite`), start = performance.now(), writer = engines[mode].indexWriter(filename)
      const stat = { size: 7n, dev: 3n, ino: 1n, nlink: 1n, mtimeNs: 1n, ctimeNs: 2n, birthtimeNs: 3n }
      const parent = writer.directory(root, stat)
      for (let i = 0; i < count; i++) {
        const dir = path.join(root, `目录-${i}`), folder = writer.directory(dir, { ...stat, ino: BigInt(i + 2) }, parent)
        if (i % 1000 === 0) writer.file(path.join(dir, 'sample.tmp'), { ...stat, ino: BigInt(i + count + 2) }, folder)
        if (i % 10 === 0) assert.equal(writer.directory(dir, { ...stat, ino: BigInt(i + 2), mtimeNs: 5n }, parent), folder)
      }
      const writeMs = Math.round(performance.now() - start); writer.finish({ root, files: Math.ceil(count / 1000), partial: false })
      const db = engines[mode].openIndex(filename), hash = createHash('sha256')
      try {
        for (const row of db.prepare('SELECT id,path,parent,CAST(mtime AS TEXT) AS mtime,dev,hex(ino) AS ino FROM folders ORDER BY id').iterate()) hash.update(JSON.stringify(row))
        for (const row of db.prepare('SELECT id,folder,name,hex(ino) AS ino FROM files ORDER BY id').iterate()) hash.update(JSON.stringify(row))
      } finally { db.close() }
      const digest = hash.digest('hex'); expected ||= digest; assert.equal(digest, expected)
      runs.push({ mode, writeMs })
    }
    console.log(JSON.stringify({ syntheticOnly: true, directories: count, duplicateRevisits: Math.ceil(count / 10), exactRecordsMatch: true, runs }))
  } finally {
    assert.equal(path.dirname(base), os.tmpdir()); assert.ok(path.basename(base).startsWith('tv-directory-write-'))
    await fs.rm(base, { recursive: true, force: true })
  }
}
main().catch(error => { console.error(error); process.exitCode = 1 })
