const fs = require('node:fs/promises')
const path = require('node:path')
const os = require('node:os')
const assert = require('node:assert/strict')
const { indexWriter, indexReader } = require('../electron/unified-index-store')

async function run() {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'tv-unified-size-benchmark-'))
  const filename = path.join(base, 'synthetic.sqlite'), root = path.join(base, 'synthetic-data')
  const count = Number(process.argv[2] || 1000000)
  if (!Number.isSafeInteger(count) || count < 1000) throw Error('样本数量必须是至少 1000 的整数。')
  let writer, peakRss = process.memoryUsage().rss
  const start = performance.now()
  try {
    writer = indexWriter(filename)
    const sampleStat = { size: 4096n, dev: 123456789n, ino: 18446744073700000000n, nlink: 1n, mtimeNs: 1792070000123456700n, ctimeNs: 1792070000123456800n, birthtimeNs: 1792070000123456900n }
    const rootId = writer.directory(root, sampleStat)
    let folder = rootId, folderPath = root
    for (let i = 0; i < count; i++) {
      if (i % 100 === 0) {
        folderPath = path.join(root, '应用_长目录前缀_Project_' + Math.floor(i / 100))
        folder = writer.directory(folderPath, sampleStat, rootId)
      }
      writer.file(path.join(folderPath, '虚拟样本_' + String(i).padStart(9, '0') + '_cache-data.tmp'), { ...sampleStat, ino: sampleStat.ino + BigInt(i) }, folder)
      if (i % 2000 === 0) peakRss = Math.max(peakRss, process.memoryUsage().rss)
    }
    writer.finish({ root, files: count, partial: false }); writer = null
    const buildMs = performance.now() - start, size = (await fs.stat(filename)).size
    const reader = indexReader(filename)
    try {
      const began = performance.now(), last = reader.page(root, { offset: count - 50, limit: 50 })
      assert.equal(last.total, count); assert.equal(last.items.length, 50)
      const first = reader.page(root, { limit: 1 }).items[0]
      assert.equal(first.mtimeNs, String(sampleStat.mtimeNs))
      assert.equal(first.fileIdentity.ino, String(sampleStat.ino))
      console.log(JSON.stringify({ passed: true, syntheticOnly: true, records: count, folders: Math.ceil(count / 100) + 1,
        databaseMiB: Number((size / 1048576).toFixed(2)), bytesPerFile: Number((size / count).toFixed(2)),
        buildMs: Math.round(buildMs), lastPageMs: Math.round(performance.now() - began), peakRssMiB: Math.round(peakRss / 1048576),
        allRecordsRetained: last.total === count, exactIdentityAndTime: true, fixtureRemoved: true }))
    } finally { reader.close() }
  } finally {
    try { writer?.close() } catch {}
    assert.equal(path.dirname(base), os.tmpdir()); assert.ok(path.basename(base).startsWith('tv-unified-size-benchmark-'))
    await fs.rm(base, { recursive: true, force: true })
  }
}
run().catch(error => { console.error(error); process.exitCode = 1 })
