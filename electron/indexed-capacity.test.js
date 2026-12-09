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

test('Capacity sorting keeps default locale ordering for equal-sized Unicode names', async t => {
  const { root, filename } = await fixture(t), folder = path.join(root, '目录')
  await fs.mkdir(folder)
  const names = ['a10.tmp', 'B02.tmp', 'éclair.tmp', '中文.tmp', '😀.tmp', 'Ångstrom.tmp', 'Zulu.tmp']
  for (const name of names) {
    await fs.writeFile(path.join(root, name), 'x')
    await fs.mkdir(path.join(folder, name)); await fs.writeFile(path.join(folder, name, 'data'), 'x')
  }
  const reader = await readerFor(t, root, filename), expected = [...names].sort((a, b) => a.localeCompare(b))
  const indexed = await scanIndexedCapacity(reader, root, { storageProbe: probe })
  const ordinary = await scanCapacity(root, { storageProbe: probe, describeRows: false })
  for (const result of [indexed, ordinary]) {
    assert.deepEqual(result.roots.filter(item => item.kind === 'file').map(item => item.name), expected)
    assert.equal(result.roots[0].name, '目录')
    assert.deepEqual(result.roots[0].children.map(item => item.name), expected)
  }
})

test('Capacity file rows cannot contaminate other rows or later pages', async t => {
  const { root, filename } = await fixture(t)
  await fs.writeFile(path.join(root, 'first.tmp'), 'x'); await fs.writeFile(path.join(root, 'second.tmp'), 'x')
  const reader = await readerFor(t, root, filename), result = await scanIndexedCapacity(reader, root, { storageProbe: probe })
  const files = result.roots.filter(item => item.kind === 'file')
  assert.equal(files.length, 2); assert.deepEqual(files.map(item => item.children.length), [0, 0])
  assert.throws(() => files[0].children.push({ name: 'unexpected' }), TypeError)
  assert.equal(files[1].children.length, 0)
  const session = createCapacitySession(root, { workerData: { indexFilename: filename } })
  resources.get(t).push(() => session.dispose())
  const first = await session.result
  first.roots[0].children.push({ name: 'local-only' })
  const next = await session.getPage(root)
  assert.ok(next.children.every(item => item.children.length === 0))
})

test('Capacity distinguishes 128-bit identities and explains an unverified identity', async t => {
  const { root, filename } = await fixture(t), rootStat = await fs.lstat(root, { bigint: true }), writer = indexWriter(filename)
  const folder = writer.directory(root, rootStat), common = { ...rootStat, size: 100n, nlink: 1n, dev: 7n }
  for (const [name, ino] of [['one', (1n << 64n) | 42n], ['two', (2n << 64n) | 42n], ['linked-a', (3n << 64n) | 42n], ['linked-b', (3n << 64n) | 42n]]) {
    writer.file(path.join(root, name), { ...common, ino }, folder)
  }
  writer.issue(path.join(root, 'unverified'), 'EIDENTITY')
  writer.finish({ root, rootIdentity: stamp(rootStat), files: 4, unreadable: 1, partial: true, linksDerived: true })
  const reader = indexReader(filename); resources.get(t).push(() => reader.close())
  const result = await scanIndexedCapacity(reader, root, { storageProbe: probe })
  assert.equal(result.files, 4); assert.equal(result.bytes, 300); assert.equal(result.duplicateLinks, 1)
  assert.equal(result.partial, true); assert.equal(result.issues[0].reason, '文件身份无法完整核对')
})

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

test('Root file timestamps stay precise without one detail lookup per file', async t => {
  const { root, filename } = await fixture(t), rootStat = await fs.lstat(root, { bigint: true }), writer = indexWriter(filename)
  const folder = writer.directory(root, rootStat), mtimeNs = 1700000000000000123n, ctimeNs = 1700000000000000456n
  for (let i = 0; i < 1000; i++) writer.file(path.join(root, `root-${i}.tmp`), { ...rootStat, size: 4096n, nlink: 1n, ino: BigInt(i + 2), mtimeNs, ctimeNs }, folder)
  writer.finish({ root, rootIdentity: stamp(rootStat), files: 1000, partial: false })
  const reader = indexReader(filename); resources.get(t).push(() => reader.close())
  let reads = 0
  const result = await scanIndexedCapacity({ ...reader, capacityFileDetails(id) { reads++; return reader.capacityFileDetails(id) } }, root, { storageProbe: probe })
  assert.equal(result.files, 1000); assert.equal(result.bytes, 4096000); assert.equal(result.roots.length, 1000)
  assert.equal(reads, 50)
  for (const row of result.roots) assert.equal(row.mtimeMs, reader.file(row.path).mtimeMs)
  for (const candidate of result.largeCandidates) {
    const saved = reader.file(candidate.path)
    assert.equal(candidate.mtimeMs, saved.mtimeMs); assert.deepEqual(candidate.fileIdentity, saved.fileIdentity)
  }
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

test('Cancellation can interrupt folder assembly before the whole hierarchy is linked', async t => {
  const { root, filename } = await fixture(t), stat = await fs.lstat(root, { bigint: true })
  const writer = indexWriter(filename), rootId = writer.directory(root, stat)
  for (let i = 0; i < 6000; i++) writer.directory(path.join(root, `folder-${i}`), { ...stat, ino: BigInt(i + 1) }, rootId)
  writer.finish({ root, rootIdentity: stamp(stat), partial: false })
  const reader = indexReader(filename); resources.get(t).push(() => reader.close())
  const controller = new AbortController()
  const result = await scanIndexedCapacity({ ...reader, *capacityFolders() {
    yield *reader.capacityFolders()
    setImmediate(() => controller.abort())
  } }, root, { storageProbe: probe, signal: controller.signal })
  assert.equal(result.cancelled, true); assert.equal(result.partial, true)
  assert.ok(result.roots.length > 0 && result.roots.length < 6000)
  assert.equal(result.files, 0)
})

test('Malformed names cannot escape their saved directory', async t => {
  const { root, filename } = await fixture(t), reader = await readerFor(t, root, filename)
  const folder = [...reader.capacityFolders()][0].id
  await assert.rejects(scanIndexedCapacity({ ...reader, *capacityFiles() { yield { folder, name: '..\\outside.txt' } } }, root, { storageProbe: probe }), /超出/)
})

test('Folder hierarchy rejects a wrong recorded parent and can recover an absent parent id by path', async t => {
  const { root, filename } = await fixture(t), first = path.join(root, 'first'), second = path.join(root, 'second')
  await fs.mkdir(first); await fs.mkdir(second); await fs.mkdir(path.join(first, 'child'))
  const reader = await readerFor(t, root, filename), rows = [...reader.capacityFolders()]
  const child = rows.find(row => row.path === path.join(first, 'child')), other = rows.find(row => row.path === second)
  assert.ok(child && other)
  const withParent = parent => ({ ...reader, *capacityFolders() { for (const row of rows) yield row.id === child.id ? { ...row, parent } : row } })
  await assert.rejects(scanIndexedCapacity(withParent(other.id), root, { storageProbe: probe }), /目录层级不完整/)
  const recovered = await scanIndexedCapacity(withParent(-1), root, { storageProbe: probe })
  assert.equal(recovered.partial, false)
  assert.equal(recovered.roots.find(row => row.path === first).children[0].path, child.path)
})

test('Recorded parent identity wins even when normalized folder paths collide', async t => {
  const { root, filename } = await fixture(t), reader = await readerFor(t, root, filename)
  const rootRow = [...reader.capacityFolders()][0]
  const first = { ...rootRow, id: 100, parent: rootRow.id, path: path.join(root, 'Case') }
  const second = { ...rootRow, id: 101, parent: rootRow.id, path: path.join(root, 'case') }
  const child = { ...rootRow, id: 102, parent: first.id, path: path.join(first.path, 'child') }
  const result = await scanIndexedCapacity({ ...reader, *capacityFolders() { yield rootRow; yield first; yield second; yield child } }, root, { storageProbe: probe })
  assert.equal(result.roots.find(row => row.path === first.path).children[0].path, child.path)
  assert.equal(result.roots.find(row => row.path === second.path).children.length, 0)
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

test('Repeated nested pages stay correct across folder changes and rejected paths', async t => {
  const { root, filename } = await fixture(t), target = path.join(root, 'target')
  await fs.mkdir(target)
  for (let i = 0; i < 73; i++) {
    const directory = path.join(target, `child-${i}`)
    await fs.mkdir(directory); await fs.writeFile(path.join(directory, 'item.txt'), 'x')
  }
  await readerFor(t, root, filename)
  const session = createCapacitySession(root, { workerData: { indexFilename: filename } }); resources.get(t).push(() => session.dispose())
  await session.result
  const first = await session.getPage(target, 0, 30), second = await session.getPage(target, 30, 30), last = await session.getPage(target, 60, 30)
  assert.equal(first.total, 73); assert.equal(second.total, 73); assert.equal(last.total, 73)
  assert.equal(new Set([...first.children, ...second.children, ...last.children].map(row => row.path)).size, 73)
  assert.equal((await session.getPage(root)).total, 1)
  assert.equal((await session.getPage(target, 60, 30)).children.length, 13)
  await assert.rejects(session.getPage(path.join(root, 'missing')), /没有找到/)
  await assert.rejects(session.getPage(path.dirname(root)), /没有找到/)
  assert.equal((await session.getPage(target, 0, 30)).children.length, 30)
})

test('Nested pages include direct files, preserve ordering, hardlink totals and reject changed records', async t => {
  const { root, filename } = await fixture(t), target = path.join(root, 'target')
  await fs.mkdir(target); await fs.mkdir(path.join(target, 'folder'))
  for (let i = 0; i < 83; i++) await fs.writeFile(path.join(target, `item-${String(i).padStart(3, '0')}.txt`), 'x'.repeat(i + 1))
  await fs.writeFile(path.join(root, 'original.txt'), 'linked-content')
  await fs.link(path.join(root, 'original.txt'), path.join(target, 'hardlink.txt'))
  const reader = await readerFor(t, root, filename)
  const session = createCapacitySession(root, { workerData: { indexFilename: filename } }); resources.get(t).push(() => session.dispose())
  const result = await session.result, folder = result.roots.find(row => row.path === target)
  assert.equal(folder.kind, 'folder'); assert.equal(folder.hasChildren, true)
  const pages = []
  for (const offset of [0, 30, 60]) pages.push(await session.getPage(target, offset, 30))
  assert.ok(pages.every(page => page.total === 85))
  const rows = pages.flatMap(page => page.children)
  assert.equal(rows.length, 85); assert.equal(rows[0].kind, 'folder')
  const files = rows.slice(1)
  assert.equal(files.length, 84); assert.equal(new Set(files.map(row => row.path)).size, 84)
  assert.ok(files.every(row => row.kind === 'file' && row.files === 1 && !row.hasChildren))
  assert.ok(files.every((row, i) => !i || files[i - 1].bytes >= row.bytes))
  assert.equal(files.find(row => row.name === 'hardlink.txt').sharedContent, true)
  assert.equal(result.bytes, 83 * 84 / 2 + Buffer.byteLength('linked-content'))
  const db = require('./unified-index-store').openIndex(filename, { readOnly: false })
  try { db.prepare('UPDATE files SET bytes=bytes+1 WHERE name=?').run('item-000.txt') } finally { db.close() }
  await assert.rejects(session.getPage(target, 0, 30), /变化/)
})

test('A folder containing only files remains expandable from an indexed result', async t => {
  const { root, filename } = await fixture(t), target = path.join(root, 'files-only')
  await fs.mkdir(target); await fs.writeFile(path.join(target, 'one.txt'), 'data')
  await readerFor(t, root, filename)
  const session = createCapacitySession(root, { workerData: { indexFilename: filename } }); resources.get(t).push(() => session.dispose())
  const result = await session.result, folder = result.roots.find(row => row.path === target)
  assert.equal(folder.hasChildren, true); assert.equal(folder.files, 1)
  const page = await session.getPage(target)
  assert.equal(page.total, 1); assert.equal(page.children[0].name, 'one.txt'); assert.equal(page.children[0].bytes, 4)
})

test('Temporary index budget uses the smallest available temporary volume', async () => {
  const modulePath = path.resolve(__dirname, 'unified-index-store.js'), source = await fs.readFile(modulePath, 'utf8'), Module = require('node:module')
  const original = "const locations = [os.tmpdir(), ...(process.platform === 'win32' ? [process.env.TMP, process.env.TEMP] : [])].filter(Boolean)"
  assert.ok(source.includes(original))
  const variant = source.replace(original, "const locations = ['C:\\\\first', 'D:\\\\second']")
  const captured = new Module(modulePath, module); captured.filename = modulePath; captured.paths = Module._nodeModulePaths(path.dirname(modulePath))
  const inherited = captured.require.bind(captured), seen = []
  captured.require = name => name === 'node:fs' ? { ...require('node:fs'), statfsSync(location) {
    seen.push(location); return { bavail: location.startsWith('C:') ? 100n : 20n, bsize: 4096n }
  } } : inherited(name)
  captured._compile(variant + '\nmodule.exports.__testTempFree = capacityTempFreeBytes\n', modulePath)
  assert.equal(captured.exports.__testTempFree(), 20n * 4096n)
  assert.equal(seen.length, 2)
})

test('Large file pages preserve ties and random offsets, and reject a changed snapshot', async t => {
  const { root, filename } = await fixture(t), target = path.join(root, 'large'), other = path.join(root, 'other')
  await fs.mkdir(target); await fs.mkdir(other)
  const rootStat = await fs.lstat(root, { bigint: true }), folderStat = await fs.lstat(target, { bigint: true }), writer = indexWriter(filename)
  const rootId = writer.directory(root, rootStat), folderId = writer.directory(target, folderStat, rootId)
  for (let i = 0; i < 1200; i++) {
    const name = `${i % 3 === 0 ? '中文' : i % 3 === 1 ? '😀' : 'alpha'}-${String(i).padStart(4, '0')}.tmp`
    writer.file(path.join(target, name), { ...folderStat, size: BigInt(i % 7), nlink: 1n, ino: BigInt(i + 2) }, folderId)
  }
  const otherId = writer.directory(other, await fs.lstat(other, { bigint: true }), rootId)
  for (let i = 0; i < 3; i++) writer.file(path.join(other, `other-${i}.tmp`), { ...folderStat, size: BigInt(i), nlink: 1n, ino: BigInt(i + 5000) }, otherId)
  writer.finish({ root, rootIdentity: stamp(rootStat), files: 1203, partial: false })
  const reference = require('./unified-index-store').openIndex(filename)
  let expected
  try { expected = reference.prepare('SELECT name,bytes FROM files WHERE folder=? ORDER BY bytes DESC,name,id').all(folderId) } finally { reference.close() }
  const session = createCapacitySession(root, { workerData: { indexFilename: filename } }); resources.get(t).push(() => session.dispose())
  await session.result
  for (const offset of [0, 30, 60, 900, 1170, 1199, 1200, 0, 30]) {
    const page = await session.getPage(target, offset, 30)
    assert.equal(page.total, 1200)
    assert.deepEqual(page.children.map(({ name, bytes }) => ({ name, bytes })), expected.slice(offset, offset + 30).map(({ name, bytes }) => ({ name, bytes })))
  }
  assert.equal((await session.getPage(other, 0, 30)).total, 3)
  const reopened = await session.getPage(target, 0, 30)
  assert.deepEqual(reopened.children.map(({ name, bytes }) => ({ name, bytes })), expected.slice(0, 30).map(({ name, bytes }) => ({ name, bytes })))
  const modulePath = path.resolve(__dirname, 'unified-index-store.js'), source = await fs.readFile(modulePath, 'utf8'), Module = require('node:module')
  for (const mode of ['low-space', 'unknown-space', 'quota-full']) {
    global.__tvCapacityBuilds = 0; global.__tvCapacityBuildsSucceeded = 0
    let variant = source.replace("db.exec('PRAGMA temp_store=FILE')", "global.__tvCapacityBuilds++; db.exec('PRAGMA temp_store=FILE')")
      .replace('pagination.indexed = true', 'global.__tvCapacityBuildsSucceeded++; pagination.indexed = true')
    if (mode === 'low-space') variant = variant.replace('const freeBytes = capacityTempFreeBytes()', 'const freeBytes = 4096n')
    else if (mode === 'unknown-space') variant = variant.replace('const freeBytes = capacityTempFreeBytes()', "const freeBytes = (() => { throw Error('statfs unavailable') })()")
    else variant = variant.replace('maxPages = Math.floor(budget / pageSize)', 'maxPages = 2')
    assert.notEqual(variant, source)
    const captured = new Module(modulePath, module); captured.filename = modulePath; captured.paths = Module._nodeModulePaths(path.dirname(modulePath)); captured._compile(variant, modulePath)
    const fallback = captured.exports.indexReader(filename)
    try {
      for (const offset of [0, 30, 60]) {
        const page = fallback.capacityDirectoryFiles(target, offset, 30)
        assert.deepEqual(page.items.map(({ name, bytes }) => ({ name, bytes })), expected.slice(offset, offset + 30).map(({ name, bytes }) => ({ name, bytes })), mode)
      }
      assert.equal(global.__tvCapacityBuilds, mode === 'quota-full' ? 1 : 0)
      assert.equal(global.__tvCapacityBuildsSucceeded, 0)
    } finally { fallback.close(); delete global.__tvCapacityBuilds; delete global.__tvCapacityBuildsSucceeded }
  }
  const db = require('./unified-index-store').openIndex(filename, { readOnly: false })
  try { db.exec('UPDATE files SET bytes=bytes+1 WHERE id=(SELECT min(id) FROM files)') } finally { db.close() }
  await assert.rejects(session.getPage(target), /变化/)
  await session.dispose(); assert.equal(session.isLive(), false)
})

test('SQLite aggregation validates malformed stored names/sizes and deduplicates large hardlink candidates', async t => {
  const { root, filename } = await fixture(t), stat = await fs.lstat(root, { bigint: true })
  const writer = indexWriter(filename), rootId = writer.directory(root, stat)
  const shared = { ...stat, size: 50000n, nlink: 2n, dev: 1n, ino: 9001n }
  writer.file(path.join(root, 'big-a.bin'), shared, rootId)
  writer.file(path.join(root, 'big-b.bin'), shared, rootId)
  writer.file(path.join(root, 'other.bin'), { ...stat, size: 20000n, nlink: 1n, dev: 1n, ino: 9002n }, rootId)
  writer.finish({ root, rootIdentity: stamp(stat), files: 3, partial: false })
  const reader = indexReader(filename); resources.get(t).push(() => reader.close())
  const summary = await scanIndexedCapacity(reader, root, { storageProbe: probe })
  assert.equal(summary.bytes, 70000)
  assert.equal(summary.duplicateLinks, 1)
  assert.deepEqual(summary.largeCandidates.map(c => [c.name, c.bytes]), [['big-a.bin', 50000], ['other.bin', 20000]])
  assert.equal(summary.candidateStats.observedFiles, 2)

  const badDb = require('./unified-index-store').openIndex(filename, { readOnly: false })
  try { badDb.prepare('UPDATE files SET name=? WHERE id=1').run('..\\escape.bin') } finally { badDb.close() }
  await assert.rejects(scanIndexedCapacity(reader, root, { storageProbe: probe }), /超出所属目录/)

  const negDb = require('./unified-index-store').openIndex(filename, { readOnly: false })
  try { negDb.prepare('UPDATE files SET name=?,bytes=-1 WHERE id=1').run('valid.bin') } finally { negDb.close() }
  await assert.rejects(scanIndexedCapacity(reader, root, { storageProbe: probe }), /大小记录无效/)
})
