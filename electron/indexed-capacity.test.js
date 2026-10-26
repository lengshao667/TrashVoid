const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const path = require('node:path')
const os = require('node:os')
const { buildIndex } = require('./unified-index-scan')
const { indexReader, indexWriter, stamp } = require('./unified-index-store')
const { scanIndexedCapacity } = require('./indexed-capacity')
const { scanCapacity } = require('./capacity-scanner')
const { createCapacitySession } = require('./capacity-session')
const probe = async () => ({ allowed: true })
const resources = new WeakMap()
async function fixture(t) {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'tv-indexed-capacity-'))
  const root = path.join(base, 'data'), filename = path.join(base, 'index.sqlite')
  await fs.mkdir(root)
  const cleanup = []; resources.set(t, cleanup)
  t.after(async () => { for (const close of cleanup.reverse()) await close(); assert.equal(path.dirname(base), os.tmpdir()); assert.ok(path.basename(base).startsWith('tv-indexed-capacity-')); await fs.rm(base, { recursive: true, force: true, maxRetries: 4, retryDelay: 100 }) })
  return { root, filename }
}
async function readerFor(t, root, filename, options = {}) {
  await buildIndex(root, filename, { probe, ...options })
  const reader = indexReader(filename); resources.get(t).push(() => reader.close()); return reader
}
const totals = rows => rows.map(row => [row.path, row.bytes, row.files, row.directories, totals(row.children)]).sort((a, b) => a[0].localeCompare(b[0]))

test('Sequential aggregation matches traversal at all levels without per-file lookups', async t => {
  const { root, filename } = await fixture(t)
  const nested = path.join(root, '中文目录', 'nested')
  await fs.mkdir(nested, { recursive: true })
  await fs.mkdir(path.join(root, 'empty'))
  await fs.writeFile(path.join(root, 'root.txt'), 'root')
  await fs.writeFile(path.join(nested, 'one.txt'), 'first')
  await fs.writeFile(path.join(nested, 'two.txt'), 'second')
  const reader = await readerFor(t, root, filename)
  const direct = await scanIndexedCapacity({ ...reader, stat() { throw Error('No individual stat queries') }, children() { throw Error('No per-directory queries') } }, root, { storageProbe: probe })
  const legacy = await scanCapacity(root, { storageProbe: probe, describeRows: false })
  for (const field of ['files', 'bytes', 'directories', 'duplicateLinks', 'partial']) assert.equal(direct[field], legacy[field], field)
  assert.deepEqual(totals(direct.roots), totals(legacy.roots))
  assert.ok(direct.roots.every(row => row.summary === undefined))
  assert.equal(direct.aggregation, 'sequential-index')
  const candidate = direct.largeCandidates.find(row => row.name === 'one.txt')
  const saved = reader.file(candidate.path)
  assert.equal(candidate.mtimeMs, saved.mtimeMs)
  assert.deepEqual(candidate.fileIdentity, saved.fileIdentity)
})

test('Aggregation counts every non-root file while fetching precise details only for retained candidates', async t => {
  const { root, filename } = await fixture(t), folder = path.join(root, 'nested')
  await fs.mkdir(folder)
  const rootStat = await fs.lstat(root, { bigint: true }), stat = await fs.lstat(folder, { bigint: true }), writer = indexWriter(filename)
  const rootId = writer.directory(root, rootStat), folderId = writer.directory(folder, stat, rootId)
  for (let index = 0; index < 10000; index++) writer.file(path.join(folder, index + '.txt'), { ...stat, size: 1n, nlink: 1n, ino: BigInt(index + 100) }, folderId)
  writer.finish({ root, rootIdentity: stamp(rootStat), files: 10000, partial: false })
  const reader = indexReader(filename); resources.get(t).push(() => reader.close())
  let reads = 0
  const result = await scanIndexedCapacity({ ...reader, capacityFileDetails(id) { reads++; return reader.capacityFileDetails(id) } }, root, { storageProbe: probe })
  assert.equal(result.files, 10000); assert.equal(result.bytes, 10000); assert.equal(result.roots[0].files, 10000)
  assert.equal(reads, 50); assert.equal(result.largeCandidates.length, 50)
  assert.equal(result.candidateStats.observedFiles, 10000)
  for (const candidate of result.largeCandidates) assert.deepEqual(candidate.fileIdentity, reader.file(candidate.path).fileIdentity)
})

test('Hardlinks count each path but bytes once, across folders', async t => {
  const { root, filename } = await fixture(t)
  await fs.mkdir(path.join(root, 'nested'))
  await fs.writeFile(path.join(root, 'original.txt'), 'hardlink')
  await fs.link(path.join(root, 'original.txt'), path.join(root, 'nested', 'linked.txt'))
  const reader = await readerFor(t, root, filename)
  const result = await scanIndexedCapacity(reader, root, { storageProbe: probe })
  assert.equal(result.files, 2); assert.equal(result.bytes, 8); assert.equal(result.duplicateLinks, 1)
  assert.equal(result.roots.reduce((sum, row) => sum + row.bytes, 0), 8)
})

test('Unknown zero file identities are never merged and exact identity bits are retained', async t => {
  const { root, filename } = await fixture(t), stat = await fs.lstat(root, { bigint: true })
  const writer = indexWriter(filename), id = writer.directory(root, stat)
  for (const [name, ino] of [['zero-a.txt', 0n], ['zero-b.txt', 0n], ['high-a.txt', 18446744073709551614n], ['high-b.txt', 18446744073709551614n]]) {
    writer.file(path.join(root, name), { ...stat, size: 9n, nlink: 2n, ino }, id)
  }
  writer.finish({ root, rootIdentity: stamp(stat), partial: false })
  const reader = indexReader(filename); resources.get(t).push(() => reader.close())
  const result = await scanIndexedCapacity(reader, root, { storageProbe: probe })
  assert.equal(result.files, 4); assert.equal(result.bytes, 27); assert.equal(result.duplicateLinks, 1)
})

test('Unreadable locations stay partial and linked folders do not escape scope', async t => {
  const { root, filename } = await fixture(t), denied = path.join(root, 'denied')
  await fs.mkdir(denied)
  await fs.writeFile(path.join(denied, 'not-readable.txt'), 'hidden')
  await fs.symlink(root, path.join(root, 'loop'), 'junction')
  const reader = await readerFor(t, root, filename, { io: { ...fs, opendir: async target => {
    if (target === denied) throw Object.assign(Error('denied'), { code: 'EACCES' })
    return fs.opendir(target)
  } } })
  const result = await scanIndexedCapacity(reader, root, { storageProbe: probe })
  assert.equal(result.partial, true); assert.equal(result.unreadable, 1); assert.equal(result.linksSkipped, 1)
  assert.equal(result.files, 0); assert.equal(result.roots.find(row => row.path === denied).unreadable, 1)
})

test('Cancellation and invalid source identity cannot claim complete results', async t => {
  const { root, filename } = await fixture(t), reader = await readerFor(t, root, filename)
  const controller = new AbortController(); controller.abort()
  const result = await scanIndexedCapacity(reader, root, { storageProbe: probe, signal: controller.signal })
  assert.equal(result.partial, true); assert.equal(result.cancelled, true)
  await assert.rejects(scanIndexedCapacity({ ...reader, state: { ...reader.state, rootIdentity: 'changed' } }, root, { storageProbe: probe }), /身份/)
  await assert.rejects(scanIndexedCapacity(reader, path.dirname(root), { storageProbe: probe }), /不属于/)
})

test('Windows drive and directory letter casing does not invalidate the same index', { skip: process.platform !== 'win32' }, async t => {
  const { root, filename } = await fixture(t)
  await fs.writeFile(path.join(root, 'item.txt'), 'same disk')
  const reader = await readerFor(t, root, filename)
  const result = await scanIndexedCapacity(reader, root.toUpperCase(), { storageProbe: probe })
  assert.equal(result.files, 1); assert.equal(result.bytes, 9); assert.equal(result.partial, false)
})

test('Cancellation during aggregation returns only processed files and marks the result partial', async t => {
  const { root, filename } = await fixture(t), stat = await fs.lstat(root, { bigint: true })
  const writer = indexWriter(filename), folder = writer.directory(root, stat)
  for (let i = 0; i < 3000; i++) writer.file(path.join(root, i + '.txt'), { ...stat, size: 1n, nlink: 1n, ino: BigInt(i + 1) }, folder)
  writer.finish({ root, rootIdentity: stamp(stat), partial: false })
  const reader = indexReader(filename); resources.get(t).push(() => reader.close())
  const controller = new AbortController()
  const result = await scanIndexedCapacity(reader, root, { storageProbe: probe, signal: controller.signal,
    onProgress: value => { if (value.files > 0) controller.abort() } })
  assert.ok(result.files > 0 && result.files < 3000)
  assert.equal(result.bytes, result.files); assert.equal(result.cancelled, true); assert.equal(result.partial, true)
})

test('Malformed names cannot escape their saved directory', async t => {
  const { root, filename } = await fixture(t), reader = await readerFor(t, root, filename)
  const folder = [...reader.capacityFolders()][0].id
  await assert.rejects(scanIndexedCapacity({ ...reader, *capacityFiles() { yield { folder, name: '..\\outside.txt' } } }, root, { storageProbe: probe }), /超出/)
})

test('Indexed worker keeps full folder pagination without eagerly explaining rows', async t => {
  const { root, filename } = await fixture(t)
  for (let i = 0; i < 65; i++) { const directory = path.join(root, String(i)); await fs.mkdir(directory); await fs.writeFile(path.join(directory, 'item.txt'), 'x') }
  const reader = await readerFor(t, root, filename)
  const session = createCapacitySession(root, { workerData: { indexFilename: filename } }); resources.get(t).push(() => session.dispose())
  const result = await session.result, next = await session.getPage(root, 30, 100)
  assert.equal(result.files, 65); assert.equal(result.bytes, 65); assert.equal(result.rootCount, 65)
  assert.equal(new Set([...result.roots, ...next.children].map(row => row.path)).size, 65)
  assert.ok([...result.roots, ...next.children].every(row => !row.summary && !row.what))
  assert.equal(result.scannedAt, reader.state.scannedAt)
})
