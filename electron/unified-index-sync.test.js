const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { createUnifiedIndex } = require('./unified-index')
const { buildIndex } = require('./unified-index-scan')
const { indexReader, stamp } = require('./unified-index-store')
const { validatePoint, changedDirectories, reconcileChanges } = require('./unified-index-sync')
const { createChangeJournal } = require('./windows-change-journal')
const probe = async () => ({ allowed: true })

async function fixture(t) {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'qa-file-changes-')), root = path.join(base, 'data'), directory = path.join(base, 'records')
  await fs.mkdir(root)
  t.after(async () => { assert.equal(path.dirname(base), os.tmpdir()); assert.ok(path.basename(base).startsWith('qa-file-changes-')); await fs.rm(base, { recursive: true, force: true }) })
  const rootId = String((await fs.lstat(root, { bigint: true })).ino)
  const state = { point: { id: '18446744073709551001', first: '0', next: '10' }, rows: [], parents: new Map([[rootId, root]]), scans: 0, reads: [], fail: false, changes: 0 }
  const journal = {
    query: async () => ({ ...state.point }),
    read: async (_root, _point, start, end) => { if (state.fail) throw Object.assign(Error('Read denied'), { code: 'EJOURNAL' }); state.reads.push({ start, end }); return { next: end, rows: start === end ? [] : state.rows } },
    resolve: async (_root, ids) => ids.map(id => state.parents.has(id) ? { id, path: state.parents.get(id), error: 0 } : { id, error: 2 }),
    dispose() {}
  }
  function update(rows = [{ id: rootId, parent: rootId, name: 'change', reason: 0x8000, directory: true }]) { state.point.next = String(BigInt(state.point.next) + 10n); state.rows = rows }
  const create = (options = {}) => createUnifiedIndex({ directory, changeJournal: journal, syncInterval: 0,
    scan: (target, filename, config) => { state.scans++; return buildIndex(target, filename, { probe, excludedRoots: config.excludedRoots }) },
    onSynchronized: async () => { state.changes++ }, ...options })
  return { base, root, directory, rootId, state, journal, create, update }
}

test('Persistent index catches creates, size changes and removals without another full traversal, including restart', async t => {
  const f = await fixture(t), original = path.join(f.root, 'old.tmp')
  await fs.writeFile(original, 'old')
  const first = f.create(); const initial = await first.ensure(f.root)
  const pinned = first.retain(initial)
  await fs.unlink(original); await fs.writeFile(path.join(f.root, 'new.tmp'), 'new data')
  f.update()
  const updated = await first.ensure(f.root, { refresh: true })
  assert.equal(f.state.scans, 1); assert.equal(updated.state.syncMode, 'incremental')
  assert.equal(await first.read(f.root, reader => reader.file(original)), null)
  assert.equal(await first.read(f.root, reader => reader.file(path.join(f.root, 'new.tmp')).bytes), 8)
  const old = indexReader(initial.filename); assert.ok(old.file(original)); old.close(); pinned()
  await first.dispose()
  await fs.writeFile(path.join(f.root, 'new.tmp'), 'after restart')
  f.update()
  const second = f.create(); t.after(() => second.dispose())
  await second.ensure(f.root)
  assert.equal(f.state.scans, 1)
  assert.equal(await second.read(f.root, reader => reader.file(path.join(f.root, 'new.tmp')).bytes), 13)
  assert.equal(await second.read(f.root, reader => reader.file(original)), null)
  assert.equal(f.state.changes, 2)
  assert.equal((await second.clear()).cleared, true)
  assert.equal((await fs.readFile(path.join(f.root, 'new.tmp'), 'utf8')), 'after restart')
})

test('An unchanged journal reuses the same database and advances a small durable cursor without cloning it', async t => {
  const f = await fixture(t), index = f.create(); t.after(() => index.dispose())
  const initial = await index.ensure(f.root), before = await fs.stat(initial.filename, { bigint: true })
  f.update([])
  const result = await index.ensure(f.root, { refresh: true }), after = await fs.stat(result.filename, { bigint: true })
  assert.equal(result.filename, initial.filename); assert.equal(before.mtimeNs, after.mtimeNs)
  assert.equal(f.state.scans, 1); assert.equal(f.state.changes, 0)
  await index.dispose()
  const readCount = f.state.reads.length, restarted = f.create(); t.after(() => restarted.dispose())
  assert.equal((await restarted.ensure(f.root)).state.journal.next, '20')
  assert.equal(f.state.reads.length, readCount)
})

test('Moved folders and deeply nested new files reconcile only the affected directories, never sibling trees', async t => {
  const f = await fixture(t), source = path.join(f.root, 'old'), destination = path.join(f.root, 'renamed'), sibling = path.join(f.root, 'old-keep')
  await fs.mkdir(path.join(source, 'deep'), { recursive: true }); await fs.writeFile(path.join(source, 'deep/file.tmp'), 'old')
  await fs.mkdir(sibling); await fs.writeFile(path.join(sibling, 'keep.tmp'), 'keep')
  const sourceId = String((await fs.lstat(source, { bigint: true })).ino), index = f.create(); t.after(() => index.dispose())
  await index.ensure(f.root)
  await fs.rename(source, destination)
  const nested = path.join(destination, 'new/nested'); await fs.mkdir(nested, { recursive: true }); await fs.writeFile(path.join(nested, 'added.tmp'), 'added')
  f.state.parents.set(sourceId, destination)
  f.update([{ id: sourceId, parent: f.rootId, name: 'renamed', reason: 0x2000, directory: true }, { id: '11', parent: sourceId, name: 'new', reason: 0x100, directory: true }])
  const result = await index.ensure(f.root, { refresh: true })
  assert.equal(f.state.scans, 1)
  assert.deepEqual(await index.read(f.root, reader => [...reader.files()].map(row => path.relative(f.root, row.path)).sort()), ['old-keep\\keep.tmp', 'renamed\\deep\\file.tmp', 'renamed\\new\\nested\\added.tmp'].map(value => value.replace(/\\/g, path.sep)).sort())
  assert.ok(result.state.synchronizedDirectories < 6)
})

test('Journal identity, missing ranges, malformed progress and hardlink changes cannot silently skip records', async t => {
  const f = await fixture(t), index = f.create(); t.after(() => index.dispose())
  await fs.writeFile(path.join(f.root, 'file.tmp'), 'data'); await index.ensure(f.root)
  f.state.point.id = '2'; f.update()
  await index.ensure(f.root, { refresh: true }); assert.equal(f.state.scans, 2)
  f.state.point.first = '100'; f.state.point.next = '110'
  await index.ensure(f.root, { refresh: true }); assert.equal(f.state.scans, 3)
  f.update([{ id: '7', parent: f.rootId, name: 'link', reason: 0x10000, directory: false }])
  await index.ensure(f.root, { refresh: true }); assert.equal(f.state.scans, 4)
  assert.throws(() => validatePoint({ id: 9007199254740992, first: '0', next: '1' }), /无法核对/)
})

test('Case-only file and folder renames do not leave duplicate old names', async t => {
  const f = await fixture(t), folder = path.join(f.root, 'CaseFolder'); await fs.mkdir(folder)
  await fs.writeFile(path.join(folder, 'CaseFile.tmp'), 'case')
  const id = String((await fs.lstat(folder, { bigint: true })).ino), index = f.create(); t.after(() => index.dispose())
  await index.ensure(f.root)
  const renamed = path.join(f.root, 'casefolder'); await fs.rename(folder, renamed)
  await fs.rename(path.join(renamed, 'CaseFile.tmp'), path.join(renamed, 'casefile.tmp'))
  f.state.parents.set(id, renamed)
  f.update([{ id, parent: f.rootId, name: 'casefolder', reason: 0x2000, directory: true }, { id: '7', parent: id, name: 'casefile.tmp', reason: 0x2000, directory: false }])
  const result = await index.ensure(f.root, { refresh: true })
  assert.equal(result.state.files, 1)
  assert.deepEqual(await index.read(f.root, reader => [...reader.files()].map(row => row.path)), [path.join(renamed, 'casefile.tmp')])
})

test('Denied journal reads preserve the last snapshot and report stale data rather than falsely rebuilding or completing', async t => {
  const f = await fixture(t), progress = [], index = f.create({ onProgress: row => progress.push(row) }); t.after(() => index.dispose())
  const initial = await index.ensure(f.root); f.state.fail = true; f.update()
  await assert.rejects(index.ensure(f.root, { refresh: true }), /Read denied/)
  assert.equal(f.state.scans, 1); assert.equal(progress.at(-1).state, 'stale')
  assert.equal(progress.at(-1).syncUnavailable, true)
  assert.equal((await index.ensure(f.root)).filename, initial.filename)
})

test('Replacing a file with a directory and back keeps the new contents without ghost files or folders', async t => {
  const f = await fixture(t), target = path.join(f.root, 'same-name'), index = f.create(); t.after(() => index.dispose())
  await fs.writeFile(target, 'original'); const oldFile = String((await fs.lstat(target, { bigint: true })).ino)
  await index.ensure(f.root)
  await fs.unlink(target); await fs.mkdir(target); await fs.writeFile(path.join(target, 'child.tmp'), 'new child')
  const folder = String((await fs.lstat(target, { bigint: true })).ino); f.state.parents.set(folder, target)
  f.update([{ id: oldFile, parent: f.rootId, reason: 0x80000200, directory: false }, { id: folder, parent: f.rootId, reason: 0x80000100, directory: true }])
  let result = await index.ensure(f.root, { refresh: true })
  assert.equal(result.state.files, 1); assert.equal(result.state.directories, 2)
  assert.equal(await index.read(f.root, reader => reader.file(target)), null)
  assert.ok(await index.read(f.root, reader => reader.file(path.join(target, 'child.tmp'))))
  await fs.rm(target, { recursive: true }); await fs.writeFile(target, 'new file')
  const file = String((await fs.lstat(target, { bigint: true })).ino); f.state.parents.delete(folder); f.state.parents.set(file, target)
  f.update([{ id: folder, parent: f.rootId, reason: 0x80000200, directory: true }, { id: file, parent: f.rootId, reason: 0x80000100, directory: false }])
  result = await index.ensure(f.root, { refresh: true })
  assert.equal(result.state.files, 1); assert.equal(result.state.directories, 1)
  assert.equal(await index.read(f.root, reader => reader.file(target).bytes), 8)
})

test('An open writer is rechecked until close even when the journal has no further size-change record', async t => {
  const f = await fixture(t), file = path.join(f.root, 'download.tmp'), index = f.create(); t.after(() => index.dispose())
  await index.ensure(f.root)
  await fs.writeFile(file, 'first')
  const id = String((await fs.lstat(file, { bigint: true })).ino)
  f.state.parents.set(id, file)
  f.update([{ id, parent: f.rootId, name: '', reason: 2, directory: false }])
  const first = await index.ensure(f.root, { refresh: true })
  assert.equal((await index.ensure(f.root, { refresh: true })).filename, first.filename, 'open but unchanged files do not clone the database')
  await fs.writeFile(file, 'still writing without a new reason bit')
  const result = await index.ensure(f.root, { refresh: true })
  assert.equal(result.state.journal.pending.length, 1)
  assert.equal(await index.read(f.root, reader => reader.file(file).bytes), Buffer.byteLength('still writing without a new reason bit'))
  f.update([{ id, parent: f.rootId, name: '', reason: 0x80000000, directory: false }])
  assert.equal((await index.ensure(f.root, { refresh: true })).state.journal.pending.length, 0)
  assert.equal(f.state.scans, 1)
})

test('One changed file among many siblings updates exactly that file without enumerating its parent', async t => {
  const f = await fixture(t), index = f.create(); t.after(() => index.dispose())
  for (let i = 0; i < 300; i++) await fs.writeFile(path.join(f.root, `sibling-${i}.tmp`), 'old')
  await index.ensure(f.root)
  const target = path.join(f.root, 'sibling-100.tmp'), id = String((await fs.lstat(target, { bigint: true })).ino)
  f.state.parents.set(id, target)
  await fs.writeFile(target, 'changed file only')
  f.update([{ id, parent: f.rootId, name: '', reason: 0x80000002, directory: false }])
  const result = await index.ensure(f.root, { refresh: true })
  assert.equal(result.state.files, 300); assert.equal(result.state.synchronizedFiles, 1); assert.equal(result.state.synchronizedDirectories, 0)
  assert.equal(await index.read(f.root, reader => reader.file(target).bytes), 17)
  assert.equal(f.state.scans, 1)
})

test('Failed enumeration retains unseen files and old nested permission failures; cancellation never promotes changes', async t => {
  const f = await fixture(t), nested = path.join(f.root, 'private'); await fs.mkdir(nested); await fs.writeFile(path.join(nested, 'keep.tmp'), 'keep')
  const filename = path.join(f.base, 'baseline.sqlite')
  const state = await buildIndex(f.root, filename, { probe })
  const snapshot = { root: f.root, filename, state: { ...state, journal: { id: '1', first: '0', next: '10' } } }
  const plan = { point: { id: '1', first: '0', next: '20' }, paths: [nested], recursive: new Set(), unresolved: 0, changedRecords: 1 }
  const failed = path.join(f.base, 'failed.sqlite')
  const updated = await reconcileChanges(snapshot, failed, plan, { probe, io: { ...fs, opendir: async () => { throw Object.assign(Error('denied'), { code: 'EACCES' }) } } })
  assert.equal(updated.partial, true); assert.equal(updated.permissions, 1)
  const reader = indexReader(failed); assert.ok(reader.file(path.join(nested, 'keep.tmp'))); reader.close()
  await assert.rejects(reconcileChanges(snapshot, path.join(f.base, 'cancelled.sqlite'), plan, { probe, signal: { aborted: true } }), { code: 'ABORT_ERR' })
  assert.equal(stamp(await fs.stat(f.root, { bigint: true })), state.rootIdentity)
})

test('Automatic syncing pauses for foreground work, respects record clearing and stops when disposed', async t => {
  const f = await fixture(t); let busy = true
  const index = f.create({ syncInterval: 25, canSynchronize: () => !busy }); t.after(() => index.dispose())
  await index.ensure(f.root); f.update([])
  await new Promise(resolve => setTimeout(resolve, 70)); assert.equal(f.state.reads.length, 1)
  busy = false
  for (let i = 0; i < 30 && f.state.reads.length < 2; i++) await new Promise(resolve => setTimeout(resolve, 20))
  assert.ok(f.state.reads.length >= 2)
  busy = true
  for (let i = 0; i < 100 && index.busy(); i++) await new Promise(resolve => setTimeout(resolve, 20))
  assert.equal(index.busy(), false, 'wait for the in-flight synchronization, not a fixed delay')
  await index.clear()
  const count = f.state.reads.length; busy = false; await new Promise(resolve => setTimeout(resolve, 70)); assert.equal(f.state.reads.length, count)
})

test('Windows unprivileged journal reads observe create, rename and delete identities and resolve Unicode paths without a service', { skip: process.platform !== 'win32' }, async t => {
  const f = await fixture(t), journal = createChangeJournal(), volume = path.parse(f.root).root
  t.after(() => journal.dispose())
  const folder = path.join(f.root, '中文_😀'); await fs.mkdir(folder)
  const parentId = String((await fs.lstat(folder, { bigint: true })).ino)
  const point = await journal.query(volume), source = path.join(folder, '变化验证_😀.tmp'), renamed = path.join(folder, '改名验证_😀.tmp')
  await fs.writeFile(source, 'isolated sample')
  const fileId = String((await fs.lstat(source, { bigint: true })).ino)
  await fs.rename(source, renamed); await fs.unlink(renamed)
  const end = await journal.query(volume); let cursor = point.next, found = []
  while (BigInt(cursor) < BigInt(end.next)) {
    const page = await journal.read(volume, end, cursor, end.next)
    assert.ok(BigInt(page.next) > BigInt(cursor)); cursor = page.next
    found.push(...page.rows.filter(row => row.parent === parentId && row.id === fileId))
  }
  // Unprivileged reads may redact names. Reconciliation intentionally uses the
  // stable parent identity and fresh metadata rather than trusting those names.
  assert.ok(found.some(row => row.reason & 0x100))
  assert.ok(found.some(row => row.reason & 0x2000))
  assert.ok(found.some(row => row.reason & 0x200))
  const resolved = await journal.resolve(volume, [parentId]); assert.equal(path.resolve(resolved[0].path), path.resolve(folder))
})

test('Real Windows journal and persisted index catch up after TV stops without another source traversal', { skip: process.platform !== 'win32' }, async t => {
  const f = await fixture(t), volume = path.parse(f.root).root
  function create() {
    const native = createChangeJournal()
    return f.create({ changeJournal: { query: () => native.query(volume), read: (_root, ...args) => native.read(volume, ...args), resolve: (_root, ids) => native.resolve(volume, ids), dispose: () => native.dispose() } })
  }
  const first = create(), original = path.join(f.root, '实际同步_😀.tmp')
  try {
    await first.ensure(f.root)
    await fs.writeFile(original, 'created while running')
    await first.ensure(f.root, { refresh: true })
    assert.equal(await first.read(f.root, reader => reader.file(original).bytes), 21)
    assert.equal(f.state.scans, 1)
  } finally { await first.dispose() }
  await fs.unlink(original)
  const replacement = path.join(f.root, '退出后新增.tmp'); await fs.writeFile(replacement, 'offline change')
  const second = create()
  try {
    await second.ensure(f.root)
    assert.equal(f.state.scans, 1)
    assert.equal(await second.read(f.root, reader => reader.file(original)), null)
    assert.equal(await second.read(f.root, reader => reader.file(replacement).bytes), 14)
  } finally { await second.dispose() }
})
