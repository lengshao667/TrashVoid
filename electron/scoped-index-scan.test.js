const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { buildScopedIndex, scanScopes } = require('./scoped-index-scan')
const { indexReader, indexWriter, inside } = require('./unified-index-store')

async function fixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'tv-scoped-index-'))
  t.after(async () => {
    assert.equal(path.dirname(root), os.tmpdir()); assert.ok(path.basename(root).startsWith('tv-scoped-index-'))
    await fs.rm(root, { recursive: true, force: true })
  })
  const data = path.join(root, 'data'), selected = path.join(data, 'selected'), sub = path.join(selected, 'sub'), privateDir = path.join(data, 'private')
  await fs.mkdir(sub, { recursive: true }); await fs.mkdir(privateDir)
  await fs.writeFile(path.join(privateDir, 'never-read.tmp'), 'not selected')
  return { root, data, selected, sub, privateDir, output: path.join(root, 'snapshot.sqlite') }
}
const probe = async () => ({ allowed: true })

test('Scope normalization never invents a volume root and coalesces only nested explicit scopes', () => {
  const root = path.resolve('fixture'), a = path.join(root, 'a'), b = path.join(root, 'b')
  assert.deepEqual(scanScopes(root, [path.join(a, 'nested'), a, b, a]), [a, b])
  assert.deepEqual(scanScopes(root, []), [])
  assert.throws(() => scanScopes(root), /选择/)
  assert.throws(() => scanScopes(root, [path.dirname(root)]), /超出/)
  assert.throws(() => scanScopes(root, ['relative']), /超出/)
})

test('Scoped scan enumerates only selected directories, with complete paged metadata beyond old limits', async t => {
  const f = await fixture(t), enumerated = []
  for (let i = 0; i < 1605; i++) await fs.writeFile(path.join(i % 2 ? f.selected : f.sub, `item-${i}.tmp`), String(i))
  const single = path.join(f.data, 'single.tmp'); await fs.writeFile(single, 'selected single')
  const io = { ...fs, async opendir(target, options) {
    assert.ok(inside(target, f.selected), `unexpected enumeration: ${target}`)
    enumerated.push(target); return fs.opendir(target, options)
  } }
  const state = await buildScopedIndex(f.data, f.output, { scopes: [f.sub, f.selected, single, f.selected], io, probe })
  assert.equal(state.files, 1606); assert.equal(state.partial, false); assert.equal(state.enumerationComplete, true)
  assert.equal(state.completedScopes, 2); assert.equal(enumerated.length, 2)
  const reader = indexReader(f.output)
  try {
    const seen = new Set()
    for (let offset = 0; offset < state.files; offset += 50) {
      const page = reader.page(f.data, { offset, limit: 50 })
      assert.equal(page.total, 1606)
      for (const file of page.items) {
        assert.ok(inside(file.path, f.selected) || file.path === single)
        assert.ok(!seen.has(file.path)); seen.add(file.path)
        const stat = await fs.lstat(file.path, { bigint: true })
        assert.equal(file.bytes, Number(stat.size)); assert.equal(file.fileIdentity.ino, String(stat.ino))
        assert.equal(file.mtimeNs, String(stat.mtimeNs))
      }
    }
    assert.equal(seen.size, 1606)
    assert.equal(reader.measure(f.selected).fileCount, 1605)
  } finally { reader.close() }
  assert.equal(await fs.readFile(path.join(f.privateDir, 'never-read.tmp'), 'utf8'), 'not selected')
})

test('Empty and missing scopes never fall back to enumerating the container', async t => {
  const f = await fixture(t)
  const io = { ...fs, opendir: () => assert.fail('no directories were authorized') }
  let state = await buildScopedIndex(f.data, f.output, { scopes: [], io, probe })
  assert.equal(state.files, 0); assert.equal(state.completedScopes, 0)
  state = await buildScopedIndex(f.data, path.join(f.root, 'missing.sqlite'), { scopes: [path.join(f.data, 'missing')], io, probe })
  assert.equal(state.files, 0); assert.equal(state.partial, true); assert.equal(state.scopeComplete, false)
  const reader = indexReader(path.join(f.root, 'missing.sqlite'))
  try { assert.deepEqual(reader.issues().map(row => row.code), ['ENOENT']) } finally { reader.close() }
})

test('Read denial stays explicit and does not authorize siblings or produce a full-scope claim', async t => {
  const f = await fixture(t)
  await fs.writeFile(path.join(f.sub, 'readable.tmp'), 'yes')
  const io = { ...fs, async opendir(target, options) {
    if (target === f.privateDir) throw Object.assign(Error('denied fixture'), { code: 'EACCES' })
    assert.ok(inside(target, f.sub)); return fs.opendir(target, options)
  } }
  const state = await buildScopedIndex(f.data, f.output, { scopes: [f.sub, f.privateDir], io, probe })
  assert.equal(state.files, 1); assert.equal(state.permissions, 1); assert.equal(state.partial, true)
  assert.equal(state.permissionDecision, 'deferred'); assert.equal(state.scopeComplete, false)
})

test('Cancellation waits for active metadata and never finalizes the candidate', async t => {
  const f = await fixture(t), controller = new AbortController()
  await fs.writeFile(path.join(f.selected, 'cancel.tmp'), 'unchanged')
  let finalized = false, closed = false
  const pending = buildScopedIndex(f.data, f.output, { scopes: [f.selected], probe,
    io: { ...fs, async opendir(target, options) { controller.abort(); return fs.opendir(target, options) } }, signal: controller.signal,
    writerFactory: filename => {
      const writer = indexWriter(filename)
      return { ...writer, finish: state => { finalized = true; writer.finish(state) }, close: () => { closed = true; writer.close() } }
    } })
  await assert.rejects(pending, { code: 'ABORT_ERR' })
  assert.equal(finalized, false); assert.equal(closed, true)
  assert.equal(await fs.readFile(path.join(f.selected, 'cancel.tmp'), 'utf8'), 'unchanged')
})

test('Record-storage errors cannot be swallowed as a readable partial result', async t => {
  const f = await fixture(t)
  await fs.writeFile(path.join(f.selected, 'item.tmp'), 'unchanged')
  let finalized = false, closed = false
  await assert.rejects(buildScopedIndex(f.data, f.output, { scopes: [f.selected], io: fs, probe,
    writerFactory: filename => {
      const writer = indexWriter(filename)
      return { ...writer, file: () => { throw Object.assign(Error('record disk full'), { code: 'ENOSPC' }) },
        finish: state => { finalized = true; writer.finish(state) }, close: () => { closed = true; writer.close() } }
    } }), { code: 'ENOSPC' })
  assert.equal(finalized, false); assert.equal(closed, true)
})

test('Native scoped scan preserves identity and scope with the production metadata reader', async t => {
  const f = await fixture(t)
  const file = path.join(f.sub, '中文.tmp'); await fs.writeFile(file, 'real native fixture')
  const state = await buildScopedIndex(f.data, f.output, { scopes: [f.selected] })
  assert.equal(state.files, 1); assert.equal(state.scopeComplete, true)
  const reader = indexReader(f.output)
  try { assert.equal(reader.page(f.data).items[0].path, file); assert.equal(reader.measure(f.selected).fileCount, 1) }
  finally { reader.close() }
})

test('Native scoped scan retains hardlink identity for capacity and duplicate detection', { skip: !require('./native-index-scan').supportedHost() }, async t => {
  const f = await fixture(t), first = path.join(f.selected, 'original.tmp'), second = path.join(f.sub, 'linked.tmp')
  await fs.writeFile(first, 'same data'); await fs.link(first, second)
  const state = await buildScopedIndex(f.data, f.output, { scopes: [f.selected] })
  assert.equal(state.linksDerived, true)
  const reader = indexReader(f.output)
  try {
    assert.equal(reader.file(first).links, 2); assert.equal(reader.file(second).links, 2)
    const measurement = reader.measure(f.selected)
    assert.equal(measurement.bytes, 9); assert.equal(measurement.fileCount, 2)
    const result = await require('./indexed-capacity').scanIndexedCapacity(reader, f.data, { storageProbe: probe })
    assert.equal(result.files, 2); assert.equal(result.bytes, 9); assert.equal(result.duplicateLinks, 1)
  } finally { reader.close() }
})

test('Mixed scopes retain an exact higher link count for a separately selected file', { skip: !require('./native-index-scan').supportedHost() }, async t => {
  const f = await fixture(t), first = path.join(f.selected, 'original.tmp'), direct = path.join(f.data, 'selected-file.tmp'), outside = path.join(f.privateDir, 'outside.tmp')
  await fs.writeFile(first, 'same data'); await fs.link(first, direct); await fs.link(first, outside)
  const state = await buildScopedIndex(f.data, f.output, { scopes: [f.selected, direct] })
  assert.equal(state.linksDerived, true)
  const reader = indexReader(f.output)
  try {
    assert.equal(reader.file(first).links, 2)
    assert.equal(reader.file(direct).links, 3)
    const result = await require('./indexed-capacity').scanIndexedCapacity(reader, f.data, { storageProbe: probe })
    assert.equal(result.files, 2); assert.equal(result.bytes, 9); assert.equal(result.duplicateLinks, 1)
  } finally { reader.close() }
})

test('Excluded internal trees are never opened and direct internal scopes never create a candidate', async t => {
  const f = await fixture(t), internalFile = path.join(f.privateDir, 'never-read.tmp')
  await fs.writeFile(path.join(f.selected, 'visible.tmp'), 'selected')
  const io = { ...fs, async opendir(target, options) {
    assert.ok(!inside(target, f.privateDir)); return fs.opendir(target, options)
  }, async lstat(target, options) {
    assert.ok(!inside(target, f.privateDir), 'excluded metadata was read'); return fs.lstat(target, options)
  } }
  const state = await buildScopedIndex(f.data, f.output, { scopes: [f.data], excludedRoots: [f.privateDir], io, probe, native: false })
  assert.equal(state.files, 1); assert.equal(state.partial, true); assert.equal(state.unreadable, 0)
  assert.deepEqual(state.excludedRoots, [f.privateDir])
  for (const scope of [f.privateDir, internalFile]) await assert.rejects(buildScopedIndex(f.data, path.join(f.root, 'must-not-exist.sqlite'), {
    scopes: [scope], excludedRoots: [f.privateDir], writerFactory: () => assert.fail('internal scope created writer')
  }), /自己/)
  await assert.rejects(fs.stat(path.join(f.root, 'must-not-exist.sqlite')), { code: 'ENOENT' })
})
