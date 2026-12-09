const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const path = require('node:path')
const os = require('node:os')
const { buildIndex } = require('./unified-index-scan')
const { indexReader } = require('./unified-index-store')
const { createUnifiedIndex } = require('./unified-index')
const probe = async () => ({ allowed: true })
async function waitUntilRemoved(filename) {
  const deadline = Date.now() + 5000
  while (Date.now() < deadline) {
    try { await fs.stat(filename) } catch (error) { if (error.code === 'ENOENT') return; throw error }
    await new Promise(resolve => setTimeout(resolve, 50))
  }
  assert.fail('旧记录未在后台清理：' + filename)
}
async function fixture(t) {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'tv-unified-index-test-'))
  t.after(async () => { assert.equal(path.dirname(base), os.tmpdir()); assert.ok(path.basename(base).startsWith('tv-unified-index-test-')); await fs.rm(base, { recursive: true, force: true }) })
  const root = path.join(base, 'data'), directory = path.join(base, 'records')
  await fs.mkdir(root)
  return { base, root, directory }
}
test('Complete index preserves names, timestamp precision, every hardlink path and every page', async t => {
  const f = await fixture(t), nested = path.join(f.root, '中文_[%]_😀')
  await fs.mkdir(nested)
  for (let i = 0; i < 121; i++) await fs.writeFile(path.join(nested, '样本-' + i + '.bin'), 'abc')
  await fs.link(path.join(nested, '样本-0.bin'), path.join(nested, '链接.bin'))
  const state = await buildIndex(f.root, path.join(f.base, 'index.sqlite'), { probe })
  assert.equal(state.files, 122)
  const reader = indexReader(path.join(f.base, 'index.sqlite'))
  try {
    assert.equal([...reader.files()].length, 122)
    assert.equal(reader.page(f.root, { offset: 100, limit: 50 }).items.length, 22)
    const file = reader.file(path.join(nested, '样本-0.bin'))
    const stat = await fs.lstat(file.path, { bigint: true })
    assert.equal(file.mtimeNs, String(stat.mtimeNs)); assert.equal(file.fileIdentity.ino, String(stat.ino))
    const allFiles = [...reader.files()]
    const paths = reader.pathsByIds(allFiles.map(row => Number(row.id)))
    assert.deepEqual(allFiles.map(row => paths.get(Number(row.id))), allFiles.map(row => row.path))
    assert.equal(reader.pathsByIds([999999]).size, 0)
    assert.throws(() => reader.pathsByIds(Array(257).fill(1)), /无效/)
    assert.deepEqual(reader.directoryFlags([f.root, nested, file.path, path.join(f.root, 'missing')]), [true, true, false, false])
    assert.throws(() => reader.directoryFlags([null]))
    assert.equal(reader.file(file.path).path, file.path, 'a failed batch must release its read transaction')
    for (const [scope, options] of [[f.root, {}], [nested, {}], [file.path, {}], [nested, { query: '样本-1' }], [nested, { minBytes: 3 }]]) {
      const previous = [...reader.references(scope, options)].map(ref => reader.fileById(ref.id))
      assert.deepEqual([...reader.files(scope, options)], previous)
      assert.deepEqual([...reader.files(scope, { ...options, folderFirst: true })], previous)
    }
    for (const scope of [f.root, nested, file.path]) {
      const expected = [...reader.files(scope)].map(row => ({ path: row.path, bytes: row.bytes,
        identity: row.fileIdentity.ino !== '0' ? `${row.fileIdentity.dev}:${row.fileIdentity.ino}:${row.birthtimeNs}` : 'path:' + row.path.toLowerCase() }))
      assert.deepEqual([...reader.monitorFiles(scope)], expected)
    }
    assert.equal(reader.measure(f.root).bytes, 121 * 3)
    assert.equal(reader.children(nested).length, 122)
    assert.throws(() => reader.page(path.dirname(f.root)), /超出/)
  } finally { reader.close() }
})

test('Fallback scan records protected cloud roots as unreadable without probing their metadata', async t => {
  const f = await fixture(t), cloud = path.join(f.root, 'custom-sync'), hidden = path.join(cloud, 'personal.txt')
  await fs.mkdir(cloud); await fs.writeFile(hidden, 'protected'); await fs.writeFile(path.join(f.root, 'local.txt'), 'local')
  const { setStorageRoots } = require('./cloud-storage')
  setStorageRoots([{ path: cloud, kind: 'cloud' }])
  t.after(() => setStorageRoots([]))
  const io = { ...fs, lstat: async (target, options) => {
    assert.notEqual(target, cloud, 'protected root metadata must not be read')
    assert.notEqual(target, hidden, 'protected child metadata must not be read')
    return fs.lstat(target, options)
  }, opendir: async (target, options) => {
    assert.notEqual(target, cloud, 'protected root must not be enumerated')
    return fs.opendir(target, options)
  } }
  const filename = path.join(f.base, 'protected.sqlite')
  const state = await buildIndex(f.root, filename, { probe, io, native: false })
  assert.equal(state.files, 1); assert.equal(state.partial, true); assert.equal(state.unreadable, 1)
  const reader = indexReader(filename)
  try {
    assert.deepEqual([...reader.files()].map(row => row.path), [path.join(f.root, 'local.txt')])
    assert.ok(reader.issues().some(issue => issue.path === cloud && issue.code === 'ESTORAGE'))
  } finally { reader.close() }
  await assert.rejects(buildIndex(cloud, path.join(f.base, 'protected-root.sqlite'), { probe, io, native: false }), /同步/)
})

test('Fallback sibling probes omit excluded and cloud targets while retaining local entries', { skip: process.platform !== 'win32' }, async t => {
  const f = await fixture(t), cloud = path.join(f.root, 'custom-sync'), excluded = path.join(f.root, 'private')
  await Promise.all([fs.mkdir(cloud), fs.mkdir(excluded), fs.writeFile(path.join(f.root, 'local.tmp'), 'fixture')])
  const { setStorageRoots } = require('./cloud-storage')
  setStorageRoots([{ path: cloud, kind: 'cloud' }]); t.after(() => setStorageRoots([]))
  const Module = require('node:module'), sourcePath = require.resolve('./unified-index-scan'), source = await fs.readFile(sourcePath, 'utf8')
  const originalRequire = Module.createRequire(sourcePath), realStorage = originalRequire('./file-storage-state'), batches = []
  const inspectStoragePath = async () => ({ allowed: true })
  const instance = new Module(sourcePath, module)
  instance.filename = sourcePath; instance.paths = Module._nodeModulePaths(path.dirname(sourcePath))
  instance.require = id => id === './file-storage-state' ? { ...realStorage, inspectStoragePath,
    readWindowsSiblingStates: async paths => { batches.push(...paths); return paths.map(() => ({ state: 'local' })) }
  } : originalRequire(id)
  instance._compile(source, sourcePath)
  const state = await instance.exports.buildIndex(f.root, path.join(f.base, 'batch.sqlite'), { native: false, excludedRoots: [excluded] })
  assert.equal(state.files, 1); assert.equal(state.unreadable, 1)
  assert.deepEqual(batches, [path.join(f.root, 'local.tmp')])
})

test('Monitor projection retains 64-bit identities, hardlink names and zero-identity path fallback', async t => {
  const f = await fixture(t), filename = path.join(f.base, 'monitor-projection.sqlite'), nested = path.join(f.root, '资料')
  const stat = { size: 3n, dev: 9007199254740993n, ino: 1n, nlink: 1n, mtimeNs: 1700000000123456789n, ctimeNs: 1700000000234567890n, birthtimeNs: 1700000000345678901n }
  const writer = require('./unified-index-store').indexWriter(filename), rootId = writer.directory(f.root, stat), folder = writer.directory(nested, stat, rootId)
  writer.file(path.join(nested, '零身份.tmp'), { ...stat, ino: 0n }, folder)
  for (const name of ['原件.tmp', '链接.tmp']) writer.file(path.join(nested, name), { ...stat, ino: 18446744073709551614n, nlink: 2n }, folder)
  writer.finish({ root: f.root, files: 3, partial: false })
  const reader = indexReader(filename)
  try {
    const rows = [...reader.monitorFiles(nested)]
    assert.deepEqual(rows.map(row => row.path), ['零身份.tmp', '原件.tmp', '链接.tmp'].map(name => path.join(nested, name)))
    assert.equal(rows[0].identity, 'path:' + rows[0].path.toLowerCase())
    assert.equal(rows[1].identity, '9007199254740993:18446744073709551614:1700000000345678901')
    assert.equal(rows[2].identity, rows[1].identity)
    assert.deepEqual([...reader.monitorFiles(path.join(nested, '链接.tmp'))], [rows[2]])
    assert.throws(() => [...reader.monitorFiles(path.dirname(f.root))], /超出/)
    const db = require('./unified-index-store').openIndex(filename, { readOnly: false })
    try { db.prepare('UPDATE files SET mtime=? WHERE name=?').run('invalid-time', '原件.tmp') } finally { db.close() }
    assert.throws(() => [...reader.files(nested)])
    assert.throws(() => [...reader.monitorFiles(nested)], 'monitor projection must reject malformed timestamps too')
  } finally { reader.close() }
})

test('Paged size ordering matches the complete filtered list across scopes and ties', async t => {
  const f = await fixture(t), left = path.join(f.root, '数据_😀'), right = path.join(f.root, 'other')
  await fs.mkdir(left); await fs.mkdir(right)
  for (let i = 0; i < 135; i++) await fs.writeFile(path.join(i % 2 ? left : right, `cache-${String(i).padStart(3, '0')}.tmp`), 'x'.repeat(i % 7))
  const filename = path.join(f.base, 'page-index.sqlite')
  await buildIndex(f.root, filename, { probe })
  const reader = indexReader(filename)
  try {
    for (const [scope, options] of [[f.root, {}], [left, {}], [f.root, { minBytes: 2, maxBytes: 5 }], [left, { query: 'cache-1' }]]) {
      const expected = [...reader.files(scope, options)].sort((a, b) => b.bytes - a.bytes || Number(a.id) - Number(b.id))
      for (const offset of [0, 11, 50, 67, 120, 130, 134, 135, 1000]) {
        const page = reader.page(scope, { ...options, offset, limit: 11 })
        assert.equal(page.total, expected.length)
        assert.deepEqual(page.items, expected.slice(offset, offset + 11))
      }
    }
  } finally { reader.close() }
})

test('Pagination remains compatible with existing records using the older size index', async t => {
  const f = await fixture(t), filename = path.join(f.base, 'legacy-index.sqlite')
  for (let i = 0; i < 35; i++) await fs.writeFile(path.join(f.root, `old-${i}.tmp`), 'x'.repeat(i % 4))
  await buildIndex(f.root, filename, { probe })
  const before = indexReader(filename)
  let expected
  try { expected = before.page(f.root, { offset: 7, limit: 15 }) } finally { before.close() }
  const db = require('./unified-index-store').openIndex(filename, { readOnly: false })
  try { db.exec('DROP INDEX file_size; CREATE INDEX file_size ON files(bytes DESC,id)') } finally { db.close() }
  const old = indexReader(filename)
  try { assert.deepEqual(old.page(f.root, { offset: 7, limit: 15 }), expected) } finally { old.close() }
})

test('Cached page totals follow scope and are discarded when another connection changes records', async t => {
  const f = await fixture(t), filename = path.join(f.base, 'totals.sqlite'), folder = path.join(f.root, 'nested')
  await fs.mkdir(folder); await fs.writeFile(path.join(folder, 'one.tmp'), 'x'); await fs.writeFile(path.join(f.root, 'two.tmp'), 'xx')
  await buildIndex(f.root, filename, { probe })
  const reader = indexReader(filename)
  try {
    assert.equal(reader.page(f.root).total, 2)
    assert.equal(reader.page(folder).total, 1)
    assert.equal(reader.page(f.root, { minBytes: 2 }).total, 1)
    const removedId = reader.file(path.join(folder, 'one.tmp')).id
    assert.equal(reader.fileById(removedId).name, 'one.tmp')
    const db = require('./unified-index-store').openIndex(filename, { readOnly: false })
    try { db.prepare('DELETE FROM files WHERE name=?').run('one.tmp') } finally { db.close() }
    assert.equal(reader.page(f.root).total, 1)
    assert.equal(reader.page(folder).total, 0)
    assert.equal(reader.page(f.root, { minBytes: 2 }).total, 1)
    assert.equal(reader.fileById(removedId), null, 'reused lookup must observe another connection removing the file')
  } finally { reader.close() }
})
test('Concurrent seven-feature requests share one scan, refresh removes vanished files and retires the old snapshot', async t => {
  const f = await fixture(t)
  await fs.writeFile(path.join(f.root, 'old.tmp'), 'old')
  let scans = 0
  const index = createUnifiedIndex({ directory: f.directory, scan: async (root, filename) => { scans++; return buildIndex(root, filename, { probe }) } })
  t.after(() => index.dispose())
  const first = await Promise.all(Array.from({ length: 7 }, () => index.ensure(f.root)))
  assert.equal(scans, 1); assert.ok(first.every(row => row.filename === first[0].filename))
  await fs.unlink(path.join(f.root, 'old.tmp')); await fs.writeFile(path.join(f.root, 'new.tmp'), 'new')
  const [, second] = await Promise.all([index.ensure(f.root), index.ensure(f.root, { refresh: true })])
  assert.equal(scans, 2)
  assert.equal(await index.read(f.root, reader => reader.file(path.join(f.root, 'old.tmp'))), null)
  assert.equal(await index.read(f.root, reader => reader.page().total), 1)
  await waitUntilRemoved(first[0].filename)
  assert.notEqual(first[0].filename, second.filename)
})

test('Disposing the index closes background aggregation readers before returning', async t => {
  const f = await fixture(t)
  await fs.writeFile(path.join(f.root, 'sample.bin'), 'data')
  const index = createUnifiedIndex({ directory: f.directory, scan: (root, filename) => buildIndex(root, filename, { probe }) })
  t.after(() => index.dispose())
  const indexed = await index.filesystem(f.root)
  assert.equal((await indexed.measure(f.root)).bytes, 4)
  await index.dispose()
  assert.equal(index.busy(), false)
  await assert.rejects(indexed.measure(f.root), /已关闭/)
  await indexed.close()
})

test('Closing after a refresh retires the superseded record without waiting for another launch', async t => {
  const f = await fixture(t)
  await fs.writeFile(path.join(f.root, 'keep.tmp'), 'fixture')
  const index = createUnifiedIndex({ directory: f.directory, scan: (root, filename) => buildIndex(root, filename, { probe }) })
  const first = await index.ensure(f.root)
  const next = await index.ensure(f.root, { refresh: true })
  await index.dispose()
  await assert.rejects(fs.stat(first.filename), { code: 'ENOENT' })
  assert.ok(await fs.stat(next.filename))
})
test('Failed and partial updates never overwrite or delete a successful persisted baseline', async t => {
  const f = await fixture(t); await fs.writeFile(path.join(f.root, 'file.bin'), 'data')
  let mode = 'success'
  const index = createUnifiedIndex({ directory: f.directory, scan: async (root, filename) => {
    if (mode === 'fail') throw Error('disk full')
    return buildIndex(root, filename, { probe: mode === 'partial' ? async target => target === root ? { allowed: true } : { allowed: false } : probe,
      io: mode === 'partial' ? { ...fs, opendir: async () => { throw Object.assign(Error('denied'), { code: 'EACCES' }) } } : fs })
  } })
  t.after(() => index.dispose())
  const baseline = await index.ensure(f.root)
  mode = 'fail'; await assert.rejects(index.ensure(f.root, { refresh: true }), /disk full/)
  assert.ok(await fs.stat(baseline.filename))
  mode = 'partial'; const partial = await index.ensure(f.root, { refresh: true })
  assert.equal(partial.state.partial, true); assert.equal(partial.state.permissions, 1)
  assert.ok(await fs.stat(baseline.filename))
  const references = (await fs.readdir(f.directory)).filter(name => name.startsWith('volume-'))
  assert.equal(JSON.parse(await fs.readFile(path.join(f.directory, references[0]), 'utf8')).file, path.basename(baseline.filename))
})
test('Stop preserves the baseline and clear only removes owned records, not source files or unknown files', async t => {
  const f = await fixture(t); const target = path.join(f.root, 'file.bin'); await fs.writeFile(target, 'keep')
  let blocking = false
  const index = createUnifiedIndex({ directory: f.directory, scan: async (root, filename, options) => {
    if (blocking) {
      while (!Atomics.load(new Int32Array(options.cancellation), 0)) await new Promise(resolve => setTimeout(resolve, 5))
      throw Error('cancelled')
    }
    return buildIndex(root, filename, { probe })
  } })
  t.after(() => index.dispose())
  await index.ensure(f.root)
  blocking = true
  const stopped = assert.rejects(index.ensure(f.root, { refresh: true }), /cancelled/)
  await new Promise(resolve => setTimeout(resolve, 20))
  await assert.rejects(index.clear(), /停止扫描/)
  index.cancel(f.root); await stopped
  await fs.writeFile(path.join(f.directory, 'user-note.txt'), 'not ours')
  assert.equal((await index.clear()).cleared, true)
  assert.equal(await fs.readFile(target, 'utf8'), 'keep')
  assert.equal(await fs.readFile(path.join(f.directory, 'user-note.txt'), 'utf8'), 'not ours')
  assert.equal((await index.info()).bytes, 0)
  await assert.rejects(index.ensure(f.root), /记录已清除/)
  blocking = false; index.startManual()
  assert.equal((await index.ensure(f.root)).state.files, 1)
})

test('A superseded partial snapshot is retired after its last reader releases it', async t => {
  const f = await fixture(t); await fs.writeFile(path.join(f.root, 'keep.bin'), 'fixture')
  let denied = false
  const index = createUnifiedIndex({ directory: f.directory, scan: (root, filename) => buildIndex(root, filename, { probe,
    io: denied ? { ...fs, opendir: async () => { throw Object.assign(Error('denied'), { code: 'EACCES' }) } } : fs }) })
  t.after(() => index.dispose())
  const full = await index.ensure(f.root)
  denied = true
  const first = await index.ensure(f.root, { refresh: true }); await index.skipPermissions(f.root, first.generation)
  const release = index.retain(first)
  try {
    const second = await index.ensure(f.root, { refresh: true }); await index.skipPermissions(f.root, second.generation)
    assert.ok(await fs.stat(first.filename), 'active readers keep their snapshot')
    release()
    await new Promise(resolve => setTimeout(resolve, 1500))
    await assert.rejects(fs.stat(first.filename), { code: 'ENOENT' })
    assert.ok(await fs.stat(full.filename), 'the last complete baseline remains available')
    assert.ok(await fs.stat(second.filename), 'the current partial result remains available')
  } finally { release() }
})

test('Permission choice releases foreground consumers and preserves a complete baseline separately', async t => {
  const f = await fixture(t); await fs.writeFile(path.join(f.root, 'keep.bin'), 'fixture')
  let denied = false
  const index = createUnifiedIndex({ directory: f.directory, scan: (root, filename) => buildIndex(root, filename, { probe,
    io: denied ? { ...fs, opendir: async () => { throw Object.assign(Error('denied'), { code: 'EACCES' }) } } : fs }) })
  t.after(() => index.dispose())
  const full = await index.ensure(f.root)
  denied = true; const partial = await index.ensure(f.root, { refresh: true })
  let released = false
  const waiting = index.ready(f.root).then(value => { released = true; return value })
  await new Promise(resolve => setTimeout(resolve, 10)); assert.equal(released, false)
  await index.skipPermissions(f.root, partial.generation)
  assert.equal((await waiting).state.partial, true)
  const ref = JSON.parse(await fs.readFile(path.join(f.directory, (await fs.readdir(f.directory)).find(name => name.startsWith('volume-'))), 'utf8'))
  assert.equal(ref.file, path.basename(full.filename)); assert.equal(ref.currentFile, path.basename(partial.filename))
  assert.ok(await fs.stat(full.filename))
  denied = false; const refreshed = await index.ensure(f.root, { refresh: true })
  assert.equal(refreshed.state.partial, false)
  await Promise.all([waitUntilRemoved(full.filename), waitUntilRemoved(partial.filename)])
})

test('Confirmed removals update shared results without another disk enumeration', async t => {
  const f = await fixture(t), file = path.join(f.root, 'removed.tmp')
  await fs.writeFile(file, 'fixture')
  let scans = 0
  const index = createUnifiedIndex({ directory: f.directory, scan: (root, filename) => { scans++; return buildIndex(root, filename, { probe }) } })
  t.after(() => index.dispose())
  await index.ensure(f.root); await fs.unlink(file); await index.forgetMissing(file)
  assert.equal(await index.read(f.root, reader => reader.page().total), 0)
  assert.equal(scans, 1)
})

test('Removing missing records runs outside the main thread and keeps the snapshot protected', async t => {
  const f = await fixture(t), targets = []
  for (let i = 0; i < 120; i++) { const file = path.join(f.root, `cache-${i}.tmp`); await fs.writeFile(file, 'fixture'); targets.push(file) }
  const index = createUnifiedIndex({ directory: f.directory, scan: (root, filename) => buildIndex(root, filename, { probe }) })
  t.after(() => index.dispose())
  await index.ensure(f.root)
  await Promise.all(targets.map(target => fs.unlink(target)))
  const updating = index.forgetMissingMany(targets)
  await assert.rejects(index.clear(), /请先停止扫描/)
  let ticked = false
  await Promise.race([updating, new Promise(resolve => setTimeout(() => { ticked = true; resolve() }, 10))])
  assert.equal(ticked, true, 'main thread can process a timer while the record update runs')
  await updating
  assert.equal(await index.read(f.root, reader => reader.page().total), 0)
})

test('Background cleanup updates a folder and ignores absent targets without removing surviving files', async t => {
  const f = await fixture(t), folder = path.join(f.root, 'cache'), nested = path.join(folder, 'nested')
  await fs.mkdir(nested, { recursive: true })
  const removed = path.join(folder, 'removed.tmp'), surviving = path.join(nested, 'surviving.tmp'), outside = path.join(f.root, 'keep.tmp')
  for (const target of [removed, surviving, outside]) await fs.writeFile(target, 'fixture')
  const index = createUnifiedIndex({ directory: f.directory, scan: (root, filename) => buildIndex(root, filename, { probe }) })
  t.after(() => index.dispose())
  await index.ensure(f.root); await fs.unlink(removed)
  await index.forgetMissingMany([folder, path.join(folder, 'never-indexed.tmp'), removed])
  assert.equal(await index.read(f.root, reader => reader.file(removed)), null)
  assert.ok(await index.read(f.root, reader => reader.file(surviving)))
  assert.ok(await index.read(f.root, reader => reader.file(outside)))
  await fs.unlink(surviving); await fs.rmdir(nested); await fs.rmdir(folder)
  await index.forgetMissingMany([folder])
  assert.equal(await index.read(f.root, reader => reader.file(surviving)), null)
  assert.ok(await index.read(f.root, reader => reader.file(outside)))
})

test('Cleanup batches remove only successfully moved files from the shared index', async t => {
  const f = await fixture(t)
  const items = await Promise.all(Array.from({ length: 8 }, async (_, i) => {
    const target = path.join(f.root, `cache-${i}.tmp`)
    await fs.writeFile(target, 'fixture')
    return { id: String(i), path: target, risk: 'safe', type: 'cache', itemKind: 'file' }
  }))
  const index = createUnifiedIndex({ directory: f.directory, scan: (root, filename) => buildIndex(root, filename, { probe }) })
  t.after(() => index.dispose())
  await index.ensure(f.root)
  let updates = 0
  const result = await require('./cleanup-engine').trashSafeItems(items, async target => {
    if (target === items[3].path) throw Error('busy')
    await fs.unlink(target)
  }, undefined, { afterTrash: async paths => { updates++; await index.forgetMissingMany(paths) } })
  assert.equal(result.count, 7)
  assert.equal(updates, 1)
  assert.equal(await index.read(f.root, reader => reader.page().total), 1)
  assert.ok(await index.read(f.root, reader => reader.file(items[3].path)))
})

test('Live analyses pin their exact source generation until disposed', async t => {
  const f = await fixture(t); await fs.writeFile(path.join(f.root, 'keep.bin'), 'fixture')
  const index = createUnifiedIndex({ directory: f.directory, scan: (root, filename) => buildIndex(root, filename, { probe }) })
  t.after(() => index.dispose())
  const first = await index.ensure(f.root)
  const filename = await index.analysisFile(), writer = require('./indexed-analysis-store').analysisWriter(filename, 'search')
  writer.scope(1, first); writer.add(1, 1, 7); writer.finish()
  await index.ensure(f.root, { refresh: true }); await index.info()
  assert.ok(await fs.stat(first.filename), 'a sweep must not delete a source pinned by active pages')
  await index.removeAnalysis(filename); await index.info()
  await assert.rejects(fs.stat(first.filename), { code: 'ENOENT' })
})

test('Clear can remove a corrupted owned record but preserves replaced or unknown targets', async t => {
  const f = await fixture(t); await fs.writeFile(path.join(f.root, 'keep.bin'), 'fixture')
  const index = createUnifiedIndex({ directory: f.directory, scan: (root, filename) => buildIndex(root, filename, { probe }) })
  t.after(() => index.dispose())
  const snapshot = await index.ensure(f.root)
  await fs.writeFile(snapshot.filename, 'corrupted but same file identity')
  assert.equal((await index.clear()).cleared, true)
  index.startManual()
  const next = await index.ensure(f.root)
  await fs.rename(next.filename, next.filename + '.original')
  await fs.writeFile(next.filename, 'unrelated replacement')
  await assert.rejects(index.clear(), /身份已变化/)
  assert.equal(await fs.readFile(next.filename, 'utf8'), 'unrelated replacement')
  assert.equal(await fs.readFile(path.join(f.root, 'keep.bin'), 'utf8'), 'fixture')
})

test('Crash candidates are reaped but a corrupted reference cannot cause partial clear', async t => {
  const f = await fixture(t); await fs.writeFile(path.join(f.root, 'keep.bin'), 'fixture')
  const index = createUnifiedIndex({ directory: f.directory, scan: (root, filename) => buildIndex(root, filename, { probe }) })
  t.after(() => index.dispose())
  const snapshot = await index.ensure(f.root)
  const orphan = await index.analysisFile(), writer = require('./indexed-analysis-store').analysisWriter(orphan, 'search')
  writer.finish(); await index.dispose()
  const restarted = createUnifiedIndex({ directory: f.directory })
  t.after(() => restarted.dispose())
  await restarted.info(); await assert.rejects(fs.stat(orphan), { code: 'ENOENT' })
  const ref = (await fs.readdir(f.directory)).find(name => name.startsWith('volume-'))
  await fs.writeFile(path.join(f.directory, ref), JSON.stringify({ kind: 'unknown' }))
  await assert.rejects(restarted.clear(), /归属/)
  assert.ok(await fs.stat(snapshot.filename), 'all references must be validated before any deletion')
})

test('Record write failure is not mislabeled as an unreadable user directory', async t => {
  const f = await fixture(t); await fs.writeFile(path.join(f.root, 'keep.bin'), 'fixture')
  let issues = 0, finished = false, closed = false
  await assert.rejects(buildIndex(f.root, path.join(f.base, 'unused.sqlite'), { probe, writerFactory: () => ({
    directory: () => 1, file: () => { throw Error('simulated record write failure') }, issue: () => { issues++ },
    finish: () => { finished = true }, close: () => { closed = true }
  }) }), /record write failure/)
  assert.equal(issues, 0); assert.equal(finished, false); assert.equal(closed, true)
})

test('A locked record after an OS removal cannot keep serving a vanished file', async t => {
  const f = await fixture(t), target = path.join(f.root, 'removed.tmp')
  await fs.writeFile(target, 'fixture')
  let scans = 0
  const index = createUnifiedIndex({ directory: f.directory, scan: (root, filename) => { scans++; return buildIndex(root, filename, { probe }) } })
  t.after(() => index.dispose())
  const snapshot = await index.ensure(f.root), db = require('./unified-index-store').openIndex(snapshot.filename, { readOnly: false })
  try {
    db.exec('BEGIN IMMEDIATE'); await fs.unlink(target)
    await assert.rejects(index.forgetMissing(target), /locked|busy/)
  } finally { db.exec('ROLLBACK'); db.close() }
  assert.equal(await index.read(f.root, reader => reader.file(target)), null)
  assert.equal(scans, 2, 'only a freshly revalidated generation can serve new consumers after a failed update')
})

test('Whole-root page fast-path matches filtered ordering and falls back safely if out-of-root rows exist', async t => {
  const f = await fixture(t), filename = path.join(f.base, 'fast-page.sqlite')
  const { indexWriter } = require('./unified-index-store')
  const stat = { size: 10n, dev: 1n, ino: 1n, nlink: 1n, mtimeNs: 1n, ctimeNs: 1n, birthtimeNs: 1n }
  const writer = indexWriter(filename)
  const insideDir = writer.directory(f.root, stat)
  const outsideDir = writer.directory(path.join(f.base, 'outside'), stat)
  for (let i = 0; i < 6; i++) writer.file(path.join(f.root, `in-${i}.bin`), { ...stat, size: BigInt(10 + i), ino: BigInt(i + 2) }, insideDir)
  writer.file(path.join(f.base, 'outside', 'huge.bin'), { ...stat, size: 9999n, ino: 100n }, outsideDir)
  writer.finish({ root: f.root, files: 6, partial: false })
  const reader = indexReader(filename)
  try {
    const page = reader.page(f.root, { offset: 0, limit: 10 })
    assert.equal(page.total, 6)
    assert.equal(page.items.length, 6)
    assert.ok(page.items.every(item => item.path.startsWith(f.root)))
    const next = reader.nextPage(f.root, { offset: 2, limit: 2, total: 6, afterBytes: page.items[1].bytes, afterId: Number(page.items[1].id) })
    assert.deepEqual(next.items, page.items.slice(2, 4))
    const prev = reader.previousPage(f.root, { offset: 0, limit: 2, total: 6, beforeBytes: next.items[0].bytes, beforeId: Number(next.items[0].id) })
    assert.deepEqual(prev.items, page.items.slice(0, 2))
  } finally { reader.close() }
})
