const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { createScopedRuntime } = require('./scoped-runtime')
const { buildScopedIndex } = require('./scoped-index-scan')
const { indexReader } = require('./unified-index-store')

async function fixture(t, options = {}) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'tv-scoped-runtime-'))
  const records = path.join(root, 'new-records'), data = path.join(root, 'data'), selected = path.join(data, 'selected')
  await fs.mkdir(selected, { recursive: true }); await fs.writeFile(path.join(selected, 'a.tmp'), 'sample')
  const trace = []
  const service = createScopedRuntime({ directory: records, legacyDirectory: path.join(root, 'scan-records'), readerProfileDirectory: path.join(root, 'reader-profiles'), scan: async (container, filename, config) => {
    trace.push({ root: container, scopes: [...config.scopes] })
    return buildScopedIndex(container, filename, { ...config, native: false, probe: async () => ({ allowed: true }),
      signal: { get aborted() { return Boolean(Atomics.load(new Int32Array(config.cancellation), 0)) } } })
  }, ...options })
  t.after(async () => {
    await service.dispose()
    assert.equal(path.dirname(root), os.tmpdir()); assert.ok(path.basename(root).startsWith('tv-scoped-runtime-'))
    await fs.rm(root, { recursive: true, force: true })
  })
  return { root, records, data, selected, trace, service }
}

test('A repeated whole-scope check reuses the journal and preserves exclusions across restart', { skip: process.platform !== 'win32' }, async t => {
  let next = 10n, rows = [], rootId, selectedRoot
  const journalFactory = () => ({
    query: async () => ({ id: '1', first: '0', next: String(next) }),
    read: async (_volume, _point, start, end) => ({ next: end, rows: start === end ? [] : rows }),
    resolve: async (_volume, ids) => ids.map(id => id === rootId ? { id, path: selectedRoot, error: 0 } : { id, error: 2 }),
    dispose() {}
  })
  const f = await fixture(t, { changeJournalFactory: journalFactory })
  selectedRoot = f.root; rootId = String((await fs.lstat(selectedRoot, { bigint: true })).ino)
  const request = { label: 'journal scope', root: selectedRoot, scopes: [selectedRoot] }
  const first = await f.service.run(request, snapshot => snapshot)
  assert.equal(f.trace.length, 1)
  await fs.writeFile(path.join(selectedRoot, 'added.tmp'), 'new')
  next += 10n; rows = [{ id: rootId, parent: rootId, reason: 0x80008000, directory: true }]
  const updated = await f.service.run(request, snapshot => snapshot)
  assert.equal(f.trace.length, 1); assert.equal(updated.state.syncMode, 'incremental')
  assert.equal(updated.state.partial, true); assert.equal(updated.state.scopeComplete, false); assert.ok(updated.state.excludedRoots.length)
  const reader = indexReader(updated.filename)
  try { assert.equal(reader.file(path.join(selectedRoot, 'added.tmp')).bytes, 3) } finally { reader.close() }
  await f.service.dispose()
  const restarted = createScopedRuntime({ directory: f.records, legacyDirectory: path.join(f.root, 'scan-records'),
    readerProfileDirectory: path.join(f.root, 'reader-profiles'), changeJournalFactory: journalFactory,
    scan: () => { throw Error('unchanged scope must not be scanned again') } })
  try {
    const reused = await restarted.run(request, snapshot => snapshot)
    assert.equal(reused.filename, updated.filename); assert.equal(reused.state.partial, true)
    assert.notEqual(first.filename, updated.filename)
  } finally { await restarted.dispose() }
})

test('Real Windows journal updates a selected scope after file creation and deletion', { skip: process.platform !== 'win32' }, async t => {
  const { createChangeJournal } = require('./windows-change-journal')
  const probe = createChangeJournal()
  try { await probe.query(path.parse(os.tmpdir()).root) }
  catch { t.skip('Windows change journal unavailable'); return }
  finally { probe.dispose() }
  const progress = [], f = await fixture(t, { onProgress: value => progress.push(value) })
  const request = { label: 'real journal scope', root: f.data, scopes: [f.data] }
  await f.service.run(request, snapshot => snapshot)
  const created = path.join(f.data, '增量验证.tmp'), removed = path.join(f.selected, 'a.tmp')
  await fs.writeFile(created, 'new content'); await fs.unlink(removed)
  const updated = await f.service.run({ ...request, label: 'another real journal feature', owner: 'other' }, snapshot => snapshot)
  const reader = indexReader(updated.filename)
  try {
    assert.equal(reader.file(created).bytes, 11)
    assert.equal(reader.file(removed), null)
  } finally { reader.close() }
  if (f.trace.length !== 1) {
    assert.equal(f.trace.length, 2)
    assert.ok(progress.some(row => /链接发生变化|变化记录已失效/.test(row.rebuildReason || '')))
  } else assert.equal(updated.state.syncMode, 'incremental')
})

test('Different features reuse the same scope after checking for changes, while other scopes remain separate', { skip: process.platform !== 'win32' }, async t => {
  let next = 10n, rows = [], rootId, selectedRoot
  const journalFactory = () => ({ query: async () => ({ id: '1', first: '0', next: String(next) }),
    read: async (_volume, _point, start, end) => ({ next: end, rows: start === end ? [] : rows }),
    resolve: async (_volume, ids) => ids.map(id => id === rootId ? { id, path: selectedRoot, error: 0 } : { id, error: 2 }), dispose() {} })
  const f = await fixture(t, { changeJournalFactory: journalFactory })
  selectedRoot = f.data; rootId = String((await fs.lstat(selectedRoot, { bigint: true })).ino)
  const base = { root: selectedRoot, scopes: [selectedRoot] }
  let release
  const first = await f.service.run({ ...base, label: '空间统计', owner: 'one' }, snapshot => { release = f.service.retain(snapshot); return snapshot })
  await fs.writeFile(path.join(selectedRoot, 'new.tmp'), 'fresh')
  next += 10n; rows = [{ id: rootId, parent: rootId, reason: 0x80008000, directory: true }]
  const second = await f.service.run({ ...base, label: '大文件', owner: 'two' }, snapshot => snapshot)
  assert.equal(f.trace.length, 1); assert.equal(second.state.syncMode, 'incremental')
  const reader = indexReader(second.filename)
  try { assert.equal(reader.file(path.join(selectedRoot, 'new.tmp')).bytes, 5) } finally { reader.close() }
  assert.notEqual(first.generation, second.generation)
  const old = indexReader(first.filename)
  try { assert.equal(old.file(path.join(selectedRoot, 'new.tmp')), null) } finally { old.close(); release() }
  await fs.unlink(path.join(selectedRoot, 'new.tmp'))
  f.service.scheduleMissing([path.join(selectedRoot, 'new.tmp')])
  next += 10n; rows = [{ id: '500', parent: rootId, reason: 0x80000200, directory: false }]
  await f.service.run({ ...base, label: '搜索', owner: 'three' }, async () => {
    assert.equal(await f.service.read(selectedRoot, index => index.file(path.join(selectedRoot, 'new.tmp'))), null)
  })
  assert.equal(f.trace.length, 1)
  await f.service.run({ label: '大文件', owner: 'two', root: selectedRoot, scopes: [f.selected] }, () => {})
  assert.equal(f.trace.length, 2); assert.deepEqual(f.trace.at(-1).scopes, [f.selected])
})

test('Multiple selected folders share incremental records without including an unselected sibling', { skip: process.platform !== 'win32' }, async t => {
  let next = 10n, rows = []; const locations = new Map()
  const journalFactory = () => ({ query: async () => ({ id: '1', first: '0', next: String(next) }),
    read: async (_volume, _point, start, end) => ({ next: end, rows: start === end ? [] : rows }),
    resolve: async (_volume, ids) => ids.map(id => locations.has(id) ? { id, path: locations.get(id), error: 0 } : { id, error: 2 }), dispose() {} })
  const progress = [], f = await fixture(t, { changeJournalFactory: journalFactory, onProgress: value => progress.push(value) })
  const second = path.join(f.data, 'second'), outside = path.join(f.data, 'outside')
  await fs.mkdir(second); await fs.mkdir(outside); await fs.writeFile(path.join(outside, 'private.tmp'), 'private')
  const identity = async target => String((await fs.lstat(target, { bigint: true })).ino)
  for (const target of [f.data, f.selected, second, outside, path.join(outside, 'private.tmp')]) locations.set(await identity(target), target)
  const options = { root: f.data, scopes: [f.selected, second] }
  await f.service.run({ ...options, label: 'first feature' }, () => {})
  assert.equal(f.trace.length, 1)
  const removed = path.join(f.selected, 'a.tmp'), removedId = await identity(removed)
  await fs.unlink(removed)
  const added = path.join(second, 'added.tmp'); await fs.writeFile(added, 'added')
  const addedId = await identity(added), outsideFile = path.join(outside, 'private.tmp'), outsideId = await identity(outsideFile)
  locations.set(addedId, added)
  next += 10n; rows = [
    { id: removedId, parent: await identity(f.selected), reason: 0x80000200, directory: false },
    { id: addedId, parent: await identity(second), reason: 0x80000100, directory: false },
    { id: outsideId, parent: await identity(outside), reason: 0x80000001, directory: false }
  ]
  const updated = await f.service.run({ ...options, scopes: [...options.scopes].reverse(), label: 'second feature' }, snapshot => snapshot)
  assert.equal(f.trace.length, 1); assert.equal(updated.state.syncMode, 'incremental')
  const reader = indexReader(updated.filename)
  try { assert.equal(reader.file(removed), null); assert.equal(reader.file(added).bytes, 5); assert.equal(reader.file(outsideFile), null) }
  finally { reader.close() }
  next += 10n; rows = [{ id: await identity(f.data), parent: await identity(f.data), reason: 0x80000800, directory: true }]
  await f.service.run({ ...options, label: 'third feature' }, () => {})
  assert.equal(f.trace.length, 2); assert.deepEqual(new Set(f.trace.at(-1).scopes), new Set(options.scopes))
  assert.ok(progress.some(value => /上级目录发生变化/.test(value.rebuildReason || '')))
})

test('A repeated request rechecks an uncertain scope once and cancellation preserves the retry', { skip: process.platform !== 'win32' }, async t => {
  let next = 10n, rows = []
  const journalFactory = () => ({ query: async () => ({ id: '1', first: '0', next: String(next) }),
    read: async (_volume, _point, start, end) => ({ next: end, rows: start === end ? [] : rows }),
    resolve: async (_volume, ids) => ids.map(id => ({ id, error: 5 })), dispose() {} })
  const f = await fixture(t, { changeJournalFactory: journalFactory })
  const options = { label: 'uncertain scope', root: f.data, scopes: [f.selected] }
  const first = await f.service.run(options, snapshot => snapshot)
  assert.equal(first.state.partial, false); assert.equal(f.trace.length, 1)
  next += 10n; rows = [{ id: '1234567', parent: '7654321', reason: 0x80000001, directory: false }]
  const uncertain = await f.service.run(options, snapshot => snapshot)
  assert.equal(uncertain.state.partial, true); assert.ok(uncertain.state.journalUnresolved > 0); assert.equal(f.trace.length, 1)
  await f.service.dispose()
  const resumed = createScopedRuntime({ directory: f.records, legacyDirectory: path.join(f.root, 'scan-records'),
    readerProfileDirectory: path.join(f.root, 'reader-profiles'), changeJournalFactory: journalFactory,
    scan: async (root, filename, config) => {
      f.trace.push({ root, scopes: [...config.scopes] })
      return buildScopedIndex(root, filename, { ...config, native: false, probe: async () => ({ allowed: true }),
        signal: { get aborted() { return Boolean(Atomics.load(new Int32Array(config.cancellation), 0)) } } })
    } })
  t.after(() => resumed.dispose())
  const restored = await resumed.run(options, snapshot => snapshot)
  assert.equal(restored.state.partial, true); assert.ok(restored.state.journalUnresolved > 0); assert.equal(f.trace.length, 1)
  const controller = new AbortController()
  await assert.rejects(resumed.run({ ...options, signal: controller.signal, onProgress: value => { if (/上次有文件变化无法确认/.test(value.message || '')) controller.abort() } }, () => assert.fail()), { code: 'ABORT_ERR' })
  assert.equal(f.trace.length, 1)
  let message = ''
  const recovered = await resumed.run({ ...options, onProgress: value => { if (value.message) message = value.message } }, snapshot => snapshot)
  assert.equal(recovered.state.partial, false); assert.equal(recovered.state.journalUnresolved || 0, 0); assert.equal(f.trace.length, 2)
  assert.match(message, /重新检查所选范围/)
  const reused = await resumed.run(options, snapshot => snapshot)
  assert.equal(reused.generation, recovered.generation); assert.equal(f.trace.length, 2)
})

test('Real journal updates multiple selected folders without importing an unselected sibling', { skip: process.platform !== 'win32' }, async t => {
  const probe = require('./windows-change-journal').createChangeJournal()
  try { await probe.query(path.parse(os.tmpdir()).root) }
  catch { t.skip('Windows change journal unavailable'); return }
  finally { probe.dispose() }
  const progress = [], f = await fixture(t, { onProgress: value => progress.push(value) })
  const second = path.join(f.data, 'second'), outside = path.join(f.data, 'outside')
  await fs.mkdir(second); await fs.mkdir(outside)
  const options = { root: f.data, scopes: [f.selected, second] }
  await f.service.run({ ...options, label: 'first real multi-scope' }, () => {})
  const removed = path.join(f.selected, 'a.tmp'), added = path.join(second, 'added.tmp'), privateFile = path.join(outside, 'private.tmp')
  await fs.unlink(removed); await fs.writeFile(added, 'new'); await fs.writeFile(privateFile, 'outside')
  const result = await f.service.run({ ...options, label: 'second real multi-scope' }, snapshot => snapshot)
  const reader = indexReader(result.filename)
  try { assert.equal(reader.file(removed), null); assert.equal(reader.file(added).bytes, 3); assert.equal(reader.file(privateFile), null) }
  finally { reader.close() }
  if (f.trace.length !== 1) {
    assert.equal(f.trace.length, 2)
    assert.ok(progress.some(value => /文件链接发生变化|变化记录已失效|上级目录发生变化/.test(value.rebuildReason || '')))
  } else assert.equal(result.state.syncMode, 'incremental')
})

test('Startup and unscoped calls cannot create records or start enumeration', async t => {
  const f = await fixture(t)
  assert.equal(f.service.busy(), false); assert.deepEqual(f.service.roots(), [])
  await assert.rejects(f.service.ensure(f.data), /明确范围/)
  await assert.rejects(f.service.ready(path.parse(f.data).root), /明确范围/)
  await assert.rejects(f.service.filesystem(f.data), /明确范围/)
  assert.deepEqual(f.trace, [])
  await assert.rejects(fs.stat(f.records), { code: 'ENOENT' })
})

test('Scoped runtime batches successful cleanup updates in its real index', async t => {
  const f = await fixture(t), target = path.join(f.selected, 'a.tmp')
  await f.service.run({ label: 'cleanup test', root: f.data, scopes: [f.selected] }, async () => {
    assert.ok(await f.service.read(f.selected, reader => reader.file(target)))
    await fs.unlink(target)
    await require('./cleanup-orchestrator').deferCleanupIndexUpdate(f.service, async moved => moved([target]))
    assert.equal(await f.service.read(f.selected, reader => reader.file(target)), null)
  })
})

test('Background cleanup updates block unsafe record clearing and new related scans see no deleted file', async t => {
  const f = await fixture(t), target = path.join(f.selected, 'a.tmp')
  await f.service.run({ label: 'background cleanup', root: f.data, scopes: [f.selected] }, async () => {})
  await fs.unlink(target)
  f.service.scheduleMissing([target])
  assert.equal(f.service.busy(), true)
  await assert.rejects(f.service.clear(), /等待记录更新/)
  await f.service.run({ label: 'background cleanup', root: f.data, scopes: [f.selected] }, async () => {
    assert.equal(await f.service.read(f.selected, reader => reader.file(target)), null)
  })
})

test('Shutdown waits for a scheduled cleanup record update to finish', async t => {
  const f = await fixture(t), target = path.join(f.selected, 'a.tmp')
  const snapshot = await f.service.run({ label: 'shutdown update', root: f.data, scopes: [f.selected] }, async value => value)
  await fs.unlink(target)
  f.service.scheduleMissing([target])
  await f.service.dispose()
  const reader = indexReader(snapshot.filename)
  try { assert.equal(reader.file(target), null) } finally { reader.close() }
})

test('A failed background update reports the failure and never serves the old file', async t => {
  const reported = Promise.withResolvers()
  const f = await fixture(t, { onBackgroundError: error => reported.resolve(error) }), target = path.join(f.selected, 'a.tmp')
  const snapshot = await f.service.run({ label: 'locked update', root: f.data, scopes: [f.selected] }, async value => value)
  const db = require('./unified-index-store').openIndex(snapshot.filename, { readOnly: false })
  try {
    db.exec('BEGIN IMMEDIATE')
    await fs.unlink(target)
    f.service.scheduleMissing([target])
    const error = await reported.promise
    assert.match(error.message, /locked|busy/i)
  } finally { db.exec('ROLLBACK'); db.close() }
  await f.service.run({ label: 'locked update', root: f.data, scopes: [f.selected] }, async () => {
    assert.equal(await f.service.read(f.selected, reader => reader.file(target)), null)
  })
})

test('Duplicate analysis cannot erase the partial status of a scope with internal exclusions', async t => {
  const f = await fixture(t)
  await fs.writeFile(path.join(f.selected, 'b.tmp'), 'sample')
  const { configureUnifiedRuntime } = require('./unified-runtime')
  configureUnifiedRuntime(f.service); t.after(() => configureUnifiedRuntime(null))
  await f.service.run({ label: 'duplicates with exclusions', root: f.root, scopes: [f.root] }, async () => {
    const result = await require('./indexed-duplicates').findIndexedDuplicates([f.root])
    try {
      assert.equal(result.groups.length, 1); assert.equal(result.groups[0].count, 2)
      assert.equal(result.unreadable, 0); assert.equal(result.partial, true)
      assert.ok(result.excludedRoots.includes(f.records)); assert.equal(result.scopeLabel, f.root)
    } finally { await result.dispose() }
  })
})

test('Search keeps the partial status when the selected scope excludes internal records', async t => {
  const f = await fixture(t)
  const { configureUnifiedRuntime } = require('./unified-runtime')
  configureUnifiedRuntime(f.service); t.after(() => configureUnifiedRuntime(null))
  await f.service.run({ label: 'search with exclusions', root: f.root, scopes: [f.root] }, async () => {
    const result = await require('./indexed-search').searchIndexed([f.root], 'a.tmp', { minFileMB: 0, kind: 'file' },
      { progress: () => {}, fileContext: async () => ({}) })
    try { assert.equal(result.total, 1); assert.equal(result.unreadable, 0); assert.equal(result.partial, true) }
    finally { await result.dispose() }
  })
})

test('Runtime shutdown waits for analysis cleanup and cancels queued tasks without starting them', async t => {
  const f = await fixture(t), entered = Promise.withResolvers(), released = Promise.withResolvers()
  const active = f.service.run({ label: 'active shutdown', root: f.data, scopes: [f.selected] }, async (_snapshot, signal) => {
    entered.resolve(); await released.promise; assert.equal(signal.aborted, true)
  })
  const activeRejected = assert.rejects(active, /停止/)
  await entered.promise
  const queued = f.service.run({ label: 'queued shutdown', root: f.data, scopes: [f.selected] }, () => assert.fail('queued scan started during shutdown'))
  const queuedRejected = assert.rejects(queued, /停止/)
  let stopped = false
  const done = f.service.dispose().then(() => { stopped = true })
  await new Promise(resolve => setImmediate(resolve)); assert.equal(stopped, false)
  released.resolve(); await Promise.all([activeRejected, queuedRejected, done])
  assert.equal(f.trace.length, 1); assert.equal(f.service.busy(), false)
  await assert.rejects(f.service.run({ label: 'after shutdown', root: f.data, scopes: [f.selected] }, () => assert.fail()), /停止/)
})

for (const native of [false, true]) test(`Parent scope excludes its own growing records and reader profiles (${native ? 'production worker' : 'Node reader'})`, async t => {
  const f = await fixture(t, native ? { scan: require('./unified-index').workerScan } : {})
  const legacy = path.join(f.root, 'scan-records'), profiles = path.join(f.root, 'reader-profiles')
  for (const target of [legacy, profiles]) { await fs.mkdir(target); await fs.writeFile(path.join(target, 'keep.tmp'), 'preserve fixture') }
  for (let attempt = 0; attempt < 2; attempt++) await f.service.run({ label: 'parent scope', root: f.root, scopes: [f.root] }, async snapshot => {
    assert.equal(snapshot.state.files, 1)
    assert.equal(snapshot.state.partial, true); assert.equal(snapshot.state.scopeComplete, false)
    assert.equal(snapshot.state.permissions, 0)
    assert.deepEqual(new Set(snapshot.state.excludedRoots), new Set([f.records, legacy, profiles]))
    const reader = indexReader(snapshot.filename)
    try { assert.deepEqual(reader.page(f.root).items.map(row => row.path), [path.join(f.selected, 'a.tmp')]) } finally { reader.close() }
  })
  for (const target of [f.records, path.join(f.records, 'task-uncreated'), legacy, profiles]) {
    await assert.rejects(f.service.run({ label: 'internal selection', root: f.root, scopes: [target] }, () => assert.fail('internal scope reached analysis')), /内部|自己/)
  }
  for (const target of [legacy, profiles]) assert.equal(await fs.readFile(path.join(target, 'keep.tmp'), 'utf8'), 'preserve fixture')
  assert.equal(f.service.busy(), false)
})

test('Scope consumers reuse one task snapshot without expanding to a disk root', async t => {
  const f = await fixture(t)
  const oldRecords = path.join(f.root, 'scan-records'); await fs.mkdir(oldRecords)
  await fs.writeFile(path.join(oldRecords, 'legacy.sqlite'), 'preserve old full index')
  await f.service.run({ label: 'test cleanup', root: f.data, scopes: [f.selected] }, async snapshot => {
    assert.equal(f.service.rootFor(path.join(f.selected, 'a.tmp')), f.data)
    assert.throws(() => f.service.rootFor(path.parse(f.data).root), /明确范围/)
    const same = await f.service.ready(f.data)
    assert.equal(snapshot.generation, same.generation)
    const indexed = await f.service.filesystem(f.data)
    try { assert.equal((await indexed.measure(f.selected)).fileCount, 1) } finally { indexed.close() }
    const files = []
    for await (const row of f.service.files(f.data, f.selected)) files.push(row.path)
    assert.deepEqual(files, [path.join(f.selected, 'a.tmp')])
    assert.equal(f.trace.length, 1)
  })
  assert.deepEqual(f.service.roots(), [])
  assert.equal(await fs.readFile(path.join(oldRecords, 'legacy.sqlite'), 'utf8'), 'preserve old full index')
  await f.service.clear()
  await f.service.run({ label: 'test cleanup', root: f.data, scopes: [f.selected] }, async snapshot => { assert.equal(snapshot.state.files, 1) })
  assert.equal(f.trace.length, 2)
})

test('Production worker uses explicit scopes instead of enumerating the container', async t => {
  const f = await fixture(t, { scan: require('./unified-index').workerScan })
  const outside = path.join(f.data, 'outside'); await fs.mkdir(outside); await fs.writeFile(path.join(outside, 'do-not-include.tmp'), 'private fixture')
  await f.service.run({ label: 'native worker', root: f.data, scopes: [f.selected] }, async snapshot => {
    assert.equal(snapshot.state.files, 1); assert.deepEqual(snapshot.state.scopes, [f.selected])
    const reader = indexReader(snapshot.filename)
    try { assert.equal(reader.page(f.data).total, 1) } finally { reader.close() }
  })
  assert.equal(f.service.busy(), false)
})

test('Cancelling a scoped worker ends the job before reporting idle, leaving old legacy files untouched', async t => {
  const progress = Promise.withResolvers(), controller = new AbortController()
  const f = await fixture(t, { scan: require('./unified-index').workerScan, onProgress: state => { if (state.state === 'scanning') progress.resolve() } })
  for (let i = 0; i < 200; i++) await fs.writeFile(path.join(f.selected, `${i}.tmp`), 'own sample')
  const run = f.service.run({ label: 'cancel worker', root: f.data, scopes: [f.selected], signal: controller.signal }, () => assert.fail('cancelled scan became usable'))
  const rejected = assert.rejects(run, /停止/)
  await progress.promise; controller.abort(); await rejected
  assert.equal(f.service.busy(), false)
  assert.equal((await fs.readdir(f.selected)).length, 201)
})

test('Existing paged consumers operate on an explicit task, never its unselected sibling', async t => {
  const f = await fixture(t)
  const { configureUnifiedRuntime } = require('./unified-runtime')
  const { findLargeFiles, findDuplicates } = require('./advanced-tools')
  const { searchLocal } = require('./local-search')
  const { buildIndexedCleanup, cleanupPage } = require('./indexed-cleanup')
  configureUnifiedRuntime(f.service); t.after(() => configureUnifiedRuntime(null))
  for (let i = 0; i < 121; i++) await fs.writeFile(path.join(f.selected, `marker-${i}.tmp`), 'duplicate own fixture')
  const outside = path.join(f.data, 'private'); await fs.mkdir(outside)
  await fs.writeFile(path.join(outside, 'marker-outside.tmp'), 'duplicate own fixture')
  await f.service.run({ label: 'consumer fixture', root: f.data, scopes: [f.selected] }, async () => {
    const large = await findLargeFiles('', { roots: [f.selected], lazyRecognition: true })
    assert.equal(large.total, 122); assert.equal((await large.loadPage(100)).items.length, 22)
    const search = await searchLocal([f.selected], 'marker-', null, () => {}, { kind: 'file', minFileMB: 0 })
    assert.equal(search.total, 121); assert.equal((await search.loadPage(100)).items.length, 21)
    const duplicates = await findDuplicates('', { roots: [f.selected], context: { apps: [], exclusions: [] } })
    assert.equal(duplicates.total, 1); assert.equal(duplicates.groups[0].count, 121)
    const indexed = await f.service.filesystem(f.data)
    let plan
    try {
      const rules = [{ id: 'own-rule', ruleId: 'fixture', root: f.selected, name: 'own cache', type: 'cache', risk: 'safe', ruleRisk: 'safe', cleanupCandidate: true }]
      plan = await buildIndexedCleanup(rules, indexed)
    } finally { indexed.close() }
    const page = cleanupPage(plan.filename, plan.rules, plan.summary.groups[0].key, 80, null, false)
    assert.equal(page.items.length, 40)
    for (const item of page.items) assert.ok(item.path.startsWith(f.selected + path.sep))
    assert.equal(f.trace.length, 1)
    await search.dispose(); await duplicates.dispose(); await large.dispose(); await f.service.removeAnalysis(plan.filename)
  })
  assert.equal(await fs.readFile(path.join(outside, 'marker-outside.tmp'), 'utf8'), 'duplicate own fixture')
})

test('Cancelling after search results are ready closes the page reader and removes its analysis', async t => {
  const f = await fixture(t), { configureUnifiedRuntime } = require('./unified-runtime'), { searchLocal } = require('./local-search')
  configureUnifiedRuntime(f.service); t.after(() => configureUnifiedRuntime(null))
  const controller = new AbortController(), ready = Promise.withResolvers(), release = Promise.withResolvers()
  const pending = f.service.run({ label: 'search cancellation fixture', root: f.data, scopes: [f.selected], signal: controller.signal }, async (_snapshot, signal) => {
    const result = await searchLocal([f.selected], 'a.tmp', signal, () => {}, { kind: 'file', minFileMB: 0 })
    ready.resolve(); await release.promise; return result
  })
  const cancelled = assert.rejects(pending, /停止/)
  await ready.promise; controller.abort(); release.resolve(); await cancelled
  const tasks = (await fs.readdir(f.records)).filter(name => name.startsWith('task-'))
  assert.equal(tasks.length, 1)
  assert.ok(!(await fs.readdir(path.join(f.records, tasks[0]))).some(name => name.startsWith('analysis-')))
  assert.equal(f.service.busy(), false)
  assert.equal(await fs.readFile(path.join(f.selected, 'a.tmp'), 'utf8'), 'sample')
})

test('Scoped old-directory analysis has no old 100-result or 1500-file truncation and can stop during analysis', async t => {
  const f = await fixture(t), { configureUnifiedRuntime } = require('./unified-runtime')
  const { findHistoricalLeftovers } = require('./historical-leftovers')
  configureUnifiedRuntime(f.service); t.after(() => configureUnifiedRuntime(null))
  const vendor = path.join(f.selected, 'SyntheticVendor'), catalogue = [['SyntheticVendor', 'Synthetic App']]
  await fs.mkdir(vendor)
  for (let i = 0; i < 1505; i++) await fs.writeFile(path.join(vendor, `${i}.tmp`), 'x')
  for (let i = 0; i < 105; i++) {
    const name = 'ExtraVendor' + i, folder = path.join(f.selected, name)
    catalogue.push([name, 'Extra App ' + i]); await fs.mkdir(folder); await fs.writeFile(path.join(folder, 'sample.tmp'), 'x')
  }
  // Leftovers under AppData are only reported when nothing wrote to them recently,
  // so the fixture has to look like yesterday's data rather than this second's.
  const past = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000)
  await fs.utimes(vendor, past, past)
  for (const entry of await fs.readdir(f.selected, { withFileTypes: true })) {
    if (entry.isDirectory()) await fs.utimes(path.join(f.selected, entry.name), past, past)
  }
  const controller = new AbortController()
  await f.service.run({ label: 'old folders', root: f.selected, scopes: [f.selected] }, async () => {
    const result = await findHistoricalLeftovers({ registered: [], catalogue, roots: [f.selected], storageProbe: async () => ({ allowed: true }) })
    assert.equal(result.items.length, 106); assert.equal(result.partial, false)
    assert.equal(result.items.find(row => row.name === 'SyntheticVendor').bytes, 1505)
  })
  await assert.rejects(f.service.run({ label: 'cancel old folders', root: f.selected, scopes: [f.selected], signal: controller.signal }, async (_snapshot, signal) => {
    const indexed = await f.service.filesystem(f.selected)
    setImmediate(() => controller.abort())
    try {
      return await findHistoricalLeftovers({ registered: [], catalogue, roots: [f.selected], signal, filesystem: indexed,
        maxMs: Infinity, maxDirectories: Infinity, maxCandidates: Infinity, storageProbe: async () => ({ allowed: true }) })
    } finally { indexed.close() }
  }), { code: 'ABORT_ERR' })
  assert.equal(f.service.busy(), false)
  assert.equal((await fs.readdir(vendor)).length, 1505)
})

test('Manual folder-size analysis uses the same scoped queue and does not walk an unselected sibling', async t => {
  const f = await fixture(t), { configureUnifiedRuntime } = require('./unified-runtime')
  const { measureFolderSize } = require('./folder-size')
  configureUnifiedRuntime(f.service); t.after(() => configureUnifiedRuntime(null))
  await fs.mkdir(path.join(f.selected, 'nested'))
  await fs.writeFile(path.join(f.selected, 'nested', 'b.tmp'), 'more')
  const other = path.join(f.data, 'unselected'); await fs.mkdir(other); await fs.writeFile(path.join(other, 'large.tmp'), 'x'.repeat(4000))
  const events = [], result = await measureFolderSize(f.selected, { onProgress: value => events.push(value) })
  assert.equal(result.bytes, 10); assert.equal(result.files, 2); assert.equal(result.folders, 1)
  assert.equal(result.source, 'explicit-scopes'); assert.equal(result.partial, false)
  assert.equal(f.trace.length, 1); assert.deepEqual(f.trace[0].scopes, [f.selected])
  assert.equal(events.at(-1).bytes, result.bytes)
  const controller = new AbortController(); controller.abort()
  await assert.rejects(measureFolderSize(f.selected, { signal: controller.signal }), { code: 'ABORT_ERR' })
  assert.equal(f.trace.length, 1)
})

test('Record usage and clearing work after restart without adopting or deleting legacy records', async t => {
  const f = await fixture(t)
  await f.service.run({ label: 'persisted fixture', root: f.selected, scopes: [f.selected] }, async () => {})
  const bytes = (await f.service.info()).bytes
  assert.ok(bytes > 0)
  const legacy = path.join(f.root, 'scan-records'); await fs.mkdir(legacy)
  await fs.writeFile(path.join(legacy, 'owner.json'), JSON.stringify({ kind: 'TV-unified-index-directory-v1' }))
  const oldFile = path.join(legacy, 'snapshot-11111111-1111-1111-1111-111111111111.sqlite')
  await fs.writeFile(oldFile, 'legacy bytes must stay unchanged')
  const unrelated = path.join(f.records, 'keep-user-note.txt'); await fs.writeFile(unrelated, 'unknown content')
  await f.service.dispose()
  const restarted = createScopedRuntime({ directory: f.records, legacyDirectory: legacy, scan: async () => assert.fail('reading or clearing usage started a scan') })
  try {
    const info = await restarted.info()
    assert.equal(info.bytes, bytes); assert.equal(info.legacyBytes, 32)
    await restarted.clear()
    assert.equal((await restarted.info()).bytes, 0)
    assert.equal(await fs.readFile(oldFile, 'utf8'), 'legacy bytes must stay unchanged')
    assert.equal(await fs.readFile(unrelated, 'utf8'), 'unknown content')
  } finally { await restarted.dispose() }
})

test('An unknown task owner blocks clearing before any managed record is removed', async t => {
  const f = await fixture(t)
  await f.service.run({ label: 'known owner', root: f.selected, scopes: [f.selected] }, async () => {})
  const before = (await f.service.info()).bytes
  const unknown = path.join(f.records, 'task-' + 'f'.repeat(24)); await fs.mkdir(unknown)
  await fs.writeFile(path.join(unknown, 'owner.json'), JSON.stringify({ kind: 'not-trashvoid' }))
  await assert.rejects(f.service.info(), /归属无法确认/)
  await assert.rejects(f.service.clear(), /归属无法确认/)
  await fs.unlink(path.join(unknown, 'owner.json')); await fs.rmdir(unknown)
  assert.equal((await f.service.info()).bytes, before)
})

test('Sidebar task IDs identify queued and active jobs, and stopping waits for actual analysis exit', async t => {
  const events = [], entered = Promise.withResolvers(), finish = Promise.withResolvers()
  const f = await fixture(t, { onProgress: value => events.push(value) })
  const first = f.service.run({ label: 'active fixture', root: f.selected, scopes: [f.selected] }, async () => { entered.resolve(); await finish.promise })
  const firstRejected = assert.rejects(first, { code: 'ABORT_ERR' })
  await entered.promise
  const firstIds = [...new Set(events.filter(value => value.label === 'active fixture').map(value => value.taskId))]
  assert.equal(firstIds.length, 1); assert.match(firstIds[0], /^[a-f0-9-]{36}$/)
  assert.ok(events.every(value => value.scopeManaged && value.root === f.selected))
  assert.ok(!events.some(value => value.state === 'finished'), 'reader completion alone cannot finish the analysis')
  const second = f.service.run({ label: 'queued fixture', root: f.selected, scopes: [f.selected] }, () => assert.fail('cancelled queued task started'))
  const secondRejected = assert.rejects(second, { code: 'ABORT_ERR' })
  const queued = events.find(value => value.label === 'queued fixture' && value.state === 'waiting')
  assert.ok(queued)
  assert.deepEqual(await f.service.cancelTask(queued.taskId), { stopped: true }); await secondRejected
  assert.equal(f.trace.length, 1)
  let acknowledged = false
  const stop = f.service.cancelTask(firstIds[0]).then(value => { acknowledged = true; return value })
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(acknowledged, false); assert.equal(f.service.busy(), true)
  finish.resolve(); assert.deepEqual(await stop, { stopped: true }); await firstRejected
  assert.equal(f.service.busy(), false)
  assert.deepEqual(await f.service.cancelTask(firstIds[0]), { stopped: false })
})
