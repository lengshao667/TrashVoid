const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const path = require('node:path')
const os = require('node:os')
const { buildIndex } = require('./unified-index-scan')
const { indexReader } = require('./unified-index-store')
const { createUnifiedIndex } = require('./unified-index')
const probe = async () => ({ allowed: true })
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
    assert.equal(reader.measure(f.root).bytes, 121 * 3)
    assert.equal(reader.children(nested).length, 122)
    assert.throws(() => reader.page(path.dirname(f.root)), /超出/)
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
  await assert.rejects(fs.stat(first[0].filename), { code: 'ENOENT' })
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
  await assert.rejects(fs.stat(full.filename), { code: 'ENOENT' })
  await assert.rejects(fs.stat(partial.filename), { code: 'ENOENT' })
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
