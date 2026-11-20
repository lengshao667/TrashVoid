const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const path = require('node:path')
const os = require('node:os')
const { buildIndex } = require('./unified-index-scan')
const { createUnifiedIndex } = require('./unified-index')
const { configureUnifiedRuntime } = require('./unified-runtime')
const { findLargeFiles, findDuplicates } = require('./advanced-tools')
const { searchLocal } = require('./local-search')
const { measureSoftwareDirectory } = require('./software-catalog')
const { scanTree } = require('./uninstall-residue-policy')
const { scanIndexedMonitor } = require('./indexed-monitor')
const { scanCapacity } = require('./capacity-scanner')
const probe = async () => ({ allowed: true })

test('Large files, search, software size, residues, capacity and monitoring reuse one physical enumeration', async t => {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'tv-unified-consumers-'))
  const root = path.join(base, 'data'), nested = path.join(root, 'sub')
  await fs.mkdir(nested, { recursive: true })
  for (let i = 0; i < 63; i++) await fs.writeFile(path.join(nested, 'marker-' + i + '.tmp'), 'x'.repeat(i + 1))
  let enumerations = 0
  const index = createUnifiedIndex({ directory: path.join(base, 'records'), scan: (target, filename) => buildIndex(target, filename, { probe, io: { ...fs, opendir: (...args) => { enumerations++; return fs.opendir(...args) } } }) })
  configureUnifiedRuntime(index)
  let large, search
  t.after(async () => {
    configureUnifiedRuntime(null); await search?.dispose(); await large?.dispose(); await index.dispose()
    assert.equal(path.dirname(base), os.tmpdir()); assert.ok(path.basename(base).startsWith('tv-unified-consumers-'))
    await fs.rm(base, { recursive: true, force: true })
  })
  await index.ensure(root)
  assert.equal(enumerations, 2)
  large = await findLargeFiles('', { roots: [root] })
  assert.equal(large.total, 63); assert.equal(large.items.length, 50); assert.equal((await large.loadPage(50)).items.length, 13); assert.equal(large.source, 'unified'); assert.equal(large.resultLimited, false)
  search = await searchLocal([root], 'marker-', null, () => {}, { kind: 'file', minFileMB: 0 }, { maxResults: 1 })
  assert.equal(search.total, 63); assert.equal(search.items.length, 50); assert.equal((await search.loadPage(50)).items.length, 13); assert.equal(search.stopReason, '')
  assert.equal((await measureSoftwareDirectory(nested)).fileCount, 63)
  assert.equal((await scanTree(nested, { storageProbe: probe })).files.length, 63)
  const monitor = await scanIndexedMonitor(index, { root, database: path.join(base, 'history.sqlite') })
  assert.equal(monitor.files, 63)
  const indexedFs = await index.filesystem(root)
  try {
    const { collectCleanupEntries, measureCandidates } = require('./scanner')
    const measurements = [{ id: 'fixture', root: nested, name: '临时样本', type: 'cache', risk: 'safe', ruleRisk: 'safe', ruleId: 'fixture', cleanupCandidate: true }]
    const cleaned = await collectCleanupEntries(measurements, { safeRoots: [root], protectedRoots: [] }, null, null, { fs: indexedFs, maxEntries: Infinity })
    assert.equal(cleaned.entries.length, 63)
    assert.equal((await measureCandidates(measurements, null, null, indexedFs))[0].fileCount, 63)
    const capacity = await scanCapacity(root, { storageProbe: probe, filesystem: { ...indexedFs, opendir: async target => ({ async *[Symbol.asyncIterator]() { for (const entry of await indexedFs.readdir(target)) yield entry } }) } })
    assert.equal(capacity.files, 63)
  } finally { indexedFs.close() }
  assert.equal(enumerations, 2, 'no feature may walk the same disk again')
})

test('Permission retry only merges denied locations and an invalid response cannot change the active result', async t => {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'tv-unified-permissions-'))
  const root = path.join(base, 'data'), denied = path.join(root, 'denied'), file = path.join(denied, 'fixture.bin')
  await fs.mkdir(denied, { recursive: true }); await fs.writeFile(file, 'safe fixture')
  const index = createUnifiedIndex({ directory: path.join(base, 'records'), scan: (target, filename) => buildIndex(target, filename, { probe, io: { ...fs, opendir: async directory => {
    if (directory === denied) throw Object.assign(Error('denied'), { code: 'EACCES' })
    return fs.opendir(directory)
  } } }) })
  t.after(async () => { await index.dispose(); assert.equal(path.dirname(base), os.tmpdir()); assert.ok(path.basename(base).startsWith('tv-unified-permissions-')); await fs.rm(base, { recursive: true, force: true }) })
  const original = await index.ensure(root)
  assert.equal(original.state.permissions, 1)
  await assert.rejects(index.retryPermissions(root, async (_request, { onRecord }) => onRecord({ type: 'entry', path: path.join(base, 'outside'), kind: 'file', stat: await fs.lstat(file, { bigint: true }) })), /超出/)
  assert.equal((await index.ensure(root)).filename, original.filename)
  const result = await index.retryPermissions(root, async (request, { onRecord }) => {
    assert.deepEqual(request.targets, [denied])
    onRecord({ type: 'entry', path: denied, kind: 'directory', stat: await fs.lstat(denied, { bigint: true }) })
    onRecord({ type: 'entry', path: file, kind: 'file', stat: await fs.lstat(file, { bigint: true }) })
    onRecord({ type: 'target-done', path: denied })
  })
  assert.equal(result.state.partial, false); assert.equal(result.state.permissions, 0)
  assert.equal(await index.read(root, reader => reader.page().total), 1)
  assert.equal(await fs.readFile(file, 'utf8'), 'safe fixture')
})

test('Precise birth timestamps outside signed nanosecond integer range survive storage', async t => {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'tv-unified-time-'))
  const { indexWriter, indexReader } = require('./unified-index-store')
  t.after(async () => { assert.equal(path.dirname(base), os.tmpdir()); assert.ok(path.basename(base).startsWith('tv-unified-time-')); await fs.rm(base, { recursive: true, force: true }) })
  const filename = path.join(base, 'index.sqlite'), root = path.join(base, 'data')
  const writer = indexWriter(filename)
  const stat = { size: 1n, dev: 12n, ino: 18446744073709551610n, nlink: 1n, mtimeNs: 1792070000123456700n, ctimeNs: 1792070000123456800n, birthtimeNs: -11644473600000000000n }
  const folder = writer.directory(root, stat)
  writer.file(path.join(root, 'ancient.tmp'), stat, folder)
  writer.finish({ root, files: 1 })
  const reader = indexReader(filename)
  try {
    const row = reader.page().items[0]
    assert.equal(row.birthtimeNs, String(stat.birthtimeNs)); assert.equal(row.fileIdentity.ino, String(stat.ino))
  } finally { reader.close() }
})
