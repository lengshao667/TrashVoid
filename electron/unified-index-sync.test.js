const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { createUnifiedIndex } = require('./unified-index')
const { buildIndex } = require('./unified-index-scan')
const { indexReader, stamp } = require('./unified-index-store')
const { validatePoint, changedDirectories, reconcileChanges, hasMetadataChanges } = require('./unified-index-sync')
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

test('Concurrent metadata checks preserve change, missing-file and cancellation decisions', async t => {
  const f = await fixture(t), files = Array.from({ length: 20 }, (_, index) => path.join(f.root, `check-${index}.tmp`))
  await Promise.all(files.map(file => fs.writeFile(file, 'fixture')))
  const filename = path.join(f.base, 'snapshot.sqlite'), state = await buildIndex(f.root, filename, { probe, native: false })
  const snapshot = { filename, state }, plan = { paths: [], files, unresolved: 0 }
  let active = 0, peak = 0
  const concurrentProbe = async () => {
    peak = Math.max(peak, ++active)
    try { await new Promise(resolve => setImmediate(resolve)); return { allowed: true } } finally { active-- }
  }
  assert.equal(await hasMetadataChanges(snapshot, plan, { probe: concurrentProbe }), false)
  assert.ok(peak > 1 && peak <= 8)
  await fs.writeFile(files[17], 'changed')
  assert.equal(await hasMetadataChanges(snapshot, plan, { probe }), true)
  await fs.unlink(files[0])
  assert.equal(await hasMetadataChanges(snapshot, { ...plan, files: [files[0]] }, { probe }), true)
  assert.equal(await hasMetadataChanges(snapshot, { ...plan, files: [path.join(f.root, 'never-present.tmp')] }, { probe }), false)
  const controller = new AbortController(), release = Promise.withResolvers(), started = Promise.withResolvers()
  const pending = hasMetadataChanges(snapshot, { ...plan, files: files.slice(1) }, { signal: controller.signal, probe: async () => {
    started.resolve(); await release.promise; return { allowed: true }
  } })
  await started.promise; controller.abort(); release.resolve()
  await assert.rejects(pending, error => error.code === 'ABORT_ERR')
})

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

test('A wide-identity baseline does not use a 64-bit journal to update records', async t => {
  const f = await fixture(t)
  const index = f.create({ scan: async (root, filename, config) => {
    f.state.scans++
    return { ...await buildIndex(root, filename, { probe, excludedRoots: config.excludedRoots }), wideIdentity: true }
  } })
  t.after(() => index.dispose())
  const first = await index.ensure(f.root)
  assert.equal(first.state.wideIdentity, true); assert.equal(first.state.journal, null); assert.equal(first.state.syncUnavailable, true)
  await index.ensure(f.root, { refresh: true })
  assert.equal(f.state.scans, 2)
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

test('An unresolved change stays partial after later updates and restart', async t => {
  const f = await fixture(t), index = f.create(); t.after(() => index.dispose())
  const originalResolve = f.journal.resolve
  f.journal.resolve = async (root, ids) => (await originalResolve(root, ids)).map(row => ['1234567', '7654321'].includes(row.id) ? { id: row.id, error: 5 } : row)
  await index.ensure(f.root)
  f.update([{ id: '1234567', parent: '7654321', reason: 0x80000001, directory: false }])
  const uncertain = await index.ensure(f.root, { refresh: true })
  assert.equal(uncertain.state.partial, true); assert.equal(uncertain.state.journalUnresolved, 1)
  const target = path.join(f.root, 'later.tmp'); await fs.writeFile(target, 'later')
  const id = String((await fs.lstat(target, { bigint: true })).ino); f.state.parents.set(id, target)
  f.update([{ id, parent: f.rootId, reason: 0x80000100, directory: false }])
  const later = await index.ensure(f.root, { refresh: true })
  assert.equal(later.state.partial, true); assert.ok(later.state.journalUnresolved > 0)
  await index.dispose()
  const restarted = f.create(); t.after(() => restarted.dispose())
  const restored = await restarted.ensure(f.root)
  assert.equal(restored.state.partial, true); assert.ok(restored.state.journalUnresolved > 0)
  assert.equal(await restarted.read(f.root, reader => reader.file(target).bytes), 5)
})

test('Unresolved-only changes on an already partial record advance safely without copying the database', async t => {
  const f = await fixture(t), denied = path.join(f.root, 'denied'); await fs.mkdir(denied)
  f.journal.resolve = async (_root, ids) => ids.map(id => ({ id, error: 5 }))
  let scans = 0
  const create = () => f.create({ scan: async (root, filename, config) => {
    scans++
    return buildIndex(root, filename, { excludedRoots: config.excludedRoots, probe: async target => target === denied ? { allowed: false, code: 'EACCES' } : { allowed: true } })
  } })
  const index = create(); t.after(() => index.dispose())
  const first = await index.ensure(f.root); assert.equal(first.state.partial, true)
  f.update([{ id: '1234567', parent: '7654321', reason: 0x80000001, directory: false }])
  const updated = await index.ensure(f.root, { refresh: true })
  assert.equal(updated.filename, first.filename); assert.equal(scans, 1)
  assert.equal(updated.state.partial, true); assert.ok(updated.state.journalUnresolved > 0)
  await index.dispose()
  const restarted = create(); t.after(() => restarted.dispose())
  const restored = await restarted.ensure(f.root)
  assert.equal(restored.filename, first.filename); assert.equal(restored.state.partial, true)
  assert.ok(restored.state.journalUnresolved > 0)
})

test('A failed cursor save never advances the live journal checkpoint', async t => {
  const f = await fixture(t), index = f.create(); t.after(() => index.dispose())
  const first = await index.ensure(f.root), previous = first.state.journal.next
  f.update([])
  const rename = fs.rename
  const mocked = t.mock.method(fs, 'rename', async (source, target) => {
    if (String(target).startsWith(f.directory) && path.basename(target).startsWith('volume-')) throw Object.assign(Error('fixture cursor write failed'), { code: 'EIO' })
    return rename(source, target)
  })
  try { await assert.rejects(index.ensure(f.root, { refresh: true }), /fixture cursor write failed/) }
  finally { mocked.mock.restore() }
  const unchanged = await index.ensure(f.root)
  assert.equal(unchanged.state.journal.next, previous)
  assert.equal(unchanged.state.syncUnavailable, true)
  const retried = await index.ensure(f.root, { refresh: true })
  assert.equal(retried.state.journal.next, f.state.point.next)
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

test('A hardlink moved into the selected scope updates both its new and existing names', { skip: !require('./native-index-scan').supportedHost() }, async t => {
  const f = await fixture(t), original = path.join(f.root, 'existing.tmp'), outside = path.join(f.base, 'outside.tmp'), moved = path.join(f.root, 'moved.tmp')
  await fs.writeFile(original, 'hardlink fixture'); await fs.link(original, outside)
  const filename = path.join(f.base, 'native-baseline.sqlite')
  const state = await require('./scoped-index-scan').buildScopedIndex(f.root, filename, { scopes: [f.root] })
  assert.equal(state.linksDerived, true)
  const old = indexReader(filename)
  try { assert.equal(old.file(original).links, 1) } finally { old.close() }
  await fs.rename(outside, moved)
  const next = path.join(f.base, 'native-updated.sqlite')
  await reconcileChanges({ root: f.root, filename, state }, next,
    { point: { id: '1', first: '0', next: '10' }, paths: [], files: [moved], recursive: new Set(), unresolved: 0, changedRecords: 1 }, { probe })
  const reader = indexReader(next)
  try { assert.equal(reader.file(original).links, 2); assert.equal(reader.file(moved).links, 2) } finally { reader.close() }
})

test('A large change queue processes newly discovered folders and reports remaining work accurately', async t => {
  const f = await fixture(t), filename = path.join(f.base, 'queue-baseline.sqlite')
  const state = await buildIndex(f.root, filename, { probe })
  const nested = path.join(f.root, 'new-folder', 'nested'); await fs.mkdir(nested, { recursive: true })
  await fs.writeFile(path.join(nested, 'deep.tmp'), 'deep')
  const targets = Array.from({ length: 400 }, (_, i) => path.join(f.root, `change-${i}.tmp`))
  for (let offset = 0; offset < targets.length; offset += 50) await Promise.all(targets.slice(offset, offset + 50).map(target => fs.writeFile(target, 'new')))
  const pending = [], output = path.join(f.base, 'queue-updated.sqlite')
  const result = await reconcileChanges({ root: f.root, filename, state }, output,
    { point: { id: '1', first: '0', next: '10' }, paths: [], files: [path.dirname(nested), ...targets], recursive: new Set(), unresolved: 0, changedRecords: targets.length + 1 },
    { probe, onProgress: value => pending.push(value.pendingDirectories) })
  assert.equal(result.files, 401); assert.equal(result.synchronizedDirectories, 2)
  assert.equal(pending[0], 401); assert.equal(pending.at(-1), 0); assert.ok(pending.every(value => value >= 0))
  const reader = indexReader(output)
  try { assert.equal(reader.page().total, 401); assert.ok(reader.file(path.join(nested, 'deep.tmp'))); assert.ok(reader.file(targets.at(-1))) }
  finally { reader.close() }
})

test('Background reconciliation keeps the event loop responsive and cancellation preserves the original index', async t => {
  const f = await fixture(t), keep = path.join(f.root, 'keep.tmp'), filename = path.join(f.base, 'worker-baseline.sqlite')
  await fs.writeFile(keep, 'keep')
  const state = await buildIndex(f.root, filename, { probe })
  const targets = Array.from({ length: 80 }, (_, i) => path.join(f.root, `worker-change-${i}.tmp`))
  await Promise.all(targets.map(target => fs.writeFile(target, 'fixture')))
  const cancellation = new SharedArrayBuffer(4), flag = new Int32Array(cancellation), output = path.join(f.base, 'worker-candidate.sqlite')
  const runner = require('./unified-index').createReconcileRunner({ idleMs: 20 })
  let ticks = 0, progressSeen = false
  const timer = setInterval(() => { ticks++ }, 10)
  try {
    await assert.rejects(runner.run({ root: f.root, filename, state }, output,
      { point: { id: '1', first: '0', next: '10' }, paths: [], files: targets, recursive: new Set(), unresolved: 0, changedRecords: targets.length },
      { cancellation, storageRoots: [], excludedRoots: [], onProgress: value => { if (value.files > 0) { progressSeen = true; Atomics.store(flag, 0, 1) } } }), { code: 'ABORT_ERR' })
    const retried = path.join(f.base, 'worker-retried.sqlite')
    const result = await runner.run({ root: f.root, filename, state }, retried,
      { point: { id: '1', first: '0', next: '10' }, paths: [], files: targets, recursive: new Set(), unresolved: 0, changedRecords: targets.length },
      { cancellation: new SharedArrayBuffer(4), storageRoots: [], excludedRoots: [] })
    assert.equal(result.files, 81)
    const refreshed = indexReader(retried)
    try { assert.equal(refreshed.file(targets.at(-1)).bytes, 7) } finally { refreshed.close() }
    await assert.rejects(runner.run({ root: f.root, filename: path.join(f.base, 'missing.sqlite'), state }, path.join(f.base, 'worker-failed.sqlite'),
      { point: { id: '1', first: '0', next: '10' }, paths: [], files: [targets[0]], recursive: new Set(), unresolved: 0, changedRecords: 1 },
      { cancellation: new SharedArrayBuffer(4), storageRoots: [], excludedRoots: [] }), { code: 'ENOENT' })
    await new Promise(resolve => setTimeout(resolve, 60))
    const afterIdle = await runner.run({ root: f.root, filename, state }, path.join(f.base, 'worker-after-idle.sqlite'),
      { point: { id: '1', first: '0', next: '10' }, paths: [], files: [targets[0]], recursive: new Set(), unresolved: 0, changedRecords: 1 },
      { cancellation: new SharedArrayBuffer(4), storageRoots: [], excludedRoots: [] })
    assert.equal(afterIdle.files, 2)
  } finally { clearInterval(timer); await runner.dispose() }
  await assert.rejects(runner.run({ root: f.root, filename, state }, output, {}, { cancellation: new SharedArrayBuffer(4) }), /已停止/)
  assert.equal(progressSeen, true); assert.ok(ticks > 0)
  const reader = indexReader(filename)
  try { assert.equal(reader.page().total, 1); assert.equal(reader.file(keep).bytes, 4); assert.equal(reader.file(targets[0]), null) }
  finally { reader.close() }
})

test('Incremental reconciliation rejects an unselected sibling before copying records', async t => {
  const f = await fixture(t), selected = path.join(f.root, 'selected'), outside = path.join(f.root, 'outside')
  await fs.mkdir(selected); await fs.mkdir(outside)
  const forbidden = path.join(outside, 'private.tmp'); await fs.writeFile(forbidden, 'outside')
  const filename = path.join(f.base, 'scoped-baseline.sqlite')
  const state = await require('./scoped-index-scan').buildScopedIndex(f.root, filename, { scopes: [selected], native: false, probe })
  const output = path.join(f.base, 'unsafe-output.sqlite')
  await assert.rejects(reconcileChanges({ root: f.root, filename, state }, output,
    { point: { id: '1', first: '0', next: '10' }, paths: [], files: [forbidden], recursive: new Set(), unresolved: 0, changedRecords: 1 }, { probe }),
  /超出原扫描范围/)
  await assert.rejects(fs.stat(output), { code: 'ENOENT' })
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

test('Real Windows journal catches up after restart or reports a conservative hardlink rebuild', { skip: process.platform !== 'win32' }, async t => {
  const f = await fixture(t), volume = path.parse(f.root).root, rebuildReasons = []
  function create() {
    const native = createChangeJournal()
    return f.create({ changeJournal: { query: () => native.query(volume), read: (_root, ...args) => native.read(volume, ...args), resolve: (_root, ids) => native.resolve(volume, ids), dispose: () => native.dispose() },
      onProgress: value => { if (value.rebuildReason) rebuildReasons.push(value.rebuildReason) } })
  }
  function assertCatchup(previousScans, previousReasons) {
    if (f.state.scans === previousScans) return
    assert.equal(f.state.scans, previousScans + 1)
    assert.ok(rebuildReasons.slice(previousReasons).some(reason => /文件链接发生变化/.test(reason)), 'An extra scan must have a hardlink-change reason')
    t.diagnostic('The volume journal contained a hardlink change; the index safely rebuilt the scope.')
  }
  const first = create(), original = path.join(f.root, '实际同步_😀.tmp')
  try {
    await first.ensure(f.root)
    await fs.writeFile(original, 'created while running')
    const beforeScans = f.state.scans, beforeReasons = rebuildReasons.length
    await first.ensure(f.root, { refresh: true })
    assert.equal(await first.read(f.root, reader => reader.file(original).bytes), 21)
    assertCatchup(beforeScans, beforeReasons)
  } finally { await first.dispose() }
  await fs.unlink(original)
  const replacement = path.join(f.root, '退出后新增.tmp'); await fs.writeFile(replacement, 'offline change')
  const second = create()
  try {
    const beforeScans = f.state.scans, beforeReasons = rebuildReasons.length
    await second.ensure(f.root)
    assertCatchup(beforeScans, beforeReasons)
    assert.equal(await second.read(f.root, reader => reader.file(original)), null)
    assert.equal(await second.read(f.root, reader => reader.file(replacement).bytes), 14)
  } finally { await second.dispose() }
})

test('An unrelated real hardlink change conservatively rebuilds a legacy journal scope', { skip: process.platform !== 'win32' }, async t => {
  const f = await fixture(t), volume = path.parse(f.root).root, outside = path.join(f.base, 'outside')
  await fs.mkdir(outside)
  const original = path.join(outside, 'one.tmp'), linked = path.join(outside, 'link.tmp')
  await fs.writeFile(original, 'outside fixture')
  await fs.writeFile(path.join(f.root, 'keep.tmp'), 'inside fixture')
  const native = createChangeJournal(), progress = []
  const index = f.create({ changeJournal: { query: () => native.query(volume), read: (_root, ...args) => native.read(volume, ...args), resolve: (_root, ids) => native.resolve(volume, ids), dispose: () => native.dispose() }, onProgress: value => progress.push(value) })
  try {
    await index.ensure(f.root)
    await fs.link(original, linked)
    await index.ensure(f.root, { refresh: true })
    assert.equal(f.state.scans, 2)
    assert.ok(progress.some(value => /文件链接发生变化/.test(value.rebuildReason || '')))
    assert.equal(await index.read(f.root, reader => reader.file(path.join(f.root, 'keep.tmp')).bytes), 14)
    assert.equal(await fs.readFile(linked, 'utf8'), 'outside fixture')
  } finally { await index.dispose() }
})
