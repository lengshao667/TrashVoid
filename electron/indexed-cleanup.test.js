const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const path = require('node:path')
const os = require('node:os')
const { buildIndex } = require('./unified-index-scan')
const { createUnifiedIndex } = require('./unified-index')
const { configureUnifiedRuntime } = require('./unified-runtime')
const { buildIndexedCleanup, rootTail, cleanupSummary, cleanupPage, selectionPaths, executeCleanupPlan, cleanupResultPage } = require('./indexed-cleanup')

test('Batched cleanup reads retain identities and stop after a source record disappears', async t => {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'tv-cleanup-batch-')), root = path.join(base, 'Temp')
  await fs.mkdir(root)
  t.after(async () => { assert.equal(path.dirname(base), os.tmpdir()); await fs.rm(base, { recursive: true, force: true }) })
  const snapshot = path.join(base, 'snapshot-11111111-1111-1111-1111-111111111111.sqlite'), filename = path.join(base, 'analysis.sqlite')
  const { indexWriter, indexReader, openIndex } = require('./unified-index-store'), { analysisWriter } = require('./indexed-analysis-store')
  const stat = await fs.lstat(root, { bigint: true }), writer = indexWriter(snapshot), folder = writer.directory(root, stat)
  for (let i = 1; i <= 201; i++) writer.file(path.join(root, `cache-${i}.tmp`), { ...stat, ino: BigInt(i), size: 3n, nlink: 1n }, folder)
  writer.finish({ root, files: 201 })
  const source = indexReader(snapshot), originals = [...source.files()]; source.close()
  const analysis = analysisWriter(filename, 'cleanup')
  analysis.scope(1, { filename: snapshot, root })
  for (const item of originals) analysis.add(1, Number(item.id), item.bytes, 'safe', 0, '0:safe')
  analysis.finish()
  const rules = [{ root, name: '缓存', type: 'cache', risk: 'safe', ruleRisk: 'safe' }]
  const page = cleanupPage(filename, rules, '0:safe')
  assert.equal(page.items.length, 40)
  assert.deepEqual(page.items[0].fileIdentity, originals[0].fileIdentity)
  let calls = 0
  const result = await executeCleanupPlan(filename, rules, null, false, { clean: async items => {
    calls++
    const db = openIndex(snapshot, { readOnly: false })
    try { db.prepare('DELETE FROM files WHERE id=?').run(Number(originals.at(-1).id)) } finally { db.close() }
    return { count: items.length, bytes: items.length * 3, failed: 0, results: items.map(item => ({ id: item.id, status: 'trashed' })) }
  } })
  assert.equal(calls, 1); assert.equal(result.count, 200); assert.equal(result.failed, 1)
  assert.equal(result.status, 'partial'); assert.match(result.warning, /文件已经变化/)
  assert.throws(() => cleanupPage(filename, rules, '0:safe', 200), /文件已经变化/)
})

test('A recycled managed directory contributes its file count once and is omitted from individual cleanup', async t => {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'tv-cleanup-managed-count-')), managed = path.join(base, 'managed')
  t.after(() => fs.rm(base, { recursive: true, force: true }))
  const snapshot = path.join(base, 'snapshot-11111111-1111-1111-1111-111111111111.sqlite'), filename = path.join(base, 'analysis.sqlite')
  const { indexWriter, indexReader } = require('./unified-index-store')
  const { analysisWriter } = require('./indexed-analysis-store')
  const stat = await fs.lstat(base, { bigint: true }), writer = indexWriter(snapshot), folder = writer.directory(base, stat)
  const managedFolder = writer.directory(managed, { ...stat, ino: 1000n }, folder)
  for (let i = 1; i <= 201; i++) writer.file(path.join(managed, `cache-${i}.tmp`), { ...stat, ino: BigInt(i), size: 3n, nlink: 1n }, managedFolder)
  const ordinary = path.join(base, 'ordinary.tmp')
  writer.file(ordinary, { ...stat, ino: 202n, size: 3n, nlink: 1n }, folder)
  writer.finish({ root: base, files: 202 })
  const source = indexReader(snapshot), rows = [...source.files()]; source.close()
  const analysis = analysisWriter(filename, 'cleanup')
  analysis.scope(1, { filename: snapshot, root: base })
  for (const row of rows) analysis.add(1, Number(row.id), row.bytes, 'caution', 0, '0:caution')
  analysis.finish()
  const selection = { groups: ['0:caution'], included: [], excluded: [] }
  const result = await executeCleanupPlan(filename, [{ root: base, type: 'cache', risk: 'caution' }], selection, true, {
    recycleDirectories: async targets => {
      assert.equal(targets.length, 202)
      return [{ path: managed, count: 201, bytes: 603 }]
    },
    clean: async items => {
      assert.deepEqual(items.map(item => item.path), [ordinary])
      return { count: 1, bytes: 3, failed: 0, results: [{ status: 'trashed' }] }
    }
  })
  assert.equal(result.count, 202)
  assert.equal(result.bytes, 606)
  assert.equal(result.failed, 0)

  const cacheRule = { root: managed, ruleId: 'edge.web-cache', cleanupOperation: 'delete-children', type: 'cache', risk: 'caution' }
  const cacheSelection = { ...selection, excluded: [String(rows.find(row => row.path === ordinary).id)] }
  const whole = await executeCleanupPlan(filename, [cacheRule], cacheSelection, true, {
    recycleCacheGroups: async items => {
      assert.equal(items.length, 201, 'whole folder gets the selected files across indexed pages')
      assert.ok(items.every(item => path.dirname(item.path) === managed && item.fileIdentity))
      return [{ path: managed, count: 201, bytes: 603 }]
    },
    clean: async () => assert.fail('files in the recycled folder must be counted only once')
  })
  assert.equal(whole.count, 201)
  assert.equal(whole.bytes, 603)
  assert.equal(whole.failed, 0)
})

test('Background cleanup matches main-thread analysis with application and cloud context', async t => {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'tv-cleanup-context-')), root = path.join(base, 'Temp')
  await fs.mkdir(root); const app = path.join(root, 'specific-product'), cloud = path.join(root, 'cloud-sample')
  await fs.mkdir(app); await fs.mkdir(cloud)
  for (const filename of [path.join(root, 'ordinary.tmp'), path.join(app, 'cache.tmp'), path.join(cloud, 'cloud.tmp'), path.join(root, 'photo.jpg')]) await fs.writeFile(filename, 'fixture')
  const owners = require('./installed-software-index'), clouds = require('./cloud-storage')
  const oldOwners = owners.installedSoftwareLocations(), oldClouds = clouds.storageRoots()
  owners.setInstalledSoftwareLocations([{ directory: app, name: 'Fixture Product' }]); clouds.setStorageRoots([{ path: cloud, kind: 'cloud' }])
  const index = createUnifiedIndex({ directory: path.join(base, 'records'), scan: (target, filename) => buildIndex(target, filename, { probe: async () => ({ allowed: true }) }) })
  configureUnifiedRuntime(index)
  t.after(async () => { configureUnifiedRuntime(null); owners.setInstalledSoftwareLocations(oldOwners); clouds.setStorageRoots(oldClouds); await index.dispose(); assert.equal(path.dirname(base), os.tmpdir()); assert.ok(path.basename(base).startsWith('tv-cleanup-context-')); await fs.rm(base, { recursive: true, force: true }) })
  const indexed = await index.filesystem(root), rules = [{ id: 'cache', root, name: 'fixture', type: 'cache', cleanupCandidate: true, risk: 'safe' }]
  try {
    const filename = await index.analysisFile(), expected = await require('./indexed-cleanup').buildIndexedCleanupCore(filename, rules, indexed.snapshot)
    const actual = await buildIndexedCleanup(rules, indexed)
    assert.deepEqual(actual.statistics, expected.statistics); assert.deepEqual(actual.summary, expected.summary)
    const { openAnalysis } = require('./indexed-analysis-store'), first = openAnalysis(filename), second = openAnalysis(actual.filename)
    try {
      const sql = 'SELECT scope,file,bytes,type,payload,grouping FROM refs ORDER BY id'
      assert.deepEqual(second.prepare(sql).all(), first.prepare(sql).all())
    } finally { first.close(); second.close() }
  } finally { indexed.close() }
})

test('Cleanup index failure, cancellation and source changes cannot publish a partial plan', async t => {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'tv-cleanup-index-')), root = path.join(base, 'data')
  await fs.mkdir(root); await fs.writeFile(path.join(root, 'one.tmp'), 'fixture')
  const index = createUnifiedIndex({ directory: path.join(base, 'records'), scan: (target, filename) => buildIndex(target, filename, { probe: async () => ({ allowed: true }) }) })
  configureUnifiedRuntime(index)
  t.after(async () => { configureUnifiedRuntime(null); await index.dispose(); assert.equal(path.dirname(base), os.tmpdir()); assert.ok(path.basename(base).startsWith('tv-cleanup-index-')); await fs.rm(base, { recursive: true, force: true }) })
  const indexed = await index.filesystem(root), rules = [{ id: 'temp', root, name: 'fixture', type: 'cache', cleanupCandidate: true, risk: 'safe' }]
  const sessions = require('./file-read-session'), realSession = sessions.createFileReadSession
  const realAnalysisFile = index.analysisFile.bind(index), controller = new AbortController(); let output, mode, disposed = 0
  t.mock.method(index, 'analysisFile', async () => { output = await realAnalysisFile(); return output })
  t.mock.method(sessions, 'createFileReadSession', (...args) => {
    if (mode === 'failure') return { async request() { throw Error('fixture index failure') }, async dispose() { disposed++ } }
    if (mode === 'cancel') return { async request() { controller.abort(); throw Error('worker aborted') }, async dispose() { disposed++ } }
    const session = realSession(...args)
    return { ...session, async request(...requestArgs) {
      const result = await session.request(...requestArgs)
      const db = require('./unified-index-store').openIndex(indexed.snapshot.filename, { readOnly: false })
      try { db.exec('UPDATE files SET bytes=bytes+1') } finally { db.close() }
      return result
    }, async dispose() { disposed++; await session.dispose() } }
  })
  try {
    mode = 'failure'; await assert.rejects(buildIndexedCleanup(rules, indexed), /fixture index failure/)
    await assert.rejects(fs.access(output), { code: 'ENOENT' }); assert.equal(disposed, 1)
    mode = 'cancel'; await assert.rejects(buildIndexedCleanup(rules, indexed, controller.signal), /扫描已停止/)
    await assert.rejects(fs.access(output), { code: 'ENOENT' }); assert.equal(disposed, 2)
    mode = 'changed'; await assert.rejects(buildIndexedCleanup(rules, indexed), /扫描记录已经变化/)
    await assert.rejects(fs.access(output), { code: 'ENOENT' }); assert.equal(disposed, 3)
    assert.equal(await fs.readFile(path.join(root, 'one.tmp'), 'utf8'), 'fixture')
  } finally { indexed.close() }
})

test('Indexed cleanup counts all moves but persists only failures', async t => {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'tv-indexed-cleanup-')), root = path.join(base, 'data'), cache = path.join(root, 'Temp'), dumps = path.join(root, 'CrashDumps')
  await fs.mkdir(cache, { recursive: true }); await fs.mkdir(dumps)
  const old = new Date(Date.now() - 10 * 86400000)
  for (let i = 0; i < 501; i++) { const target = path.join(cache, 'cache-' + i + '.tmp'); await fs.writeFile(target, 'abc'); await fs.utimes(target, old, old) }
  for (const name of ['photo.jpg', 'private.key']) { await fs.writeFile(path.join(cache, name), 'keep'); await fs.utimes(path.join(cache, name), old, old) }
  await fs.writeFile(path.join(dumps, 'app.exe.123.dmp'), 'dump'); await fs.utimes(path.join(dumps, 'app.exe.123.dmp'), old, old)
  const index = createUnifiedIndex({ directory: path.join(base, 'records'), scan: (target, filename) => buildIndex(target, filename, { probe: async () => ({ allowed: true }) }) })
  configureUnifiedRuntime(index)
  t.after(async () => { configureUnifiedRuntime(null); await index.dispose(); assert.equal(path.dirname(base), os.tmpdir()); assert.ok(path.basename(base).startsWith('tv-indexed-cleanup-')); await fs.rm(base, { recursive: true, force: true }) })
  const indexed = await index.filesystem(root)
  let plan
  try {
    plan = await buildIndexedCleanup([
      { id: 'temp', root: cache, name: '临时样本', ruleLabel: '临时样本', type: 'cache', cleanupCandidate: true, risk: 'safe', ruleRisk: 'safe', ruleId: 'fixture.temp', ruleMinAgeHours: 24 },
      { id: 'dump', root: dumps, name: '旧故障记录', ruleLabel: '旧故障记录', type: 'cache', cleanupCandidate: true, risk: 'caution', ruleRisk: 'caution', ruleId: 'fixture.dumps', ruleMinAgeHours: 48 }
    ], indexed)
  } finally { indexed.close() }
  assert.equal(plan.summary.total, 501); assert.equal(plan.summary.cautionCount, 0)
  assert.equal(plan.statistics[0].preservedFiles, 2)
  const safe = plan.summary.groups.find(group => group.risk === 'safe'), caution = plan.summary.groups.find(group => group.risk === 'caution')
  assert.equal(safe.root, cache)
  assert.equal(caution.root, dumps)
  const first = cleanupPage(plan.filename, plan.rules, safe.key)
  assert.equal(first.total, 501); assert.equal(first.items.length, 40)
  assert.equal(cleanupPage(plan.filename, plan.rules, safe.key, 480).items.length, 21)
  const selection = { groups: [safe.key], included: [], excluded: [first.items[0].id] }
  assert.equal(cleanupSummary(plan.filename, plan.rules, selection).total, 500)
  let yielded = false
  setImmediate(() => { yielded = true })
  assert.equal((await selectionPaths(plan.filename, selection)).length, 500)
  assert.equal(yielded, true, 'large selections must yield to the event loop')
  assert.equal((await selectionPaths(plan.filename, { groups: [safe.key], included: [], excluded: [] })).length, 501)
  const cautionFile = cleanupPage(plan.filename, plan.rules, caution.key, 0, selection, false).items[0]
  const mixed = { ...selection, included: [cautionFile.id] }
  assert.equal(cleanupSummary(plan.filename, plan.rules, mixed).cautionCount, 1)
  const manyExclusions = Array.from({ length: 300 }, (_, i) => ({ path: path.join(cache, `cache-${i}.tmp`) }))
  manyExclusions.push({ path: dumps }, { path: path.join(root, 'missing') }, { path: path.join(base, 'outside') })
  const withIgnored = await buildIndexedCleanup(plan.rules, { snapshot: indexed.snapshot }, null, manyExclusions)
  assert.equal(withIgnored.statistics[0].ignoredFiles, 300)
  assert.equal(withIgnored.statistics[0].eligibleFiles, 201)
  assert.equal(withIgnored.statistics[1].ignoredLocations, 1)
  assert.equal(withIgnored.statistics[1].scannedFiles, 0)
  let batches = 0, submitted = 0
  const result = await executeCleanupPlan(plan.filename, plan.rules, selection, false, { clean: async (items, options) => {
    assert.ok(items.length <= 200); assert.equal(options.allowCaution, false)
    assert.ok(items.every(item => item.name.endsWith('.tmp') && item.id !== first.items[0].id))
    batches++; submitted += items.length
    return { count: items.length, bytes: items.length * 3, failed: 0, results: items.map(item => ({ id: item.id, name: item.name, path: item.path, status: 'trashed', count: 1, bytes: 3 })) }
  } })
  assert.equal(submitted, 500); assert.equal(batches, 3); assert.equal(result.count, 500)
  assert.equal(result.results.length, 0); assert.equal(cleanupResultPage(plan.filename, 0).total, 0)
  assert.equal(cleanupResultPage(plan.filename, 500).items.length, 0)
  assert.equal(await fs.readFile(path.join(cache, 'photo.jpg'), 'utf8'), 'keep')
  let cancelBatch = 0
  const stopped = await executeCleanupPlan(plan.filename, plan.rules, selection, false, { clean: async items => {
    if (++cancelBatch > 1) return { count: 0, bytes: 0, failed: 0, results: [], status: 'cancelled' }
    return { count: items.length, bytes: items.length * 3, failed: 0, results: items.map(item => ({ id: item.id, path: item.path, status: 'trashed', count: 1, bytes: 3 })) }
  } })
  assert.equal(stopped.count, 200); assert.equal(stopped.failed, 0); assert.equal(stopped.totalResults, 0); assert.equal(stopped.status, 'cancelled')
  const failed = await executeCleanupPlan(plan.filename, plan.rules, selection, false, { clean: async items => ({
    count: 0, bytes: 0, failed: items.length, results: items.map(item => ({ id: item.id, path: item.path, status: 'unreadable', count: 0, bytes: 0 }))
  }) })
  assert.equal(failed.count, 0); assert.equal(failed.totalResults, 500)
  assert.equal(cleanupResultPage(plan.filename, 450).items.length, 50)
  const db = require('./indexed-analysis-store').openAnalysis(plan.filename, { readOnly: false })
  db.exec("CREATE TRIGGER simulate_full BEFORE INSERT ON results BEGIN SELECT RAISE(ABORT, 'simulated disk full'); END;")
  db.close()
  let faultBatches = 0
  const partial = await executeCleanupPlan(plan.filename, plan.rules, selection, false, { clean: async items => {
    faultBatches++
    return { count: items.length - 1, bytes: (items.length - 1) * 3, failed: 1, results: items.map((item, i) => ({ id: item.id, path: item.path, status: i === 0 ? 'unreadable' : 'trashed', count: i === 0 ? 0 : 1, bytes: i === 0 ? 0 : 3 })) }
  } })
  assert.equal(faultBatches, 1, 'stop after persistence failure, no second batch of moves')
  assert.equal(partial.count, 199); assert.equal(partial.bytes, 597); assert.equal(partial.failed, 301)
  assert.equal(partial.persistenceFailed, true); assert.match(partial.warning, /simulated disk full/)
  assert.equal(partial.results.length, 1); assert.equal(partial.unsavedResults.length, 1)
  const analysis = require('./indexed-analysis-store').openAnalysis(plan.filename)
  const snapshot = analysis.prepare('SELECT filename FROM scopes WHERE id=1').get().filename
  analysis.close()
  let changed = false
  setImmediate(() => {
    const source = require('./unified-index-store').openIndex(snapshot, { readOnly: false })
    try { source.exec('DELETE FROM files WHERE id=(SELECT max(id) FROM files)'); changed = true } finally { source.close() }
  })
  await assert.rejects(selectionPaths(plan.filename, { groups: [safe.key], included: [], excluded: [] }), /已经变化/)
  assert.equal(changed, true)
  const controller = new AbortController()
  let abortQueued = false
  const cancelling = { get aborted() { if (!abortQueued) { abortQueued = true; setImmediate(() => controller.abort()) } return controller.signal.aborted } }
  await assert.rejects(buildIndexedCleanup(plan.rules, { snapshot: indexed.snapshot }, cancelling, manyExclusions), /扫描已停止/)
  let changeQueued = false
  const changing = { get aborted() {
    if (!changeQueued) {
      changeQueued = true
      setImmediate(() => {
        const source = require('./unified-index-store').openIndex(snapshot, { readOnly: false })
        try { source.exec('DELETE FROM files WHERE id=(SELECT max(id) FROM files)') } finally { source.close() }
      })
    }
    return false
  } }
  await assert.rejects(buildIndexedCleanup(plan.rules, { snapshot: indexed.snapshot }, changing, manyExclusions), /扫描记录已经变化/)
})

test('Repeated group headings are told apart by the folder they point at', () => {
  // Two rules can share a label (two temporary folders, two script caches).
  // Listing both under the same heading makes the user guess which to pick.
  assert.equal(rootTail('C:\\Users\\Tester\\AppData\\Local\\Temp'), 'Local\\Temp')
  assert.equal(rootTail('C:\\Users\\Tester\\AppData\\Local\\Temp\\'), 'Local\\Temp')
  assert.equal(rootTail('/home/tester/.cache/wechat/js'), 'wechat/js')
  assert.equal(rootTail('Temp'), 'Temp')
  assert.equal(rootTail(''), '')
})
