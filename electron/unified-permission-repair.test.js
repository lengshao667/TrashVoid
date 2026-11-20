const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { buildIndex } = require('./unified-index-scan')
const { indexReader, indexWriter } = require('./unified-index-store')
const { createUnifiedIndex } = require('./unified-index')

async function fixture(t, { nestedIssue = false, ancestorIssue = false, unresolved = 0 } = {}) {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'qa-permission-repair-'))
  const root = path.join(base, 'data'), denied = path.join(root, 'denied')
  await fs.mkdir(denied, { recursive: true })
  for (const name of ['gone.tmp', 'keep.tmp']) await fs.writeFile(path.join(denied, name), name)
  await fs.writeFile(path.join(root, 'outside.tmp'), 'outside must remain')
  if (nestedIssue) { await fs.mkdir(path.join(denied, 'private')); await fs.writeFile(path.join(denied, 'private', 'unseen.tmp'), 'preserve while unreadable') }
  const progress = []
  const index = createUnifiedIndex({ directory: path.join(base, 'records'), onProgress: row => progress.push(row),
    scan: async (target, filename) => {
      const state = await buildIndex(target, filename, { probe: async () => ({ allowed: true }) })
      const writer = indexWriter(filename, { append: true })
      writer.issue(denied, 'EACCES')
      if (ancestorIssue) writer.issue(root, 'EIO')
      if (nestedIssue) writer.issue(path.join(denied, 'private'), 'EACCES')
      const next = { ...state, ...writer.counts(), partial: true, journalUnresolved: unresolved }
      writer.finish(next); return next
    } })
  t.after(async () => { await index.dispose(); assert.equal(path.dirname(base), os.tmpdir()); assert.ok(path.basename(base).startsWith('qa-permission-repair-')); await fs.rm(base, { recursive: true, force: true }) })
  const before = await index.ensure(root)
  return { base, root, denied, before, index, progress }
}
test('Permission repair does not hide unrelated unresolved journal changes', async t => {
  const f = await fixture(t, { unresolved: 1 })
  const after = await f.index.retryPermissions(f.root, async (request, { onRecord }) => {
    await entry(onRecord, f.denied, 'directory')
    for (const name of ['gone.tmp', 'keep.tmp']) await entry(onRecord, path.join(f.denied, name), 'file')
    if (request.coverageProtocol === 1) onRecord({ type: 'target-done', path: f.denied })
  }, f.before.generation)
  assert.equal(after.state.permissions, 0)
  assert.equal(after.state.journalUnresolved, 1)
  assert.equal(after.state.partial, true)
  assert.equal(after.state.scopeComplete, false)
})
async function entry(onRecord, target, kind) {
  onRecord({ type: 'entry', path: target, kind, stat: await fs.lstat(target, { bigint: true }) })
}
test('Permission repair removes confirmed vanished files without touching other scopes or source files', async t => {
  const f = await fixture(t)
  await fs.unlink(path.join(f.denied, 'gone.tmp')); await fs.writeFile(path.join(f.denied, 'new.tmp'), 'new')
  const after = await f.index.retryPermissions(f.root, async (request, { onRecord }) => {
    assert.deepEqual(request.targets, [f.denied])
    await entry(onRecord, f.denied, 'directory')
    for (const name of ['keep.tmp', 'new.tmp']) await entry(onRecord, path.join(f.denied, name), 'file')
    if (request.coverageProtocol === 1) onRecord({ type: 'target-done', path: f.denied })
  }, f.before.generation)
  const reader = indexReader(after.filename)
  try {
    assert.equal(reader.file(path.join(f.denied, 'gone.tmp')), null)
    assert.ok(reader.file(path.join(f.denied, 'new.tmp')))
    assert.ok(reader.file(path.join(f.root, 'outside.tmp')))
    assert.equal(reader.state.files, 3); assert.equal(reader.state.permissions, 0)
  } finally { reader.close() }
  assert.equal(await fs.readFile(path.join(f.root, 'outside.tmp'), 'utf8'), 'outside must remain')
})
test('Successful repair preserves unseen old entries only under a freshly reported unreadable subtree', async t => {
  const f = await fixture(t, { nestedIssue: true })
  await fs.unlink(path.join(f.denied, 'gone.tmp'))
  const after = await f.index.retryPermissions(f.root, async (request, { onRecord }) => {
    assert.deepEqual(request.targets, [f.denied], 'nested permission scopes are coalesced, not scanned twice')
    await entry(onRecord, f.denied, 'directory'); await entry(onRecord, path.join(f.denied, 'keep.tmp'), 'file')
    onRecord({ type: 'issue', path: path.join(f.denied, 'private'), code: 'EACCES' })
    if (request.coverageProtocol === 1) onRecord({ type: 'target-done', path: f.denied })
  }, f.before.generation)
  const reader = indexReader(after.filename)
  try {
    assert.equal(reader.file(path.join(f.denied, 'gone.tmp')), null)
    assert.ok(reader.file(path.join(f.denied, 'private', 'unseen.tmp')))
    assert.equal(reader.state.partial, true); assert.equal(reader.state.permissions, 1)
  } finally { reader.close() }
})
test('A reader that omits coverage acknowledgement cannot falsely clear permission failures', async t => {
  const f = await fixture(t)
  await assert.rejects(f.index.retryPermissions(f.root, async () => {}, f.before.generation), /完成|范围/)
  const after = await f.index.ensure(f.root)
  assert.equal(after.generation, f.before.generation); assert.equal(after.state.permissions, 1)
  const reader = indexReader(after.filename)
  try { assert.ok(reader.file(path.join(f.denied, 'gone.tmp'))) } finally { reader.close() }
})
test('Permission preview binds the exact generation and scope; stale scope tokens never launch a reader', async t => {
  const f = await fixture(t, { nestedIssue: true })
  const plan = f.index.permissionPlan(f.root, f.before.generation)
  assert.deepEqual(plan.targets, [f.denied]); assert.equal(plan.issueCount, 2); assert.equal(plan.targetCount, 1)
  assert.match(plan.scopeToken, /^[a-f0-9]{64}$/)
  let launches = 0
  await assert.rejects(f.index.retryPermissions(f.root, async () => launches++, f.before.generation, 'wrong-token'), /范围|变化/)
  assert.equal(launches, 0)
  assert.throws(() => f.index.permissionPlan(f.root, 'old-generation'), /变化/)
})

test('Cancellation immediately after records arrive never promotes the staged permission result', async t => {
  const f = await fixture(t)
  await assert.rejects(f.index.retryPermissions(f.root, async (request, { onRecord }) => {
    await entry(onRecord, f.denied, 'directory')
    f.index.cancel(f.root)
    onRecord({ type: 'target-done', path: f.denied })
  }, f.before.generation), /停止/)
  const after = await f.index.ensure(f.root)
  assert.equal(after.generation, f.before.generation); assert.equal(after.state.permissions, 1)
  const reader = indexReader(after.filename)
  try { assert.ok(reader.file(path.join(f.denied, 'gone.tmp'))) } finally { reader.close() }
})

test('A missing authorized target is removed from records, not mislabeled as unreadable or retained forever', async t => {
  const f = await fixture(t)
  assert.equal(path.dirname(f.denied), f.root); assert.equal(path.basename(f.denied), 'denied')
  await fs.rm(f.denied, { recursive: true })
  const after = await f.index.retryPermissions(f.root, async (request, { onRecord }) => {
    onRecord({ type: 'issue', path: f.denied, code: 'ENOENT' })
    onRecord({ type: 'target-done', path: f.denied })
  }, f.before.generation)
  const reader = indexReader(after.filename)
  try {
    assert.equal(reader.file(path.join(f.denied, 'gone.tmp')), null)
    assert.equal(reader.state.files, 1); assert.equal(reader.state.partial, false)
    assert.equal(reader.state.permissions, 0); assert.ok(reader.file(path.join(f.root, 'outside.tmp')))
  } finally { reader.close() }
})

test('An older ancestor error cannot retain vanished files inside a newly completed authorized scope', async t => {
  const f = await fixture(t, { ancestorIssue: true })
  await fs.unlink(path.join(f.denied, 'gone.tmp'))
  const after = await f.index.retryPermissions(f.root, async (request, { onRecord }) => {
    await entry(onRecord, f.denied, 'directory'); await entry(onRecord, path.join(f.denied, 'keep.tmp'), 'file')
    onRecord({ type: 'target-done', path: f.denied })
  }, f.before.generation)
  const reader = indexReader(after.filename)
  try {
    assert.equal(reader.file(path.join(f.denied, 'gone.tmp')), null)
    assert.equal(reader.state.permissions, 0); assert.equal(reader.state.unreadable, 1)
    assert.equal(reader.state.partial, true, 'unrelated ancestor error is still disclosed')
  } finally { reader.close() }
})
