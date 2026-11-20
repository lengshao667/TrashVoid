const fs = require('node:fs/promises'), os = require('node:os'), path = require('node:path')
const assert = require('node:assert/strict'), Module = require('node:module'), { createHash } = require('node:crypto')
const { indexWriter, indexReader, stamp } = require('../electron/unified-index-store')
const modulePath = path.resolve(__dirname, '../electron/indexed-capacity.js')
function load(source) {
  const instance = new Module(modulePath), original = Module.createRequire(modulePath)
  instance.filename = modulePath; instance.paths = Module._nodeModulePaths(path.dirname(modulePath)); instance.require = original
  instance._compile(source, modulePath); return instance.exports.scanIndexedCapacity
}
async function main() {
  const count = Number(process.argv[2] || 100000)
  if (!Number.isSafeInteger(count) || count < 1000 || count > 300000 || count % 100) throw Error('Directory count must be divisible by 100')
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'tv-capacity-parent-')), root = path.join(base, 'data'), filename = path.join(base, 'index.sqlite')
  let writer, reader
  try {
    await fs.mkdir(root)
    const source = (await fs.readFile(modulePath, 'utf8')).replace(/\r\n/g, '\n')
    const oldInsert = 'folders.set(row.id, { value, parent: row.parent, prefix: row.path.endsWith(path.sep) ? row.path : row.path + path.sep }); paths.set(folderKey, value)'
    const newInsert = 'folders.set(row.id, { value, parent: row.parent, folderKey, prefix: row.path.endsWith(path.sep) ? row.path : row.path + path.sep }); paths.set(folderKey, value)'
    const oldLoop = "for (const { value, parent } of folders.values()) {\n    if (signal?.aborted) break\n    if (value === rootNode) continue\n    const holder = folders.get(parent)?.value || paths.get(key(path.dirname(value.path)))\n    if (!holder || holder === value || key(path.dirname(value.path)) !== key(holder.path))"
    const newLoop = "for (const { value, parent } of folders.values()) {\n    if (signal?.aborted) break\n    if (value === rootNode) continue\n    const expectedParent = key(path.dirname(value.path)), parentEntry = folders.get(parent)\n    const holder = parentEntry?.value || paths.get(expectedParent)\n    if (!holder || holder === value || (parentEntry ? parentEntry.folderKey : expectedParent) !== expectedParent)"
    assert.ok(source.includes(oldInsert) || source.includes(newInsert)); assert.ok(source.includes(oldLoop) || source.includes(newLoop))
    const instrument = text => text.replace('  for (const { value, parent } of folders.values()) {', '  global.__tvParentStarted = performance.now()\n  for (const { value, parent } of folders.values()) {')
      .replace('  for (const row of reader.capacityFiles(rootId)) {', '  global.__tvParentMs = performance.now() - global.__tvParentStarted\n  for (const row of reader.capacityFiles(rootId)) {')
    const before = instrument(source.replace(newInsert, oldInsert).replace(newLoop, oldLoop))
    const after = instrument(source.replace(oldInsert, newInsert).replace(oldLoop, newLoop))
    const engines = { baseline: load(before), candidate: load(after) }
    const rootStat = await fs.lstat(root, { bigint: true }), stat = { ...rootStat, size: 1n, nlink: 1n, mtimeNs: 1000000000n, ctimeNs: 2000000000n, birthtimeNs: 3000000000n }
    writer = indexWriter(filename)
    const rootId = writer.directory(root, rootStat)
    for (let group = 0; group < 100; group++) {
      const groupPath = path.join(root, `group-${group}`), groupId = writer.directory(groupPath, { ...stat, ino: BigInt(group + 1) }, rootId)
      for (let index = 0; index < count / 100; index++) {
        const n = group * count / 100 + index, folderPath = path.join(groupPath, `folder-${n}`), folderId = writer.directory(folderPath, { ...stat, ino: BigInt(n + 101) }, groupId)
        for (let f = 0; f < 3; f++) writer.file(path.join(folderPath, `file-${f}.tmp`), { ...stat, size: BigInt((n + f) % 100), ino: BigInt(1000 + count + 3 * n + f) }, folderId)
      }
    }
    writer.finish({ root, rootIdentity: stamp(rootStat), files: count * 3, partial: false }); writer = null
    reader = indexReader(filename)
    const runs = []; let expected
    for (const mode of ['baseline', 'candidate', 'candidate', 'baseline']) {
      global.gc?.()
      let previous = performance.now(), maxGap = 0
      const timer = setInterval(() => { const now = performance.now(); maxGap = Math.max(maxGap, now - previous); previous = now }, 10)
      let result
      try { result = await engines[mode](reader, root, { storageProbe: async () => ({ allowed: true }), adviceContext: { apps: [], exclusions: [] } }); await new Promise(resolve => setTimeout(resolve, 15)) } finally { clearInterval(timer) }
      const { elapsedMs: ignored, timings, ...stable } = result
      const digest = createHash('sha256').update(JSON.stringify(stable)).digest('hex'); expected ||= digest; assert.equal(digest, expected)
      assert.equal(result.files, count * 3); assert.equal(result.directories, count + 101); assert.equal(result.partial, false)
      runs.push({ mode, elapsedMs: ignored, traversalMs: timings.traversalMs, finalizationMs: timings.finalizationMs, parentAssemblyMs: Math.round(global.__tvParentMs), maxEventLoopGapMs: Math.round(maxGap) })
    }
    delete global.__tvParentStarted; delete global.__tvParentMs
    console.log(JSON.stringify({ syntheticOnly: true, files: count * 3, directories: count + 101, allResultsIdentical: true, runs }))
  } finally {
    reader?.close(); try { writer?.close() } catch {}
    assert.equal(path.dirname(base), os.tmpdir()); assert.ok(path.basename(base).startsWith('tv-capacity-parent-'))
    await fs.rm(base, { recursive: true, force: true })
  }
}
main().catch(error => { console.error(error); process.exitCode = 1 })
