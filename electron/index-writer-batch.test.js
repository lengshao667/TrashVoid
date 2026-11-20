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

test('Batched inserts preserve the final short batch, exact metadata, quoted names and hardlink groups', async t => {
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

test('Hardlink grouping distinguishes devices and old identity indexes stay readable', async t => {
  const f = await fixture(t), writer = indexWriter(f.filename), folder = writer.directory(f.root, f.stat)
  const ino = 18446744073709551614n
  for (const [name, dev] of [['one', 10n], ['two', 10n], ['other-device', 20n]]) {
    writer.file(path.join(f.root, name), { ...f.stat, size: 7n, ino, dev, nlink: 1n }, folder)
  }
  writer.finish(f.state)
  const verify = () => {
    const reader = indexReader(f.filename)
    try {
      assert.equal(reader.file(path.join(f.root, 'one')).links, 2)
      assert.equal(reader.file(path.join(f.root, 'two')).links, 2)
      assert.equal(reader.file(path.join(f.root, 'other-device')).links, 1)
      assert.equal(reader.filesByIdentity(ino).length, 3)
    } finally { reader.close() }
  }
  verify()
  const db = openIndex(f.filename, { readOnly: false })
  try {
    const plan = db.prepare("EXPLAIN QUERY PLAN SELECT dev,ino,count(*) FROM files WHERE ino<>zeroblob(8) AND ino<>'0' GROUP BY dev,ino HAVING count(*)>1").all()
    assert.ok(plan.some(row => row.detail.includes('COVERING INDEX file_identity')))
    assert.ok(!plan.some(row => row.detail.includes('TEMP B-TREE')))
    db.exec('DROP INDEX file_identity; CREATE INDEX file_identity ON files(ino)')
  } finally { db.close() }
  verify()
  const append = indexWriter(f.filename, { append: true }); append.finish(f.state)
  verify()
})

test('Incremental hardlink grouping matches the full grouping for changed identities', async t => {
  const f = await fixture(t), first = indexWriter(f.filename), folder = first.directory(f.root, f.stat)
  const stat = { ...f.stat, size: 7n, dev: 10n, nlink: 1n }
  for (const [name, ino, dev] of [['existing', 1n, 10n], ['unchanged-a', 2n, 10n], ['unchanged-b', 2n, 10n], ['other-device', 1n, 20n], ['zero-a', 0n, 10n]]) {
    first.file(path.join(f.root, name), { ...stat, ino, dev }, folder)
  }
  first.finish(f.state)
  const fullFile = path.join(path.dirname(f.filename), 'full.sqlite'), changedFile = path.join(path.dirname(f.filename), 'changed.sqlite')
  await fs.copyFile(f.filename, fullFile); await fs.copyFile(f.filename, changedFile)
  for (const [filename, incrementalLinks] of [[fullFile, false], [changedFile, true]]) {
    const writer = indexWriter(filename, { append: true, incrementalLinks }), id = writer.directory(f.root, f.stat)
    writer.file(path.join(f.root, 'moved-in'), { ...stat, ino: 1n }, id)
    writer.file(path.join(f.root, 'zero-b'), { ...stat, ino: 0n }, id)
    writer.finish(f.state)
  }
  const values = filename => {
    const db = openIndex(filename)
    try { return db.prepare('SELECT name,dev,hex(ino) AS ino,links FROM files ORDER BY name').all() } finally { db.close() }
  }
  assert.deepEqual(values(changedFile), values(fullFile))
  const reader = indexReader(changedFile)
  try {
    assert.equal(reader.file(path.join(f.root, 'existing')).links, 2)
    assert.equal(reader.file(path.join(f.root, 'moved-in')).links, 2)
    assert.equal(reader.file(path.join(f.root, 'other-device')).links, 1)
    assert.equal(reader.file(path.join(f.root, 'zero-a')).links, 1)
    assert.equal(reader.file(path.join(f.root, 'zero-b')).links, 1)
  } finally { reader.close() }
})

test('Unknown zero identities are not treated as hardlinks during finalization', async t => {
  const f = await fixture(t), writer = indexWriter(f.filename), folder = writer.directory(f.root, f.stat)
  for (const name of ['unknown-a', 'unknown-b']) writer.file(path.join(f.root, name), { ...f.stat, ino: 0n, nlink: 1n, size: 5n }, folder)
  writer.finish(f.state)
  const reader = indexReader(f.filename)
  try {
    assert.equal(reader.file(path.join(f.root, 'unknown-a')).links, 1)
    assert.equal(reader.file(path.join(f.root, 'unknown-b')).links, 1)
    assert.equal(reader.measure(f.root).bytes, 10)
  } finally { reader.close() }
})

test('Directory identifiers stay correct after ignored inserts and intervening file writes', async t => {
  const f = await fixture(t), writer = indexWriter(f.filename), root = writer.directory(f.root, f.stat)
  const first = path.join(f.root, 'first'), second = path.join(f.root, 'second')
  const firstId = writer.directory(first, { ...f.stat, ino: 11n }, root)
  const secondId = writer.directory(second, { ...f.stat, ino: 12n }, root)
  writer.file(path.join(second, 'file.tmp'), { ...f.stat, size: 3n, ino: 13n }, secondId)
  assert.equal(writer.directory(first, { ...f.stat, ino: 11n, mtimeNs: 5000000n }, root), firstId)
  const nested = writer.directory(path.join(first, 'nested'), { ...f.stat, ino: 14n }, firstId)
  writer.file(path.join(first, 'nested', 'child.tmp'), { ...f.stat, size: 2n, ino: 15n }, nested)
  writer.finish(f.state)
  const reader = indexReader(f.filename)
  try {
    assert.equal(reader.file(path.join(first, 'nested', 'child.tmp')).bytes, 2)
    assert.equal(reader.file(path.join(second, 'file.tmp')).bytes, 3)
    assert.equal(reader.capacityFolders().next().done, false)
  } finally { reader.close() }
  const db = openIndex(f.filename)
  try { assert.equal(db.prepare('SELECT CAST(mtime AS TEXT) AS mtime FROM folders WHERE id=?').get(firstId).mtime, '5000000') } finally { db.close() }
})

test('Unsafe directory rowids fail and roll back rather than rounding', async t => {
  const f = await fixture(t), db = openIndex(f.filename, { create: true })
  try { db.prepare('INSERT INTO folders(id,path,k,parent) VALUES(?,?,?,NULL)').run(Number.MAX_SAFE_INTEGER, f.root, f.root.toLowerCase()) } finally { db.close() }
  const writer = indexWriter(f.filename, { append: true })
  assert.throws(() => writer.directory(path.join(f.root, 'next'), f.stat), /编号超出安全范围/)
  writer.close()
  const check = openIndex(f.filename)
  try { assert.equal(check.prepare('SELECT count(*) AS n FROM folders').get().n, 1) } finally { check.close() }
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
  // Fill one batch minus one row so the invalid value below triggers the batch itself.
  for (let index = 0; index < 199; index++) writer.file(path.join(f.root, index + '.tmp'), { ...f.stat, size: 1n }, folder)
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
