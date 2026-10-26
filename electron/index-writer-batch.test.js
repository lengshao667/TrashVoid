const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { indexWriter, indexReader, openIndex, stamp } = require('./unified-index-store')

async function fixture(t) {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'tv-writer-batch-')), root = path.join(base, 'data'), filename = path.join(base, 'index.sqlite')
  await fs.mkdir(root)
  const stat = await fs.lstat(root, { bigint: true })
  t.after(async () => { assert.equal(path.dirname(base), os.tmpdir()); assert.ok(path.basename(base).startsWith('tv-writer-batch-')); await fs.rm(base, { recursive: true, force: true }) })
  return { root, filename, stat, state: { root, rootIdentity: stamp(stat), linksDerived: true } }
}

test('Fifty-row inserts preserve the final short batch, exact metadata, quoted names and hardlink groups', async t => {
  const f = await fixture(t), writer = indexWriter(f.filename), folder = writer.directory(f.root, f.stat)
  const exact = { ...f.stat, size: 4294967313n, mtimeNs: 1700000000000000123n, ctimeNs: 1700000000000000456n,
    birthtimeNs: -11644473600000000000n, dev: 4294967295n, nlink: 1n }
  for (let index = 0; index < 107; index++) writer.file(path.join(f.root, index === 106 ? "中文'quote.tmp" : index + '.tmp'),
    { ...exact, ino: index === 0 || index === 77 ? 18446744073709551614n : BigInt(index + 1) }, folder)
  writer.finish(f.state)
  const reader = indexReader(f.filename)
  try {
    assert.equal(reader.page().total, 107)
    for (const name of ['0.tmp', '77.tmp', "中文'quote.tmp"]) {
      const row = reader.file(path.join(f.root, name))
      assert.equal(row.bytes, Number(exact.size)); assert.equal(row.mtimeNs, String(exact.mtimeNs)); assert.equal(row.ctimeNs, String(exact.ctimeNs))
      if (name !== "中文'quote.tmp") { assert.equal(row.fileIdentity.ino, '18446744073709551614'); assert.equal(row.links, 2) }
    }
  } finally { reader.close() }
})

test('Count, replacement and removal include pending files without reviving a deleted path', async t => {
  const f = await fixture(t), writer = indexWriter(f.filename), folder = writer.directory(f.root, f.stat), stat = { ...f.stat, nlink: 1n, size: 1n }
  for (let index = 0; index < 13; index++) writer.file(path.join(f.root, index + '.tmp'), { ...stat, ino: BigInt(index + 1) }, folder)
  writer.file(path.join(f.root, '0.tmp'), { ...stat, size: 99n, ino: 900n }, folder)
  writer.removeFile(path.join(f.root, '1.tmp'))
  const nested = path.join(f.root, 'nested'), nestedId = writer.directory(nested, { ...f.stat, ino: 1000n }, folder)
  writer.file(path.join(nested, 'gone.tmp'), { ...stat, ino: 1001n }, nestedId)
  writer.remove(nested)
  assert.equal(writer.counts().files, 12)
  writer.finish(f.state)
  const reader = indexReader(f.filename)
  try { assert.equal(reader.page().total, 12); assert.equal(reader.file(path.join(f.root, '0.tmp')).bytes, 99); assert.equal(reader.file(path.join(f.root, '1.tmp')), null); assert.equal(reader.file(path.join(nested, 'gone.tmp')), null) }
  finally { reader.close() }
})

test('Closing discards pending rows and rolls back completed batches in the active transaction', async t => {
  for (const count of [7, 57]) {
    const f = await fixture(t), writer = indexWriter(f.filename), folder = writer.directory(f.root, f.stat)
    for (let index = 0; index < count; index++) writer.file(path.join(f.root, index + '.tmp'), { ...f.stat, size: 1n, ino: BigInt(index + 1) }, folder)
    writer.close()
    const db = openIndex(f.filename)
    try { assert.equal(db.prepare('SELECT count(*) AS n FROM files').get().n, 0); assert.equal(db.prepare('SELECT count(*) AS n FROM folders').get().n, 0) }
    finally { db.close() }
  }
})

test('An invalid bound value cannot commit the valid prefix of a batch', async t => {
  const f = await fixture(t), writer = indexWriter(f.filename), folder = writer.directory(f.root, f.stat)
  for (let index = 0; index < 49; index++) writer.file(path.join(f.root, index + '.tmp'), { ...f.stat, size: 1n }, folder)
  assert.throws(() => writer.file(path.join(f.root, 'invalid.tmp'), { ...f.stat, size: 1n << 64n }, folder))
  writer.close()
  const db = openIndex(f.filename)
  try { assert.equal(db.prepare('SELECT count(*) AS n FROM files').get().n, 0) } finally { db.close() }
})

test('Append-mode writes retain immediate ordering with removal and permission repair', async t => {
  const f = await fixture(t)
  let writer = indexWriter(f.filename), folder = writer.directory(f.root, f.stat)
  writer.file(path.join(f.root, 'old.tmp'), { ...f.stat, size: 1n }, folder); writer.finish(f.state)
  writer = indexWriter(f.filename, { append: true })
  writer.beginPermissionRepair([f.root]); folder = writer.directory(f.root, f.stat)
  writer.file(path.join(f.root, 'new.tmp'), { ...f.stat, size: 4n }, folder)
  writer.file(path.join(f.root, 'removed.tmp'), { ...f.stat, size: 2n }, folder); writer.removeFile(path.join(f.root, 'removed.tmp'))
  writer.finishPermissionRepair(); writer.finish(f.state)
  const reader = indexReader(f.filename)
  try { assert.equal(reader.page().total, 1); assert.equal(reader.file(path.join(f.root, 'new.tmp')).bytes, 4); assert.equal(reader.file(path.join(f.root, 'old.tmp')), null) }
  finally { reader.close() }
})
