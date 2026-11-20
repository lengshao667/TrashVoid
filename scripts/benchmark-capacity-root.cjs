const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const Module = require('node:module')
const { indexWriter, indexReader, stamp, milliseconds } = require('../electron/unified-index-store')
const { scanIndexedCapacity } = require('../electron/indexed-capacity')

async function run() {
  const rootCount = process.argv.includes('--nested-only') ? 0 : 30000, nestedCount = 60000 - rootCount
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'tv-capacity-root-bench-'))
  const root = path.join(base, 'data'), child = path.join(root, 'child'), filename = path.join(base, 'index.sqlite')
  let writer, reader, legacyReader
  try {
    await fs.mkdir(child, { recursive: true })
    const rootStat = await fs.lstat(root, { bigint: true }), stat = await fs.lstat(child, { bigint: true })
    const fileStat = { ...stat, nlink: 1n, size: 4096n, mtimeNs: 1700000000000000123n, ctimeNs: 1700000000000000456n }
    writer = indexWriter(filename)
    const rootId = writer.directory(root, rootStat), childId = writer.directory(child, stat, rootId)
    for (let i = 0; i < Math.max(rootCount, nestedCount); i++) {
      if (i < rootCount) writer.file(path.join(root, `root-${i}.tmp`), { ...fileStat, ino: BigInt(i + 2) }, rootId)
      if (i < nestedCount) writer.file(path.join(child, `nested-${i}.tmp`), { ...fileStat, ino: BigInt(i + rootCount + 2) }, childId)
    }
    writer.finish({ root, rootIdentity: stamp(rootStat), files: rootCount + nestedCount, directories: 2, partial: false }); writer = null
    reader = indexReader(filename)
    const modulePath = path.resolve(__dirname, '../electron/indexed-capacity.js')
    let legacySource = await fs.readFile(modulePath, 'utf8')
    for (const [before, after] of [
      ['let candidateRow, candidateFolder, candidateIno\n', 'let candidateRow, candidateFolder, candidateIno, candidateDetails\n'],
      ['const details = reader.capacityFileDetails(candidateRow.id)', 'const details = candidateDetails || reader.capacityFileDetails(candidateRow.id)'],
      ['reader.capacityFiles(rootId)', 'reader.capacityFiles()'],
      ["const rootFile = holder === rootNode ? node(row.name, folder.prefix + row.name, 'file', timeMs(row.rootMtime)) : null",
        "candidateDetails = holder === rootNode ? reader.capacityFileDetails(row.id) : null\n    const rootFile = holder === rootNode ? node(row.name, folder.prefix + row.name, 'file', timeMs(candidateDetails.mtime)) : null"]
    ]) {
      assert.ok(legacySource.includes(before), 'benchmark baseline must match the current code')
      legacySource = legacySource.replace(before, after)
    }
    const oldModule = new Module(modulePath, module); oldModule.filename = modulePath; oldModule.paths = Module._nodeModulePaths(path.dirname(modulePath))
    oldModule._compile(legacySource, modulePath)
    const storePath = path.resolve(__dirname, '../electron/unified-index-store.js')
    let oldStore = await fs.readFile(storePath, 'utf8')
    const newQuery = "function *capacityFiles(rootFolderId) { yield *db.prepare('SELECT id,folder,name,bytes,links,CASE WHEN folder=? THEN CAST(mtime AS TEXT) END AS rootMtime,CASE WHEN links>1 THEN dev END AS dev,CASE WHEN links>1 THEN ino END AS ino FROM files ORDER BY id').iterate(rootFolderId ?? null) }"
    const oldQuery = "function *capacityFiles() { yield *db.prepare('SELECT id,folder,name,bytes,links,CASE WHEN links>1 THEN dev END AS dev,CASE WHEN links>1 THEN ino END AS ino FROM files ORDER BY id').iterate() }"
    assert.ok(oldStore.includes(newQuery), 'benchmark must reconstruct the previous query')
    oldStore = oldStore.replace(newQuery, oldQuery)
    const oldStoreModule = new Module(storePath, module); oldStoreModule.filename = storePath; oldStoreModule.paths = Module._nodeModulePaths(path.dirname(storePath))
    oldStoreModule._compile(oldStore, storePath)
    legacyReader = oldStoreModule.exports.indexReader(filename)
    const samples = { before: [], after: [] }; let result
    for (let round = 0; round < 3; round++) {
      const outputs = {}
      for (const label of round % 2 ? ['after', 'before'] : ['before', 'after']) {
        let details = 0
        const activeReader = label === 'before' ? legacyReader : reader
        const measuredReader = { ...activeReader, capacityFileDetails(id) { details++; return activeReader.capacityFileDetails(id) } }
        const start = performance.now()
        const value = await (label === 'before' ? oldModule.exports.scanIndexedCapacity : scanIndexedCapacity)(measuredReader, root, { storageProbe: async () => ({ allowed: true }), adviceContext: { apps: [], exclusions: [] } })
        samples[label].push({ elapsedMs: Math.round(performance.now() - start), detailQueries: details })
        outputs[label] = value
      }
      for (const field of ['roots', 'largeCandidates', 'adviceCandidates', 'candidateStats', 'files', 'bytes', 'duplicateLinks', 'partial']) assert.deepEqual(outputs.after[field], outputs.before[field], field)
      result = outputs.after
    }
    assert.equal(result.files, rootCount + nestedCount); assert.equal(result.bytes, (rootCount + nestedCount) * 4096)
    assert.equal(result.roots.length, rootCount + 1); assert.equal(result.duplicateLinks, 0); assert.equal(result.partial, false)
    const rootFile = result.roots.find(row => row.name === 'root-0.tmp')
    if (rootCount) assert.equal(rootFile.mtimeMs, milliseconds(fileStat.mtimeNs))
    assert.ok(result.largeCandidates.every(row => row.mtimeMs === milliseconds(fileStat.mtimeNs) && row.fileIdentity.exact))
    const median = rows => rows.map(row => row.elapsedMs).sort((a, b) => a - b)[1]
    console.log(JSON.stringify({ syntheticOnly: true, rootFiles: rootCount, nestedFiles: nestedCount, samples,
      beforeMedianMs: median(samples.before), afterMedianMs: median(samples.after), equalResults: true, rootRows: result.roots.length }))
  } finally {
    legacyReader?.close(); reader?.close(); try { writer?.close() } catch {}
    assert.equal(path.dirname(base), os.tmpdir()); assert.ok(path.basename(base).startsWith('tv-capacity-root-bench-'))
    await fs.rm(base, { recursive: true, force: true })
  }
}
run().catch(error => { console.error(error); process.exitCode = 1 })
