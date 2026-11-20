const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { indexWriter, indexReader, stamp } = require('./unified-index-store')

async function fixture(t) {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'tv-search-batch-')), root = path.join(base, 'data'), filename = path.join(base, 'index.sqlite')
  await fs.mkdir(root)
  const stat = await fs.lstat(root, { bigint: true })
  t.after(async () => { assert.equal(path.dirname(base), os.tmpdir()); await fs.rm(base, { recursive: true, force: true }) })
  return { root, filename, stat }
}

test('Batched search scans every file once and yields matches with a scan cursor', async t => {
  const f = await fixture(t), writer = indexWriter(f.filename), folder = writer.directory(f.root, f.stat)
  const names = ['alpha.dll', 'beta.dll', 'readme.txt', 'gamma.txt']
  for (const [index, name] of names.entries()) {
    writer.file(path.join(f.root, name), { ...f.stat, nlink: 1n, size: BigInt(index + 1), ino: BigInt(index + 1) }, folder)
  }
  // Replacing an entry leaves a gap in SQLite IDs; progress counts files, not IDs.
  writer.file(path.join(f.root, names[0]), { ...f.stat, nlink: 1n, size: 1n, ino: 1n }, folder)
  writer.finish({ root: f.root, rootIdentity: stamp(f.stat), linksDerived: true })
  const reader = indexReader(f.filename)
  try {
    const matched = [...reader.searchFiles(f.root, { query: 'DLL', batch: 2 })].map(row => path.basename(reader.fileById(row.id).path))
    assert.deepEqual(matched.sort(), ['alpha.dll', 'beta.dll'])
    const all = [...reader.searchFiles(f.root, { query: '', batch: 3 })]
    assert.equal(all.length, names.length)
    assert.ok(all.at(-1).id > names.length)
    const upper = [...reader.searchFiles(f.root, { query: 'GAMMA', batch: 2 })]
    assert.equal(upper.length, 1)
    const single = [...reader.searchFiles(path.join(f.root, 'alpha.dll'), { query: 'DLL', yieldProgress: true })]
    assert.equal(single.filter(row => !row.batchComplete).length, 1)
    assert.equal(reader.fileById(single.find(row => !row.batchComplete).id).name, 'alpha.dll')
    assert.equal(single.at(-1).scanned, 1)
    assert.deepEqual([...reader.searchFiles(path.join(f.root, 'alpha.dll'), { query: 'beta' })], [])
    const missing = [...reader.searchFiles(f.root, { query: 'no-match', yieldProgress: true })]
    assert.equal(missing.length, 1)
    assert.equal(missing[0].batchComplete, true)
    assert.equal(missing[0].scanned, names.length)
  } finally { reader.close() }
})

test('Absolute paths of files directly in a volume root match without duplicate separators', async t => {
  const f = await fixture(t), root = path.parse(f.root).root, target = path.join(root, '测试-root-item.dll')
  const writer = indexWriter(f.filename), folder = writer.directory(root, f.stat)
  writer.file(target, { ...f.stat, nlink: 1n, size: 1n, ino: 1n }, folder)
  writer.file(path.join(root, 'other.dll'), { ...f.stat, nlink: 1n, size: 2n, ino: 2n }, folder)
  writer.finish({ root, rootIdentity: stamp(f.stat), files: 2, partial: false })
  const reader = indexReader(f.filename)
  try {
    for (const scope of [root, target]) {
      const rows = [...reader.searchFiles(scope, { query: target, yieldProgress: true })]
      assert.equal(rows.filter(row => !row.batchComplete).length, 1)
      assert.equal(reader.fileById(rows.find(row => !row.batchComplete).id).path, target)
      assert.equal(rows.at(-1).scanned, scope === root ? 2 : 1)
    }
  } finally { reader.close() }
})

test('Batched path matching preserves Unicode, separator-spanning and sparse-directory results', async t => {
  const f = await fixture(t), writer = indexWriter(f.filename), root = writer.directory(f.root, f.stat)
  const folders = ['目录-ΟΣ', '资料-İ', '😀'].map(name => ({ path: path.join(f.root, name) }))
  for (const [index, folder] of folders.entries()) folder.id = writer.directory(folder.path, { ...f.stat, ino: BigInt(index + 10) }, root)
  const names = ['İ-Σ', 'ΟΣ-ẞ', '汉字-😀', 'A\u0307-Σ', 'needle']
  for (let i = 0; i < 1200; i++) {
    const folder = folders[i % folders.length]
    writer.file(path.join(folder.path, `${names[i % names.length]}-${i}.tmp`), { ...f.stat, size: BigInt(i + 1), nlink: 1n, ino: BigInt(i + 100) }, folder.id)
  }
  for (let i = 0; i < 300; i++) {
    const folderPath = path.join(f.root, `sparse-${i}`), id = writer.directory(folderPath, { ...f.stat, ino: BigInt(i + 2000) }, root)
    writer.file(path.join(folderPath, `样本-${i}.tmp`), { ...f.stat, size: 1n, nlink: 1n, ino: BigInt(i + 3000) }, id)
  }
  writer.finish({ root: f.root, rootIdentity: stamp(f.stat), files: 1500, partial: false })
  const reader = indexReader(f.filename)
  try {
    const all = [...reader.files(f.root)]
    for (const query of ['', 'İ', 'οσ', 'ος' + path.sep + 'i', '汉字', '😀', 'A\u0307', 'needle', 'sparse-299', 'no-match']) {
      const needle = query.toLowerCase()
      const expected = all.filter(row => row.path.toLowerCase().includes(needle)).map(row => Number(row.id))
      assert.deepEqual([...reader.searchFiles(f.root, { query })].map(row => row.id), expected, query)
    }
    const empty = [...reader.searchFiles(f.root, { query: '', batch: 200, yieldProgress: true })]
    assert.deepEqual(empty.filter(row => !row.batchComplete).map(row => row.id), all.map(row => Number(row.id)))
    assert.equal(empty.filter(row => row.batchComplete).at(-1).scanned, 1500)
  } finally { reader.close() }
})

test('Search worker returns the selected single file without including its siblings', async t => {
  const f = await fixture(t), base = path.dirname(f.filename)
  const filename = path.join(base, `snapshot-${require('node:crypto').randomUUID()}.sqlite`), analysis = path.join(base, 'single-analysis.sqlite')
  const writer = indexWriter(filename), folder = writer.directory(f.root, f.stat), target = path.join(f.root, 'alpha.dll')
  writer.file(target, { ...f.stat, nlink: 1n, size: 3n, ino: 1n }, folder)
  writer.file(path.join(f.root, 'beta.dll'), { ...f.stat, nlink: 1n, size: 4n, ino: 2n }, folder)
  const state = { root: f.root, rootIdentity: stamp(f.stat), files: 2, unreadable: 0, linksSkipped: 0, partial: false }
  writer.finish(state)
  const { configureUnifiedRuntime } = require('./unified-runtime')
  configureUnifiedRuntime({ rootFor: () => f.root, analysisFile: async () => analysis,
    ready: async () => ({ root: f.root, filename, state }), retain: () => () => {},
    removeAnalysis: async () => fs.unlink(analysis).catch(() => {}) })
  t.after(() => configureUnifiedRuntime(null))
  const result = await require('./indexed-search').searchIndexed([target], 'DLL', { minFileMB: 0, kind: 'file' },
    { progress: () => {}, softwareSearch: async () => assert.fail('file-only search'), fileContext: async () => ({ apps: [], exclusions: [] }) })
  try {
    assert.equal(result.checked, 1); assert.equal(result.total, 1)
    assert.deepEqual(result.items.map(item => item.path), [target])
  } finally { await result.dispose() }
})

test('Searching a real absolute file path returns that file through the production search entry', async t => {
  const f = await fixture(t), base = path.dirname(f.filename), target = path.join(f.root, '目标-alpha.dll'), sibling = path.join(f.root, 'beta.dll')
  await fs.writeFile(target, 'fixture'); await fs.writeFile(sibling, 'sibling')
  const filename = path.join(base, `snapshot-${require('node:crypto').randomUUID()}.sqlite`), analysis = path.join(base, 'path-search.sqlite')
  const writer = indexWriter(filename), folder = writer.directory(f.root, f.stat)
  writer.file(target, await fs.lstat(target, { bigint: true }), folder)
  writer.file(sibling, await fs.lstat(sibling, { bigint: true }), folder)
  const state = { root: f.root, rootIdentity: stamp(f.stat), files: 2, unreadable: 0, linksSkipped: 0, partial: false }
  writer.finish(state)
  const { configureUnifiedRuntime } = require('./unified-runtime')
  configureUnifiedRuntime({ rootFor: () => f.root, analysisFile: async () => analysis,
    ready: async () => ({ root: f.root, filename, state }), retain: () => () => {},
    removeAnalysis: async () => fs.unlink(analysis).catch(() => {}) })
  t.after(() => configureUnifiedRuntime(null))
  const { searchLocal } = require('./local-search')
  const result = await searchLocal([f.root], target, null, () => {}, { minFileMB: 0, kind: 'file' }, { fileContext: async () => ({ apps: [], exclusions: [] }) })
  try {
    assert.equal(result.checked, 1); assert.equal(result.total, 1)
    assert.deepEqual(result.items.map(item => item.path), [target])
    assert.equal(await fs.readFile(sibling, 'utf8'), 'sibling')
  } finally { await result.dispose() }
})

test('Absolute volume-root file search reaches the worker with a canonical path', async t => {
  const f = await fixture(t), base = path.dirname(f.filename), root = path.parse(f.root).root, target = path.join(root, 'TV-模拟根目录-file.dll')
  const filename = path.join(base, `snapshot-${require('node:crypto').randomUUID()}.sqlite`), analysis = path.join(base, 'root-path-analysis.sqlite')
  const writer = indexWriter(filename), folder = writer.directory(root, f.stat)
  writer.file(target, { ...f.stat, nlink: 1n, size: 3n, ino: 1n }, folder)
  const state = { root, rootIdentity: stamp(f.stat), files: 1, unreadable: 0, linksSkipped: 0, partial: false }
  writer.finish(state)
  const { configureUnifiedRuntime } = require('./unified-runtime')
  configureUnifiedRuntime({ rootFor: () => root, analysisFile: async () => analysis,
    ready: async () => ({ root, filename, state }), retain: () => () => {},
    removeAnalysis: async () => fs.unlink(analysis).catch(() => {}) })
  t.after(() => configureUnifiedRuntime(null))
  const lstat = fs.lstat
  t.mock.method(fs, 'lstat', (value, ...args) => value === target ? Promise.resolve(f.stat) : lstat(value, ...args))
  // This volume-root path exists only in the synthetic index; avoid probing a real file on the user's drive.
  const Module = require('node:module'), filenameModule = require.resolve('./local-search')
  const localModule = new Module(filenameModule, module), localRequire = Module.createRequire(filenameModule)
  localModule.filename = filenameModule
  localModule.paths = Module._nodeModulePaths(path.dirname(filenameModule))
  localModule.require = id => id === './file-storage-state'
    ? { ...localRequire(id), assertLocalStoragePath: async value => { if (value !== target) await localRequire(id).assertLocalStoragePath(value) } }
    : localRequire(id)
  localModule._compile(await fs.readFile(filenameModule, 'utf8'), filenameModule)
  const result = await localModule.exports.searchLocal([root], target, null, () => {}, { minFileMB: 0, kind: 'file' },
    { fileContext: async () => ({ apps: [], exclusions: [] }) })
  try { assert.equal(result.checked, 1); assert.equal(result.total, 1); assert.equal(result.items[0].path, target) }
  finally { await result.dispose() }
})

for (const scenario of ['no-match', 'below-minimum']) test(`Search yields and can stop when ${scenario}`, async t => {
  const f = await fixture(t), writer = indexWriter(f.filename), folder = writer.directory(f.root, f.stat)
  for (let i = 1; i <= 9000; i++) writer.file(path.join(f.root, `cache-${i}.tmp`), { ...f.stat, nlink: 1n, size: 1n, ino: BigInt(i) }, folder)
  writer.finish({ root: f.root, rootIdentity: stamp(f.stat), linksDerived: true, files: 9000, unreadable: 0, linksSkipped: 0 })
  const { configureUnifiedRuntime } = require('./unified-runtime')
  const analysis = path.join(path.dirname(f.filename), 'analysis.sqlite')
  configureUnifiedRuntime({ rootFor: () => f.root, analysisFile: async () => analysis,
    ready: async () => ({ root: f.root, filename: f.filename, state: { files: 9000, unreadable: 0, linksSkipped: 0 } }),
    retain: () => () => {}, removeAnalysis: async () => fs.unlink(analysis).catch(() => {}) })
  t.after(() => configureUnifiedRuntime(null))
  const controller = new AbortController()
  const result = require('./indexed-search').searchIndexed([f.root], scenario === 'no-match' ? 'not-present' : '',
    { minFileMB: scenario === 'below-minimum' ? 1 : 0, kind: 'file' },
    { signal: controller.signal, progress: () => {}, softwareSearch: async () => null, fileContext: async () => ({}) })
  setTimeout(() => controller.abort(), 0)
  await assert.rejects(result, { code: 'ABORT_ERR' })
})

test('Search result pagination uses an ordered index and keeps unknown sizes last', async t => {
  const f = await fixture(t), filename = path.join(path.dirname(f.filename), 'results.sqlite')
  const { analysisWriter, analysisPage, openAnalysis } = require('./indexed-analysis-store')
  const writer = analysisWriter(filename, 'search')
  for (const [id, bytes] of [['small', 1], ['unknown', null], ['large', 9]]) writer.add(null, null, bytes, 'software', { id })
  writer.finish()
  for (const ascending of [false, true]) {
    const db = openAnalysis(filename)
    try {
      const plan = db.prepare(`EXPLAIN QUERY PLAN SELECT * FROM refs ORDER BY bytes IS NULL,bytes ${ascending ? 'ASC' : 'DESC'},id LIMIT 50`).all()
      assert.ok(plan.some(row => row.detail.includes('search_order_')))
      assert.ok(!plan.some(row => row.detail.includes('TEMP B-TREE')))
    } finally { db.close() }
    assert.deepEqual(analysisPage(filename, { ascending }).items.map(item => item.id), ascending ? ['small', 'large', 'unknown'] : ['large', 'small', 'unknown'])
  }
})

test('Search pages batch multiple scopes without changing order, identities or missing-file errors', async t => {
  const f = await fixture(t), base = path.dirname(f.filename)
  const snapshots = [1, 2].map(id => path.join(base, `snapshot-${String(id).repeat(8)}-${String(id).repeat(4)}-${String(id).repeat(4)}-${String(id).repeat(4)}-${String(id).repeat(12)}.sqlite`))
  const originals = []
  for (const [index, filename] of snapshots.entries()) {
    const writer = indexWriter(filename), folder = writer.directory(f.root, f.stat)
    writer.file(path.join(f.root, `file-${index}.tmp`), { ...f.stat, size: BigInt(index + 1), ino: BigInt(index + 10), nlink: 1n }, folder)
    writer.finish({ root: f.root, rootIdentity: stamp(f.stat) })
    const reader = indexReader(filename)
    try { originals.push([...reader.files()][0]) } finally { reader.close() }
  }
  const filename = path.join(base, 'grouped.sqlite'), { analysisWriter, analysisPage, createAnalysisPageReader } = require('./indexed-analysis-store')
  const writer = analysisWriter(filename, 'search')
  snapshots.forEach((snapshot, index) => writer.scope(index + 1, { filename: snapshot, root: f.root }))
  writer.add(1, Number(originals[0].id), 9); writer.add(null, null, 8, 'software', { id: 'software' })
  writer.add(2, Number(originals[1].id), 7); writer.add(1, Number(originals[0].id), 6); writer.finish()
  const expected = [originals[0].path, 'software', originals[1].path, originals[0].path]
  const reader = createAnalysisPageReader(filename)
  try {
    for (const page of [analysisPage(filename), reader.page()]) {
      assert.deepEqual(page.items.map(item => item.path || item.id), expected)
      assert.deepEqual(page.items[0].fileIdentity, originals[0].fileIdentity)
      assert.deepEqual(page.items[2].fileIdentity, originals[1].fileIdentity)
    }
    const writable = require('./unified-index-store').openIndex(snapshots[1], { readOnly: false })
    try { writable.prepare('DELETE FROM files WHERE id=?').run(Number(originals[1].id)) } finally { writable.close() }
    assert.throws(() => reader.page(), /文件清单已经变化/)
    assert.throws(() => analysisPage(filename), /文件清单已经变化/)
  } finally { reader.close() }
})

test('Search ordering indexes are created when bulk writing finishes', async t => {
  const f = await fixture(t), filename = path.join(path.dirname(f.filename), 'deferred.sqlite')
  const { analysisWriter, openAnalysis } = require('./indexed-analysis-store')
  const writer = analysisWriter(filename, 'search')
  writer.add(null, null, 12, 'software', { id: 'sample' })
  const indexNames = () => {
    const db = openAnalysis(filename)
    try { return db.prepare("SELECT name FROM sqlite_master WHERE type='index' AND tbl_name='refs' ORDER BY name").all().map(row => row.name) }
    finally { db.close() }
  }
  assert.deepEqual(indexNames(), [])
  writer.finish()
  assert.deepEqual(indexNames(), ['search_order_asc', 'search_order_desc'])
  const db = openAnalysis(filename)
  try { assert.ok(db.prepare('PRAGMA index_info(search_order_desc)').all().some(row => row.name === 'type')) }
  finally { db.close() }
})

test('Search batches retain mixed record order across batch and transaction boundaries', async t => {
  const f = await fixture(t), filename = path.join(path.dirname(f.filename), 'batched.sqlite')
  const { analysisWriter, openAnalysis } = require('./indexed-analysis-store'), writer = analysisWriter(filename, 'search')
  for (let i = 0; i < 199; i++) writer.add(1, i + 1, i)
  writer.add(null, null, null, 'software', { id: 'mixed' })
  for (let i = 199; i < 2301; i++) writer.add(2, i + 1, i % 5 ? i : null)
  writer.finish()
  const db = openAnalysis(filename)
  try {
    const rows = db.prepare('SELECT scope,file,bytes,type,payload FROM refs ORDER BY id').all()
    assert.equal(rows.length, 2302)
    assert.deepEqual({ ...rows[199] }, { scope: null, file: null, bytes: null, type: 'software', payload: '{"id":"mixed"}' })
    for (let i = 199; i < 2301; i++) {
      assert.equal(rows[i + 1].file, i + 1); assert.equal(rows[i + 1].scope, 2); assert.equal(rows[i + 1].bytes, i % 5 ? i : null)
    }
  } finally { db.close() }
})

test('A failed search batch rolls back pending records', async t => {
  const f = await fixture(t), filename = path.join(path.dirname(f.filename), 'failed-batch.sqlite')
  const { analysisWriter, openAnalysis } = require('./indexed-analysis-store'), { DatabaseSync } = require('node:sqlite')
  const prepare = DatabaseSync.prototype.prepare
  t.mock.method(DatabaseSync.prototype, 'prepare', function (sql) {
    if (sql.startsWith('INSERT INTO refs(scope,file,bytes,type,payload,grouping) VALUES ') && sql.includes("'file',NULL,NULL")) return { run: () => { throw Error('simulated batch failure') } }
    return prepare.call(this, sql)
  })
  const writer = analysisWriter(filename, 'search')
  for (let i = 0; i < 199; i++) writer.add(1, i + 1, i)
  assert.throws(() => writer.add(1, 200, 199), /simulated batch failure/)
  writer.close()
  const db = openAnalysis(filename)
  try { assert.equal(db.prepare('SELECT count(*) AS n FROM refs').get().n, 0) } finally { db.close() }
})

test('A failed index build rolls back its partial indexes and unfinished records', async t => {
  const f = await fixture(t), filename = path.join(path.dirname(f.filename), 'failed-index.sqlite')
  const { analysisWriter, openAnalysis } = require('./indexed-analysis-store'), { DatabaseSync } = require('node:sqlite')
  const writer = analysisWriter(filename, 'search'); writer.add(null, null, 12, 'software', { id: 'sample' })
  const exec = DatabaseSync.prototype.exec
  t.mock.method(DatabaseSync.prototype, 'exec', function (sql) {
    if (sql.startsWith('CREATE INDEX search_order_desc ON refs(')) {
      exec.call(this, 'CREATE INDEX search_order_desc ON refs((bytes IS NULL),bytes DESC,id,type)')
      throw Object.assign(Error('simulated index storage failure'), { code: 'ENOSPC' })
    }
    return exec.call(this, sql)
  })
  assert.throws(() => writer.finish(), /simulated index storage failure/)
  writer.close()
  const db = openAnalysis(filename)
  try {
    assert.equal(db.prepare('SELECT count(*) AS n FROM refs').get().n, 0)
    assert.equal(db.prepare("SELECT count(*) AS n FROM sqlite_master WHERE type='index' AND tbl_name='refs'").get().n, 0)
  } finally { db.close() }
})

test('Cancelling search during index preparation removes only its own analysis', async t => {
  const f = await fixture(t), snapshotFile = path.join(path.dirname(f.filename), 'snapshot-22222222-2222-2222-2222-222222222222.sqlite')
  const writer = indexWriter(snapshotFile), folder = writer.directory(f.root, f.stat)
  for (let i = 1; i <= 12000; i++) writer.file(path.join(f.root, `cache-${i}.tmp`), { ...f.stat, nlink: 1n, size: 1n, ino: BigInt(i) }, folder)
  const state = { root: f.root, rootIdentity: stamp(f.stat), files: 12000, unreadable: 0, linksSkipped: 0, partial: false }
  writer.finish(state)
  const analysis = path.join(path.dirname(f.filename), 'analysis.sqlite'), { configureUnifiedRuntime } = require('./unified-runtime')
  let removed = 0
  configureUnifiedRuntime({ rootFor: () => f.root, analysisFile: async () => analysis, ready: async () => ({ root: f.root, filename: snapshotFile, state }),
    retain: () => () => {}, removeAnalysis: async target => { removed++; await fs.unlink(target).catch(error => { if (error.code !== 'ENOENT') throw error }) } })
  t.after(() => configureUnifiedRuntime(null))
  const controller = new AbortController()
  const result = require('./indexed-search').searchIndexed([f.root], '', { minFileMB: 0, kind: 'file' }, {
    signal: controller.signal, progress: value => { if (value.phase === '正在整理搜索结果') controller.abort() },
    softwareSearch: async () => null, fileContext: async () => ({ apps: [], exclusions: [] })
  })
  await assert.rejects(result, { code: 'ABORT_ERR' })
  assert.equal(removed, 1); await assert.rejects(fs.access(analysis), { code: 'ENOENT' })
  const reader = indexReader(snapshotFile)
  try { assert.equal(reader.page().total, 12000) } finally { reader.close() }
})

test('Background search pages preserve file-only and mixed filters and retire their records', async t => {
  const f = await fixture(t), snapshotFile = path.join(path.dirname(f.filename), 'snapshot-11111111-1111-1111-1111-111111111111.sqlite')
  const writer = indexWriter(snapshotFile), folder = writer.directory(f.root, f.stat)
  for (let i = 1; i <= 70; i++) writer.file(path.join(f.root, `fixture-${i}.tmp`), { ...f.stat, nlink: 1n, size: BigInt(i % 7), ino: BigInt(i) }, folder)
  const state = { root: f.root, rootIdentity: stamp(f.stat), files: 70, unreadable: 0, linksSkipped: 0, partial: false }
  writer.finish(state)
  const { configureUnifiedRuntime } = require('./unified-runtime'), { searchIndexed } = require('./indexed-search')
  let sequence = 0, removed = 0
  configureUnifiedRuntime({ rootFor: () => f.root, analysisFile: async () => path.join(path.dirname(f.filename), `analysis-${++sequence}.sqlite`),
    ready: async () => ({ root: f.root, filename: snapshotFile, state }), retain: () => () => {},
    removeAnalysis: async filename => { removed++; await fs.unlink(filename) } })
  t.after(() => configureUnifiedRuntime(null))
  const options = { progress: () => {}, softwareSearch: async () => assert.fail('file-only search must not load software'), fileContext: async () => ({ apps: [], exclusions: [] }) }
  const controller = new AbortController()
  const files = await searchIndexed([f.root], '', { minFileMB: 0, kind: 'file' }, { ...options, signal: controller.signal })
  assert.equal(files.total, 70)
  assert.deepEqual(await files.loadPage(50, true, 'file'), await files.loadPage(50, true, 'all'))
  assert.deepEqual(await files.loadPage(0, false, 'software'), { items: [], total: 0, offset: 0, limit: 50 })
  controller.abort()
  await assert.rejects(files.loadPage(0, false, 'software'), /失效/)
  await files.dispose(); await files.dispose(); assert.equal(removed, 1)
  await assert.rejects(files.loadPage(0, false, 'software'), /失效/)

  const mixed = await searchIndexed([f.root], '', { minFileMB: 0, kind: 'all' }, { ...options, softwareSearch: async () => ({ items: [
    { id: 'known', name: 'Known', kind: 'software', bytes: 10, uninstallCommand: 'secret', iconDataUrl: 'large' }, { id: 'unknown', name: 'Unknown', kind: 'software', bytes: null }
  ] }) })
  try {
    assert.equal(mixed.total, 72)
    const software = await mixed.loadPage(0, true, 'software')
    assert.equal(software.total, 2); assert.deepEqual(software.items.map(item => item.id), ['known', 'unknown'])
    assert.equal(software.items[0].uninstallCommand, undefined); assert.equal(software.items[0].iconDataUrl, undefined)
    assert.equal((await mixed.loadPage(50, false, 'file')).total, 70)
  } finally { await mixed.dispose() }
})
