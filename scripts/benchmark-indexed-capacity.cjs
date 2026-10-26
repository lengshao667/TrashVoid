const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const path = require('node:path')
const os = require('node:os')
const { indexWriter, indexReader, stamp } = require('../electron/unified-index-store')
const { scanCapacity } = require('../electron/capacity-scanner')

async function run() {
  const count = Number(process.argv[2] || 100000)
  if (!Number.isSafeInteger(count) || count < 1000) throw Error('Expected at least 1000 synthetic file records')
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'qa-capacity-index-benchmark-')), root = path.join(base, 'data'), filename = path.join(base, 'records.sqlite')
  await fs.mkdir(root)
  let writer, reader
  try {
    const rootStat = await fs.lstat(root, { bigint: true }), stat = { ...rootStat, size: 4096n, nlink: 1n }
    writer = indexWriter(filename)
    const rootId = writer.directory(root, rootStat)
    let folder, target
    for (let i = 0; i < count; i++) {
      if (i % 100 === 0) { target = path.join(root, 'folder-' + Math.floor(i / 100)); folder = writer.directory(target, { ...stat, ino: 10000000n + BigInt(i) }, rootId) }
      writer.file(path.join(target, 'file-' + i + '.tmp'), { ...stat, ino: 100n + BigInt(i) }, folder)
    }
    writer.finish({ root, rootIdentity: stamp(rootStat), files: count, directories: Math.ceil(count / 100) + 1, unreadable: 0, linksSkipped: 0, permissions: 0, partial: false, scannedAt: new Date().toISOString() }); writer = null
    reader = indexReader(filename)
    const calls = { lstat: 0, children: 0 }
    const filesystem = { lstat: async target => { calls.lstat++; return reader.stat(target) }, opendir: async target => { calls.children++; return { async *[Symbol.asyncIterator]() { for (const row of reader.children(target)) yield { name: row.name, isDirectory: () => row.kind === 'directory', isSymbolicLink: () => false } } } } }
    const started = performance.now()
    const legacy = await scanCapacity(root, { filesystem, storageProbe: async () => ({ allowed: true }), describeRows: false, adviceContext: { apps: [], exclusions: [] } })
    const legacyMs = Math.round(performance.now() - started)
    assert.equal(legacy.files, count); assert.equal(legacy.bytes, count * 4096)
    const result = { syntheticOnly: true, records: count, legacyMs, legacyMetadataLookups: calls.lstat, legacyDirectoryQueries: calls.children, logicalBytes: legacy.bytes }
    if (!process.argv.includes('--baseline-only')) {
      const { scanIndexedCapacity } = require('../electron/indexed-capacity')
      const began = performance.now(), fast = await scanIndexedCapacity(reader, root, { adviceContext: { apps: [], exclusions: [] } })
      result.indexedMs = Math.round(performance.now() - began)
      assert.equal(fast.files, legacy.files); assert.equal(fast.bytes, legacy.bytes); assert.equal(fast.directories, legacy.directories)
      assert.deepEqual(fast.roots.map(row => [row.path, row.bytes, row.files]).sort(), legacy.roots.map(row => [row.path, row.bytes, row.files]).sort())
      result.equalCountsAndRows = true
    }
    console.log(JSON.stringify(result))
  } finally {
    reader?.close(); try { writer?.close() } catch {}
    assert.equal(path.dirname(base), os.tmpdir()); assert.ok(path.basename(base).startsWith('qa-capacity-index-benchmark-'))
    await fs.rm(base, { recursive: true, force: true })
  }
}
run().catch(error => { console.error(error); process.exitCode = 1 })
