const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const path = require('node:path')
const os = require('node:os')
const { createHash } = require('node:crypto')
const { buildIndex } = require('./unified-index-scan')
const { createUnifiedIndex } = require('./unified-index')
const { configureUnifiedRuntime } = require('./unified-runtime')
const { findDuplicates } = require('./advanced-tools')

test('Duplicate cleanup reports successful moves even if subsequent bookkeeping fails', async t => {
  const parent = path.resolve(__dirname, '../build'), base = await fs.mkdtemp(path.join(parent, 'tv-duplicate-record-failure-'))
  t.after(async () => { assert.equal(path.dirname(base), parent); await fs.rm(base, { recursive: true, force: true }) })
  const { indexWriter } = require('./unified-index-store'), { analysisWriter } = require('./indexed-analysis-store')
  const { executeIndexedGroup } = require('./indexed-duplicates'), { DatabaseSync } = require('node:sqlite')
  for (const phase of ['record', 'finalize', 'source-change']) {
    const directory = path.join(base, phase), root = path.join(directory, 'data')
    await fs.mkdir(root, { recursive: true })
    const body = 'isolated duplicate', files = [1, 2, 3].map(i => path.join(root, `file-${i}.tmp`))
    for (const file of files) await fs.writeFile(file, body)
    const hash = createHash('sha256').update(body).digest('hex'), stat = await fs.lstat(root, { bigint: true })
    const snapshot = path.join(directory, 'snapshot-11111111-1111-1111-1111-111111111111.sqlite'), filename = path.join(directory, 'analysis.sqlite')
    const writer = indexWriter(snapshot), folder = writer.directory(root, stat)
    for (const file of files) writer.file(file, await fs.lstat(file, { bigint: true }), folder)
    writer.finish({ root, files: 3, partial: false })
    const analysis = analysisWriter(filename, 'duplicates'); analysis.scope(1, { root, filename: snapshot })
    for (let i = 1; i <= 3; i++) analysis.add(1, i, body.length, 'duplicate', 1, hash)
    analysis.finish()
    const method = phase === 'record' ? 'prepare' : 'exec', original = DatabaseSync.prototype[method]
    const failure = phase === 'source-change' ? null : t.mock.method(DatabaseSync.prototype, method, function (sql, ...args) {
      if (phase === 'record' ? sql === 'INSERT INTO moved VALUES(?)' : sql.startsWith('DELETE FROM refs WHERE id IN(SELECT id FROM moved)')) throw Error('simulated record failure')
      return original.call(this, sql, ...args)
    })
    let moves = 0
    try {
      const result = await executeIndexedGroup(filename, 'duplicate-' + hash, files[2], async () => {
        moves++
        if (phase === 'source-change' && moves === 1) {
          const db = require('./unified-index-store').openIndex(snapshot, { readOnly: false })
          try { db.prepare('DELETE FROM files WHERE id=?').run(2) } finally { db.close() }
        }
      }, { apps: [], exclusions: [] })
      assert.equal(result.count, phase === 'finalize' ? 2 : 1)
      assert.equal(result.bytes, result.count * body.length); assert.equal(moves, result.count)
      assert.equal(result.failed, 2 - result.count); assert.equal(result.status, 'partial'); assert.equal(result.needsRescan, true)
      assert.match(result.warning, /重新查找/)
      assert.equal(result.results.filter(item => item.status === 'trashed').length, result.count)
      for (const file of files) assert.equal(await fs.readFile(file, 'utf8'), body)
    } finally { failure?.mock.restore() }
  }
})

test('A result retired after a move skips discarded bookkeeping and preserves partial counts', async t => {
  const parent = path.resolve(__dirname, '../build'), base = await fs.mkdtemp(path.join(parent, 'tv-duplicate-retired-'))
  t.after(async () => { assert.equal(path.dirname(base), parent); await fs.rm(base, { recursive: true, force: true }) })
  const root = path.join(base, 'data'); await fs.mkdir(root)
  const body = 'isolated duplicate', files = [1, 2, 3].map(i => path.join(root, `file-${i}.tmp`))
  for (const file of files) await fs.writeFile(file, body)
  const hash = createHash('sha256').update(body).digest('hex'), stat = await fs.lstat(root, { bigint: true })
  const snapshot = path.join(base, 'snapshot-11111111-1111-1111-1111-111111111111.sqlite'), filename = path.join(base, 'analysis.sqlite')
  const { indexWriter } = require('./unified-index-store'), { analysisWriter } = require('./indexed-analysis-store')
  const writer = indexWriter(snapshot), folder = writer.directory(root, stat)
  for (const file of files) writer.file(file, await fs.lstat(file, { bigint: true }), folder)
  writer.finish({ root, files: 3, partial: false })
  const analysis = analysisWriter(filename, 'duplicates'); analysis.scope(1, { root, filename: snapshot })
  for (let i = 1; i <= 3; i++) analysis.add(1, i, body.length, 'duplicate', 1, hash)
  analysis.finish()
  const { DatabaseSync } = require('node:sqlite'), originalPrepare = DatabaseSync.prototype.prepare, originalExec = DatabaseSync.prototype.exec
  t.mock.method(DatabaseSync.prototype, 'prepare', function (sql, ...args) {
    if (sql === 'INSERT INTO moved VALUES(?)') assert.fail('discarded move record should not be written')
    return originalPrepare.call(this, sql, ...args)
  })
  t.mock.method(DatabaseSync.prototype, 'exec', function (sql, ...args) {
    if (sql.startsWith('DELETE FROM refs WHERE id IN(SELECT id FROM moved)')) assert.fail('discarded result should not be rewritten')
    return originalExec.call(this, sql, ...args)
  })
  let attempts = 0
  const result = await require('./indexed-duplicates').executeIndexedGroup(filename, 'duplicate-' + hash, files[2], async () => {
    if (++attempts === 2) throw Error('simulated recycle failure')
  }, { apps: [], exclusions: [], retireAfterSuccess: true })
  assert.equal(result.count, 1); assert.equal(result.failed, 1); assert.equal(result.remainingCount, 2)
  assert.equal(result.needsRescan, undefined)
  assert.deepEqual(result.results.map(item => item.status), ['trashed', 'failed'])
  for (const file of files) assert.equal(await fs.readFile(file, 'utf8'), body)
})

test('Batched duplicate source records retain scope, ordering and missing-record checks', async t => {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'tv-duplicate-sources-')), root = path.join(base, 'fixture')
  t.after(async () => { assert.equal(path.dirname(base), os.tmpdir()); await fs.rm(base, { recursive: true, force: true }) })
  const { indexWriter } = require('./unified-index-store'), { analysisWriter, openAnalysis } = require('./indexed-analysis-store')
  const stat = { size: 4n, dev: 1n, ino: 1n, nlink: 1n, mtimeNs: 1n, ctimeNs: 1n, birthtimeNs: 1n }
  const snapshots = [1, 2].map(id => path.join(base, `snapshot-${String(id).repeat(8)}-${String(id).repeat(4)}-${String(id).repeat(4)}-${String(id).repeat(4)}-${String(id).repeat(12)}.sqlite`))
  for (const [index, filename] of snapshots.entries()) {
    const writer = indexWriter(filename), folder = writer.directory(root, stat)
    writer.file(path.join(root, `file-${index}.tmp`), { ...stat, ino: BigInt(index + 2) }, folder)
    writer.finish({ root, files: 1, partial: false })
  }
  const filename = path.join(base, 'analysis.sqlite'), writer = analysisWriter(filename, 'duplicates')
  snapshots.forEach((snapshot, index) => writer.scope(index + 1, { root, filename: snapshot }))
  writer.finish()
  const db = openAnalysis(filename), source = require('./indexed-duplicates').sources(db, filename)
  try {
    const rows = [{ scope: 2, file: 1 }, { scope: 1, file: 1 }, { scope: 2, file: 1 }]
    assert.deepEqual(source.rawFiles(rows), rows.map(row => source.rawFile(row)))
    assert.deepEqual(source.rawFiles(rows).map(item => item.name), ['file-1.tmp', 'file-0.tmp', 'file-1.tmp'])
    assert.throws(() => source.rawFiles([{ scope: 1, file: 999 }]), /文件清单已变化/)
    assert.throws(() => source.rawFiles([{ scope: 99, file: 1 }]), /清单已失效/)
  } finally { source.close(); db.close() }
})

test('Large duplicate group cache matches live results and invalidates on record changes', async t => {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'tv-duplicate-group-cache-')), root = path.join(base, 'fixture')
  t.after(async () => { assert.equal(path.dirname(base), os.tmpdir()); await fs.rm(base, { recursive: true, force: true }) })
  const snapshot = path.join(base, 'snapshot-11111111-1111-1111-1111-111111111111.sqlite'), filename = path.join(base, 'analysis.sqlite')
  const { indexWriter } = require('./unified-index-store'), { analysisWriter, openAnalysis } = require('./indexed-analysis-store')
  const stat = { size: 4n, dev: 1n, ino: 1n, nlink: 1n, mtimeNs: 1n, ctimeNs: 1n, birthtimeNs: 1n }
  const index = indexWriter(snapshot), folder = index.directory(root, stat)
  index.file(path.join(root, 'sample.tmp'), stat, folder); index.finish({ root, files: 1, partial: false })
  const writer = analysisWriter(filename, 'duplicates'); writer.scope(1, { root, filename: snapshot })
  for (let i = 0; i < 10000; i++) writer.add(1, 1, Math.floor(i / 2) % 100 + 1, 'duplicate', 1, Math.floor(i / 2).toString(16).padStart(64, '0'))
  writer.add(1, 1, 4, 'candidate', null, null)
  writer.finish()
  let db = openAnalysis(filename, { readOnly: false })
  try { db.exec('CREATE INDEX ref_hash ON refs(grouping,id); CREATE TABLE duplicate_group_order(value)') } finally { db.close() }
  const { prepareDuplicateRecords } = require('./indexed-duplicates')
  await prepareDuplicateRecords(filename, 'finish')
  db = openAnalysis(filename, { readOnly: false })
  try {
    assert.equal(db.prepare('SELECT count(*) n FROM refs').get().n, 10000)
    assert.equal(db.prepare("SELECT count(*) n FROM sqlite_master WHERE type='table' AND name='duplicate_group_cache'").get().n, 0)
    assert.equal(db.prepare("SELECT count(*) n FROM meta WHERE key='duplicate_groups_valid'").get().n, 0)
    const fallback = await prepareDuplicateRecords(filename, 'groups', null, 0)
    assert.equal(fallback.total, 5000); assert.equal(fallback.groups.length, 50)
    db.exec('DROP TABLE duplicate_group_order')
  } finally { db.close() }
  await prepareDuplicateRecords(filename, 'finish')
  db = openAnalysis(filename, { readOnly: false })
  const status = () => db.prepare("SELECT value FROM meta WHERE key='duplicate_groups_valid'").get().value
  const expected = offset => db.prepare('SELECT grouping AS hash,count(*) AS n,max(bytes) AS bytes,min(CAST(payload AS INTEGER)) AS deletable FROM refs GROUP BY grouping ORDER BY (count(*)-1)*max(bytes) DESC,grouping LIMIT 50 OFFSET ?').all(offset).map(row => ({ ...row }))
  async function check(offset) {
    const rows = expected(offset), actual = await prepareDuplicateRecords(filename, 'groups', null, offset)
    assert.equal(actual.total, db.prepare('SELECT count(*) n FROM (SELECT grouping FROM refs GROUP BY grouping)').get().n)
    assert.deepEqual(actual.groups.map(group => ({ hash: group.hash, n: group.count, bytes: group.bytes, deletable: Number(group.globalCanDelete) })), rows)
  }
  try {
    assert.equal(status(), '1')
    assert.ok(db.prepare('EXPLAIN QUERY PLAN SELECT hash,n,bytes,deletable FROM duplicate_group_cache ORDER BY reclaimable DESC,hash LIMIT 50').all().some(row => row.detail.includes('duplicate_group_order')))
    for (const offset of [0, 2500, 4950, 5000]) await check(offset)
    for (const statement of ["UPDATE refs SET bytes=bytes+1 WHERE id=1", "DELETE FROM refs WHERE id=1", "INSERT INTO refs(scope,file,bytes,type,payload,grouping) VALUES(1,1,4,'duplicate','1','fixture')"]) {
      db.exec('BEGIN'); db.exec(statement); assert.equal(status(), '0'); db.exec('ROLLBACK'); assert.equal(status(), '1')
    }
    db.prepare('DELETE FROM refs WHERE grouping=?').run('0'.repeat(64))
    assert.equal(status(), '0')
    await check(0); await check(4950)
  } finally { db.close() }
})

test('Duplicate scanning and execution preserve exact ignored paths with a large exclusion list', async t => {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'tv-duplicate-exclusions-')), root = path.join(base, 'data')
  const allowed = path.join(root, 'allowed'), ignored = path.join(root, 'ignored')
  await fs.mkdir(allowed, { recursive: true }); await fs.mkdir(ignored)
  const paths = [path.join(allowed, 'one.tmp'), path.join(allowed, 'two.tmp'), path.join(ignored, 'three.tmp')]
  for (const target of paths) await fs.writeFile(target, 'same isolated duplicate')
  const index = createUnifiedIndex({ directory: path.join(base, 'records'), scan: (target, filename) => buildIndex(target, filename, { probe: async () => ({ allowed: true }) }) })
  configureUnifiedRuntime(index)
  t.after(async () => { configureUnifiedRuntime(null); await index.dispose(); assert.equal(path.dirname(base), os.tmpdir()); assert.ok(path.basename(base).startsWith('tv-duplicate-exclusions-')); await fs.rm(base, { recursive: true, force: true }) })
  await index.ensure(root)
  const exclusions = [...Array.from({ length: 1000 }, (_, i) => ({ path: path.join(root, `other-${i}`) })), { path: ignored }]
  const result = await findDuplicates('', { roots: [root], context: { apps: [], exclusions } })
  assert.equal(result.total, 1); assert.equal(result.groups[0].count, 2)
  const copies = result.loadCopies(result.groups[0].id, 0).copies
  assert.deepEqual(new Set(copies.map(copy => copy.path)), new Set(paths.slice(0, 2)))
  let moved = 0
  await assert.rejects(result.execute(result.groups[0].id, paths[0], async () => { moved++ }, { apps: [], exclusions: [...exclusions, { path: paths[1] }] }), /保护|忽略/)
  assert.equal(moved, 0)
  for (const target of paths) assert.equal(await fs.readFile(target, 'utf8'), 'same isolated duplicate')
})

test('Bulk duplicate bookkeeping keeps the main thread responsive and can be cancelled', async t => {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'tv-duplicate-worker-'))
  t.after(async () => { assert.equal(path.dirname(base), os.tmpdir()); await fs.rm(base, { recursive: true, force: true }) })
  const filename = path.join(base, 'analysis.sqlite')
  const writer = require('./indexed-analysis-store').analysisWriter(filename, 'duplicates')
  for (let i = 0; i < 20000; i++) writer.add(null, i + 1, i % 5 + 1, 'candidate')
  writer.finish()
  const { prepareDuplicateRecords } = require('./indexed-duplicates')
  const controller = new AbortController()
  const pending = prepareDuplicateRecords(filename, 'prepare', controller.signal)
  let timerFired = false
  await Promise.race([pending, new Promise(resolve => setTimeout(() => { timerFired = true; controller.abort(); resolve() }, 10))])
  assert.equal(timerFired, true, 'the main thread must remain available while records are processed')
  await assert.rejects(pending, { code: 'ABORT_ERR' })
  const db = require('./indexed-analysis-store').openAnalysis(filename)
  try { assert.equal(db.prepare('SELECT count(*) AS n FROM refs').get().n, 20000) } finally { db.close() }
})

test('Duplicate candidate collection runs off the main thread and respects the selected folder', async t => {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'tv-duplicate-collect-'))
  t.after(async () => { assert.equal(path.dirname(base), os.tmpdir()); assert.ok(path.basename(base).startsWith('tv-duplicate-collect-')); await fs.rm(base, { recursive: true, force: true }) })
  const root = path.join(base, 'fixture'), selected = path.join(root, '中文 # % selected'), other = path.join(root, 'other')
  const filename = path.join(base, '测试 # % snapshot.sqlite'), analysis = path.join(base, 'analysis.sqlite')
  const writer = require('./unified-index-store').indexWriter(filename)
  const stat = { size: 4n, dev: 2n, ino: 1n, nlink: 1n, mtimeNs: 1n, ctimeNs: 1n, birthtimeNs: 1n }
  const rootId = writer.directory(root, stat), selectedId = writer.directory(selected, stat, rootId), otherId = writer.directory(other, stat, rootId)
  for (let i = 0; i < 30000; i++) writer.file(path.join(i % 2 ? selected : other, `${i}.tmp`), { ...stat, ino: BigInt(i + 2) }, i % 2 ? selectedId : otherId)
  writer.finish({ root, files: 30000, partial: false })
  const sourceHash = createHash('sha256').update(await fs.readFile(filename)).digest('hex')
  const scopes = [{ target: selected, snapshot: { root, filename } }]
  const { prepareDuplicateRecords } = require('./indexed-duplicates')
  let timerFired = false
  const pending = prepareDuplicateRecords(analysis, 'collect', null, 0, scopes)
  const timer = setTimeout(() => { timerFired = true }, 10)
  assert.deepEqual(await pending, { checked: 15000 }); clearTimeout(timer)
  assert.equal(timerFired, true, 'candidate collection must not block the main thread')
  const db = require('./indexed-analysis-store').openAnalysis(analysis)
  try {
    assert.equal(db.prepare('SELECT count(*) AS n FROM refs WHERE scope=1 AND type=?').get('candidate').n, 15000)
    assert.equal(db.prepare('SELECT filename FROM scopes WHERE id=1').get().filename, filename)
    assert.ok(db.prepare("PRAGMA index_list('refs')").all().some(row => row.name === 'result_size'))
    const plan = db.prepare('EXPLAIN QUERY PLAN SELECT bytes FROM refs GROUP BY bytes HAVING count(*)<2').all()
    assert.ok(plan.some(row => row.detail.includes('result_size')), 'preparation must have the size index')
  } finally { db.close() }
  assert.deepEqual(await prepareDuplicateRecords(analysis, 'prepare', null), { candidates: 15000 })
  const emptyAnalysis = path.join(base, 'empty.sqlite')
  assert.deepEqual(await prepareDuplicateRecords(emptyAnalysis, 'collect', null, 0, []), { checked: 0 })
  const emptyDb = require('./indexed-analysis-store').openAnalysis(emptyAnalysis)
  try { assert.ok(emptyDb.prepare("PRAGMA index_list('refs')").all().some(row => row.name === 'result_size')) }
  finally { emptyDb.close() }
  const workerPath = path.join(__dirname, 'indexed-duplicates-worker.js'), workerSource = await fs.readFile(workerPath, 'utf8')
  const indexStatement = "db.exec('CREATE INDEX result_size ON refs(bytes,id)')"
  assert.ok(workerSource.includes(indexStatement))
  const failingSource = workerSource.replace(indexStatement, "db.exec('CREATE INDEX result_size ON fixture_missing_table(bytes,id)')")
  const failedOutput = path.join(base, 'failed-index.sqlite')
  const failure = await new Promise((resolve, reject) => {
    const { Worker } = require('node:worker_threads')
    const loader = "const { workerData } = require('node:worker_threads'), path = require('node:path'), Module = require('node:module'); const m = new Module(workerData.sourcePath); m.filename = workerData.sourcePath; m.paths = Module._nodeModulePaths(path.dirname(m.filename)); m._compile(workerData.sourceCode, m.filename)"
    const worker = new Worker(loader, { eval: true, workerData: { sourcePath: workerPath, sourceCode: failingSource, stage: 'collect', filename: failedOutput, scopes } })
    let message; worker.on('message', value => { message = value }); worker.on('error', reject)
    worker.on('exit', code => code ? reject(Error('fixture worker failed: ' + code)) : resolve(message))
  })
  assert.match(failure.error, /fixture_missing_table/); assert.equal(failure.result, undefined)
  await assert.rejects(fs.access(failedOutput + '-journal'), { code: 'ENOENT' })
  const selectedFile = path.join(selected, '1.tmp'), expectedReader = require('./unified-index-store').indexReader(filename)
  const expected = [...expectedReader.references(selectedFile)]; expectedReader.close()
  const oneFileAnalysis = path.join(base, 'one.sqlite')
  assert.deepEqual(await prepareDuplicateRecords(oneFileAnalysis, 'collect', null, 0, [{ target: selectedFile, snapshot: { root, filename } }]), { checked: 1 })
  const oneDb = require('./indexed-analysis-store').openAnalysis(oneFileAnalysis)
  try { assert.deepEqual(oneDb.prepare('SELECT file AS id,bytes FROM refs').all().map(row => ({ ...row })), expected.map(row => ({ ...row }))) }
  finally { oneDb.close() }
  await assert.rejects(prepareDuplicateRecords(path.join(base, 'outside.sqlite'), 'collect', null, 0, [{ target: base, snapshot: { root, filename } }]), /超出本次扫描范围/)
  const controller = new AbortController(), cancelledFile = path.join(base, 'cancelled.sqlite')
  const cancelled = prepareDuplicateRecords(cancelledFile, 'collect', controller.signal, 0, scopes)
  const rejection = assert.rejects(cancelled, { code: 'ABORT_ERR' })
  let created = false
  for (let attempt = 0; attempt < 500 && !created; attempt++) {
    created = await fs.access(cancelledFile).then(() => true, () => false)
    if (!created) await new Promise(resolve => setTimeout(resolve, 2))
  }
  assert.equal(created, true, 'cancellation must reach a started worker')
  controller.abort(); await rejection
  await assert.rejects(fs.access(cancelledFile + '-journal'), { code: 'ENOENT' })
  assert.equal(createHash('sha256').update(await fs.readFile(filename)).digest('hex'), sourceHash, 'the source snapshot must stay unchanged')
})

test('Background duplicate pages preserve cloud and installed-software recognition context', async t => {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'tv-duplicate-context-')), root = path.join(base, 'fixture')
  t.after(async () => { assert.equal(path.dirname(base), os.tmpdir()); assert.ok(path.basename(base).startsWith('tv-duplicate-context-')); await fs.rm(base, { recursive: true, force: true }) })
  const { setStorageRoots, storageRoots } = require('./cloud-storage')
  const { setInstalledSoftwareLocations, installedSoftwareLocations } = require('./installed-software-index')
  const previousRoots = storageRoots(), previousApps = installedSoftwareLocations()
  t.after(() => { setStorageRoots(previousRoots); setInstalledSoftwareLocations(previousApps) })
  const cloud = path.join(root, 'unusual-sync-folder'), installed = path.join(root, 'specific-installed-app')
  setStorageRoots([{ path: cloud, kind: 'cloud' }]); setInstalledSoftwareLocations([{ directory: installed, name: 'FixtureApp' }])
  const snapshot = path.join(base, 'snapshot-11111111-1111-1111-1111-111111111111.sqlite'), filename = path.join(base, 'analysis.sqlite')
  const stat = { size: 4n, dev: 1n, ino: 1n, nlink: 1n, mtimeNs: 1n, ctimeNs: 1n, birthtimeNs: 1n }
  const writer = require('./unified-index-store').indexWriter(snapshot), parent = writer.directory(root, stat)
  const locations = [cloud, installed]
  for (const [index, location] of locations.entries()) {
    const folder = writer.directory(location, stat, parent)
    for (let copy = 0; copy < 2; copy++) writer.file(path.join(location, `${copy}.tmp`), { ...stat, ino: BigInt(index * 2 + copy + 2) }, folder)
  }
  writer.finish({ root, files: 4, partial: false })
  const { analysisWriter, openAnalysis } = require('./indexed-analysis-store'), out = analysisWriter(filename, 'duplicates')
  out.scope(1, { root, filename: snapshot })
  for (let i = 0; i < 4; i++) out.add(1, i + 1, 4, 'duplicate', 1, (i < 2 ? 'a' : 'b').repeat(64))
  out.finish(); const db = openAnalysis(filename, { readOnly: false }); try { db.exec('CREATE INDEX ref_hash ON refs(grouping,id)') } finally { db.close() }
  const { groups } = await require('./indexed-duplicates').prepareDuplicateRecords(filename, 'groups', null, 0)
  assert.equal(groups.length, 2)
  const explain = require('./advanced-tools').explainAdvancedFile
  for (const copy of groups.flatMap(group => group.copies)) {
    const expected = explain(copy.path)
    for (const key of Object.keys(expected)) assert.deepEqual(copy[key], expected[key], `${key} must match for ${copy.path}`)
  }
  assert.ok(groups.flatMap(group => group.copies).some(copy => copy.path.startsWith(cloud) && copy.risk === 'forbidden'))
  const session = require('./indexed-duplicates').openReportCopies(filename)
  try {
    assert.equal(session.page(groups[0].id, 0).copies.length, 2)
    const sourceDb = require('./unified-index-store').openIndex(snapshot, { readOnly: false })
    try { sourceDb.prepare('UPDATE files SET name=? WHERE id=1').run('changed.tmp') } finally { sourceDb.close() }
    assert.throws(() => session.page(groups[0].id, 0), /变化/)
  } finally { session.close() }
})

test('Large duplicate result pages remain responsive and can be cancelled without damaging records', async t => {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'tv-duplicate-page-cancel-')), root = path.join(base, 'fixture')
  t.after(async () => { assert.equal(path.dirname(base), os.tmpdir()); assert.ok(path.basename(base).startsWith('tv-duplicate-page-cancel-')); await fs.rm(base, { recursive: true, force: true }) })
  const snapshot = path.join(base, 'snapshot-11111111-1111-1111-1111-111111111111.sqlite'), filename = path.join(base, 'analysis.sqlite')
  const stat = { size: 4n, dev: 1n, ino: 1n, nlink: 1n, mtimeNs: 1n, ctimeNs: 1n, birthtimeNs: 1n }
  const writer = require('./unified-index-store').indexWriter(snapshot), folder = writer.directory(root, stat)
  for (let i = 0; i < 2000; i++) writer.file(path.join(root, `${i}.tmp`), { ...stat, ino: BigInt(i + 2) }, folder)
  writer.finish({ root, files: 2000, partial: false })
  const { analysisWriter, openAnalysis } = require('./indexed-analysis-store'), out = analysisWriter(filename, 'duplicates')
  out.scope(1, { root, filename: snapshot })
  for (let i = 0; i < 2000; i++) out.add(1, i + 1, 4, 'duplicate', 1, require('node:crypto').createHash('sha256').update(String(Math.floor(i / 50))).digest('hex'))
  out.finish(); const db = openAnalysis(filename, { readOnly: false }); try { db.exec('CREATE INDEX ref_hash ON refs(grouping,id)') } finally { db.close() }
  const controller = new AbortController(), pending = require('./indexed-duplicates').prepareDuplicateRecords(filename, 'groups', controller.signal, 0)
  let ticked = false
  const timer = setTimeout(() => { ticked = true; controller.abort() }, 0)
  try { await assert.rejects(pending, { code: 'ABORT_ERR' }); assert.equal(ticked, true) } finally { clearTimeout(timer) }
  const current = openAnalysis(filename, { readOnly: false })
  try { assert.equal(current.prepare('SELECT count(*) AS n FROM refs').get().n, 2000); current.exec('BEGIN; COMMIT') }
  finally { current.close() }
})

test('Indexed duplicate groups and copies are fully paged; the last changed copy blocks every move', async t => {
  const fixtureParent = path.resolve(__dirname, '../build')
  const base = await fs.mkdtemp(path.join(fixtureParent, 'tv-indexed-duplicates-')), root = path.join(base, 'data')
  await fs.mkdir(root)
  for (let group = 1; group <= 60; group++) for (let copy = 0; copy < 2; copy++) await fs.writeFile(path.join(root, `group-${group}-${copy}.tmp`), 'x'.repeat(group))
  for (let copy = 0; copy < 51; copy++) await fs.writeFile(path.join(root, `large-group-${String(copy).padStart(3, '0')}.tmp`), 'x'.repeat(257))
  const index = createUnifiedIndex({ directory: path.join(base, 'records'), scan: (target, filename) => buildIndex(target, filename, { probe: async () => ({ allowed: true }) }) })
  configureUnifiedRuntime(index)
  t.after(async () => { configureUnifiedRuntime(null); await index.dispose(); assert.equal(path.dirname(base), fixtureParent); assert.ok(path.basename(base).startsWith('tv-indexed-duplicates-')); await fs.rm(base, { recursive: true, force: true }) })
  await index.ensure(root)
  const context = { apps: [], exclusions: [] }
  const result = await findDuplicates('', { roots: [root], context })
  assert.equal(result.total, 61); assert.equal(result.groups.length, 50)
  assert.equal((await result.loadPage(50)).groups.length, 11)
  const group = result.groups.find(item => item.count === 51)
  assert.ok(group); assert.equal(group.copies.length, 1); assert.equal(group.copiesPreview, true)
  assert.equal(result.loadCopies(group.id, 0).copies.length, 50)
  assert.equal(result.loadCopies(group.id, 50).copies.length, 1)
  for (const offset of [0, 50]) {
    const full = result.loadCopies(group.id, offset), report = result.loadReportCopies(group.id, offset)
    assert.deepEqual(report, { total: full.total, offset, copies: full.copies.map(({ id, path }) => ({ id, path })) })
  }
  const session = result.openReportCopies()
  try {
    assert.deepEqual(session.page(group.id, 0), result.loadReportCopies(group.id, 0))
    assert.deepEqual(session.page(group.id, 50), result.loadReportCopies(group.id, 50))
    const analysis = (await fs.readdir(path.join(base, 'records'))).map(name => path.join(base, 'records', name)).find(name => /analysis-[a-f0-9-]+\.sqlite$/.test(name))
    const db = require('./indexed-analysis-store').openAnalysis(analysis, { readOnly: false })
    try {
      const row = db.prepare('SELECT id,payload FROM refs ORDER BY id LIMIT 1').get()
      db.prepare('UPDATE refs SET payload=? WHERE id=?').run('changed', row.id)
      assert.throws(() => session.page(group.id, 0), /变化/)
      db.prepare('UPDATE refs SET payload=? WHERE id=?').run(row.payload, row.id)
    } finally { db.close() }
  } finally { session.close() }
  let calls = 0
  await fs.writeFile(path.join(root, 'large-group-050.tmp'), 'y'.repeat(257))
  await assert.rejects(result.execute(group.id, group.copies[0].path, async () => { calls++ }, context), /变化/)
  assert.equal(calls, 0, 'the full group must pass preflight before the first move')
  await index.ensure(root, { refresh: true })
  const latest = await findDuplicates('', { roots: [root], context })
  const validGroup = latest.groups.find(item => item.count === 50)
  assert.ok(validGroup)
  const keep = latest.loadCopies(validGroup.id, 0).copies.at(-1).path
  const executed = await latest.execute(validGroup.id, keep, async (target, identity) => {
    assert.notEqual(target, keep); assert.equal(path.dirname(target), root)
    assert.deepEqual(identity, require('./file-operation-guard').fileIdentity(await fs.lstat(target, { bigint: true })))
    calls++
  }, context)
  assert.equal(executed.count, 49); assert.equal(calls, 49)
  assert.equal(executed.remainingCount, 1)
  assert.equal(await fs.readFile(keep, 'utf8'), 'x'.repeat(257))
})

test('Duplicate summary reports total occupancy and selective deletePaths removes only chosen copies', async t => {
  const fixtureParent = path.resolve(__dirname, '../build')
  const base = await fs.mkdtemp(path.join(fixtureParent, 'tv-duplicate-selective-')), root = path.join(base, 'data')
  const appDir = path.join(root, 'installed-app')
  await fs.mkdir(appDir, { recursive: true })
  const body = 'selective duplicate payload'.repeat(20)
  const files = [path.join(appDir, 'copy-0.tmp'), ...[1, 2, 3].map(i => path.join(root, `copy-${i}.tmp`))]
  for (const target of files) await fs.writeFile(target, body)
  const index = createUnifiedIndex({ directory: path.join(base, 'records'), scan: (target, filename) => buildIndex(target, filename, { probe: async () => ({ allowed: true }) }) })
  configureUnifiedRuntime(index)
  t.after(async () => { configureUnifiedRuntime(null); await index.dispose(); assert.equal(path.dirname(base), fixtureParent); await fs.rm(base, { recursive: true, force: true }) })
  await index.ensure(root)
  const context = { apps: [{ name: 'FixtureApp', location: appDir }], exclusions: [] }
  const result = await findDuplicates('', { roots: [root], context })
  assert.equal(result.total, 1)
  assert.equal(result.totalCopies, 4)
  assert.equal(result.totalBytes, body.length * 4)
  assert.equal(result.reclaimableBytes, body.length * 3)
  assert.equal(result.groups[0].protectedCount, 1)
  assert.equal(result.groups[0].deletableCount, 3)
  assert.equal(result.groups[0].protectedKeepPath, files[0])

  // Selective deletion of 2 chosen deletable copies keeps keeper AND unselected copy untouched.
  const moved = []
  const selective = await result.execute(result.groups[0].id, files[0], async target => { moved.push(target) }, {
    ...context,
    deletePaths: [files[1], files[2]]
  })
  assert.equal(selective.count, 2)
  assert.equal(selective.remainingCount, 2)
  assert.deepEqual(moved.sort(), [files[1], files[2]].sort())

  // Cannot include keeper or protected copy in deletePaths.
  await assert.rejects(result.execute(result.groups[0].id, files[0], async () => {}, { ...context, deletePaths: [files[0]] }), /保留/)
})

test('Async appsPromise context protects installed apps and multi-scope snapshots find cross-root duplicates', async t => {
  const fixtureParent = path.resolve(__dirname, '../build')
  const base = await fs.mkdtemp(path.join(fixtureParent, 'tv-duplicate-multiscope-'))
  const rootA = path.join(base, 'drive-a'), rootB = path.join(base, 'drive-b'), appDir = path.join(rootA, 'VendorApp')
  await fs.mkdir(appDir, { recursive: true }); await fs.mkdir(rootB, { recursive: true })
  const body = Buffer.alloc(300 * 1024, 77)
  const fileA = path.join(appDir, 'copy.tmp'), fileB = path.join(rootB, 'copy.tmp')
  await fs.writeFile(fileA, body); await fs.writeFile(fileB, body)
  const index = createUnifiedIndex({ directory: path.join(base, 'records'), scan: (target, filename) => buildIndex(target, filename, { probe: async () => ({ allowed: true }) }) })
  configureUnifiedRuntime(index)
  t.after(async () => { configureUnifiedRuntime(null); await index.dispose(); assert.equal(path.dirname(base), fixtureParent); await fs.rm(base, { recursive: true, force: true }) })
  await index.ensure(rootA); await index.ensure(rootB)
  const result = await require('./indexed-duplicates').findIndexedDuplicates([rootA, rootB], {
    context: { appsPromise: new Promise(resolve => setTimeout(() => resolve([{ name: 'VendorApp', location: appDir }]), 15)), exclusions: [] }
  })
  try {
    assert.equal(result.total, 1)
    assert.equal(result.groups[0].count, 2)
    assert.equal(result.groups[0].protectedCount, 1)
    assert.equal(result.groups[0].protectedKeepPath, fileA)
  } finally { await result.dispose() }
})
