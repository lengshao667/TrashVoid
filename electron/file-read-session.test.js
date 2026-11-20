const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { createFileReadSession, recognizeInWorker } = require('./file-read-session')
const { buildIndex } = require('./unified-index-scan')
const workerPath = path.join(__dirname, '../scripts/fixtures/file-read-stall-worker.cjs')

test('Blocked background reads time out without blocking timers and reject every pending request', async () => {
  const session = createFileReadSession({}, { workerPath, timeoutMs: 100 })
  let ticks = 0
  const timer = setInterval(() => ticks++, 10)
  try {
    const results = await Promise.allSettled([session.request('measure', 'stall'), session.request('measure', 'queued')])
    assert.ok(ticks > 0)
    assert.ok(results.every(result => result.status === 'rejected' && result.reason.code === 'ETIMEDOUT'))
    await assert.rejects(session.request('measure', 'late'), /已结束/)
  } finally { clearInterval(timer); await session.dispose() }
})

test('Cancellation stops an unresponsive worker; crashes do not leave requests pending', async () => {
  const controller = new AbortController(), session = createFileReadSession({}, { signal: controller.signal, workerPath })
  const stopped = assert.rejects(session.request('measure', 'stall'), /cancel-test/)
  controller.abort(Error('cancel-test'))
  await stopped; await session.dispose()
  const crashed = createFileReadSession({}, { workerPath })
  try { await assert.rejects(crashed.request('measure', 'crash'), /意外结束/) } finally { await crashed.dispose() }
})

test('Reads without a deadline remain cancellable', async () => {
  const controller = new AbortController(), session = createFileReadSession({}, { signal: controller.signal, workerPath, timeoutMs: 0 })
  await session.request('measure', 'ready')
  const stopped = assert.rejects(session.request('measure', 'stall'), /cancel-no-deadline/)
  await new Promise(resolve => setTimeout(resolve, 30))
  controller.abort(Error('cancel-no-deadline'))
  await stopped; await session.dispose()
})

test('Software search records are written off the main thread and failed batches roll back', async t => {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'tv-search-write-')), filename = path.join(base, 'analysis.sqlite')
  t.after(async () => { assert.equal(path.dirname(base), os.tmpdir()); assert.ok(path.basename(base).startsWith('tv-search-write-')); await fs.rm(base, { recursive: true, force: true }) })
  const { analysisWriter, analysisPage } = require('./indexed-analysis-store')
  analysisWriter(filename, 'search').finish()
  const session = createFileReadSession({ analysisFilename: filename }, { timeoutMs: 0 })
  try {
    await assert.rejects(session.request('analysis-add-software', { items: [{ id: 'partial' }, { id: 1n }] }), /BigInt/)
    const items = Array.from({ length: 10000 }, (_, i) => ({ id: `app-${i}`, kind: 'software', bytes: i }))
    let timerFired = false
    const pending = session.request('analysis-add-software', { items })
    const timer = setTimeout(() => { timerFired = true }, 0)
    assert.equal(await pending, items.length); clearTimeout(timer)
    assert.equal(timerFired, true)
    const page = await session.request('analysis-page', { kind: 'software', limit: 50 })
    assert.equal(page.total, items.length)
    assert.deepEqual(page, analysisPage(filename, { kind: 'software', limit: 50 }))
  } finally { await session.dispose() }
})

test('Cleanup candidate analysis runs in the background and reports progress', async t => {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'tv-cleanup-index-worker-')), filename = path.join(base, 'cleanup.sqlite'), search = path.join(base, 'search.sqlite'), root = path.join(base, 'Temp'), snapshot = path.join(base, 'snapshot.sqlite')
  t.after(async () => { assert.equal(path.dirname(base), os.tmpdir()); assert.ok(path.basename(base).startsWith('tv-cleanup-index-worker-')); await fs.rm(base, { recursive: true, force: true }) })
  await fs.mkdir(root)
  const { indexWriter, stamp } = require('./unified-index-store'), stat = await fs.lstat(root, { bigint: true }), index = indexWriter(snapshot), folder = index.directory(root, stat)
  for (let i = 0; i < 10000; i++) index.file(path.join(root, `cache-${i}.tmp`), { ...stat, ino: BigInt(i + 1), nlink: 1n, size: 1n }, folder)
  index.finish({ root, rootIdentity: stamp(stat), files: 10000, partial: false })
  const { analysisWriter, openAnalysis } = require('./indexed-analysis-store'); analysisWriter(search, 'search').finish()
  const input = { measurements: [{ root, name: 'cache', type: 'cache', cleanupCandidate: true, risk: 'safe' }], snapshot: { root, filename: snapshot }, exclusions: [] }
  let progress = 0
  const session = createFileReadSession({ analysisFilename: filename }, { timeoutMs: 0, onProgress: () => progress++ })
  try {
    let ticked = false
    const pending = session.request('analysis-build-cleanup', input), timer = setTimeout(() => { ticked = true }, 0)
    try { const result = await pending; assert.equal(result.statistics[0].scannedFiles, 10000); assert.equal(ticked, true); assert.ok(progress > 0) } finally { clearTimeout(timer) }
  } finally { await session.dispose() }
  const db = openAnalysis(filename)
  try { assert.ok(db.prepare("PRAGMA index_list('refs')").all().some(row => row.name === 'result_size')); assert.equal(db.prepare('SELECT count(*) AS n FROM refs').get().n, 10000) }
  finally { db.close() }
  const wrong = createFileReadSession({ analysisFilename: search }, { timeoutMs: 0 })
  try { await assert.rejects(wrong.request('analysis-build-cleanup', input), /exist/i) }
  finally { await wrong.dispose() }
  const cancelledFile = path.join(base, 'cancelled.sqlite'), controller = new AbortController()
  const cancelled = createFileReadSession({ analysisFilename: cancelledFile }, { timeoutMs: 0, signal: controller.signal,
    onProgress: () => controller.abort(Error('cleanup-cancelled')) })
  try { await assert.rejects(cancelled.request('analysis-build-cleanup', input), /cleanup-cancelled/) }
  finally { await cancelled.dispose() }
  await fs.unlink(cancelledFile)
  const unchanged = require('./unified-index-store').indexReader(snapshot)
  try { assert.equal(unchanged.state.files, 10000); assert.equal([...unchanged.files()].length, 10000) } finally { unchanged.close() }
})

test('Background search pages match synchronous results and release their record', async t => {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'tv-search-read-')), filename = path.join(base, 'analysis.sqlite')
  t.after(async () => { assert.equal(path.dirname(base), os.tmpdir()); assert.ok(path.basename(base).startsWith('tv-search-read-')); await fs.rm(base, { recursive: true, force: true }) })
  const { analysisWriter, analysisPage } = require('./indexed-analysis-store')
  const writer = analysisWriter(filename, 'search')
  for (let i = 0; i < 15000; i++) writer.add(null, null, i % 7 ? i % 29 : null, 'software', { id: `software-${i}` })
  writer.finish()
  const session = createFileReadSession({ analysisFilename: filename }, { timeoutMs: 0 })
  try {
    for (const ascending of [false, true]) {
      const options = { offset: 14000, limit: 50, ascending, kind: 'software' }
      const expected = analysisPage(filename, options)
      let timerFired = false
      const pending = session.request('analysis-page', options)
      const timer = setTimeout(() => { timerFired = true }, 0)
      assert.deepEqual(await pending, expected); clearTimeout(timer)
      if (!ascending) assert.equal(timerFired, true)
    }
  } finally { await session.dispose() }
  await fs.unlink(filename)
})

test('Sequential mixed search pages preserve ties, unknown sizes, direction and mutations', async t => {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'tv-search-cursor-')), root = path.join(base, 'fixture')
  const snapshot = path.join(base, 'snapshot-11111111-1111-1111-1111-111111111111.sqlite'), filename = path.join(base, 'analysis.sqlite')
  t.after(async () => { assert.equal(path.dirname(base), os.tmpdir()); assert.ok(path.basename(base).startsWith('tv-search-cursor-')); await fs.rm(base, { recursive: true, force: true }) })
  const { indexWriter } = require('./unified-index-store'), { analysisWriter, analysisPage, openAnalysis } = require('./indexed-analysis-store')
  const stat = { size: 3n, dev: 1n, ino: 1n, nlink: 1n, mtimeNs: 1n, ctimeNs: 1n, birthtimeNs: 1n }
  const index = indexWriter(snapshot), folder = index.directory(root, stat)
  index.file(path.join(root, 'sample.tmp'), stat, folder); index.finish({ root, files: 1 })
  const writer = analysisWriter(filename, 'search'); writer.scope(1, { filename: snapshot, root })
  for (let i = 0; i < 137; i++) {
    if (i % 3) writer.add(1, 1, i % 5, 'file')
    else writer.add(null, null, i % 7 ? i % 5 : null, 'software', { id: `app-${i}` })
  }
  writer.finish()
  const session = createFileReadSession({ analysisFilename: filename }, { timeoutMs: 0 })
  try {
    for (const kind of ['all', 'file', 'software']) for (const ascending of [false, true]) {
      const limit = 7, total = analysisPage(filename, { kind, ascending, limit }).total
      const offsets = Array.from({ length: Math.ceil(total / limit) }, (_, i) => i * limit)
      for (const offset of [...offsets, ...offsets.slice(0, -1).reverse()]) {
        const options = { kind, ascending, limit, offset }
        assert.deepEqual(await session.request('analysis-page', options), analysisPage(filename, options))
      }
      for (const offset of [Math.max(0, total - 1), Math.max(0, total - 4), Math.max(0, total - 8), total, total + 7, Math.floor(total / 2) + 1]) {
        const options = { kind, ascending, limit, offset }
        assert.deepEqual(await session.request('analysis-page', options), analysisPage(filename, options))
      }
    }
    assert.deepEqual(await session.request('analysis-page', { kind: 'not-present', offset: 100, limit: 7 }), analysisPage(filename, { kind: 'not-present', offset: 100, limit: 7 }))
    const planDb = openAnalysis(filename)
    try {
      for (const ascending of [false, true]) {
        const plan = planDb.prepare(`EXPLAIN QUERY PLAN SELECT * FROM refs WHERE type=? ORDER BY (bytes IS NULL) DESC,bytes ${ascending ? 'DESC' : 'ASC'},id DESC LIMIT ? OFFSET ?`).all('file', 7, 0)
        assert.ok(plan.some(row => row.detail.includes('search_order_')))
        assert.ok(!plan.some(row => row.detail.includes('TEMP B-TREE')))
      }
      for (const sql of [
        'SELECT * FROM refs WHERE (bytes IS NULL)=0 AND bytes=1 AND id>1 ORDER BY id ASC LIMIT 7',
        'SELECT * FROM refs WHERE (bytes IS NULL)=1 AND bytes IS NULL AND id>1 ORDER BY id ASC LIMIT 7'
      ]) {
        const plan = planDb.prepare('EXPLAIN QUERY PLAN ' + sql).all()
        assert.ok(plan.some(row => row.detail.includes('search_order_')))
        assert.ok(!plan.some(row => row.detail.includes('TEMP B-TREE')))
      }
    } finally { planDb.close() }
    await session.request('analysis-page', { kind: 'all', offset: 0, limit: 7 })
    const db = openAnalysis(filename, { readOnly: false })
    try { db.exec("DELETE FROM refs WHERE id IN (1, 4, 7); INSERT INTO refs(scope,file,bytes,type,payload,grouping) VALUES(NULL,NULL,NULL,'software','{\"id\":\"new-app\"}',NULL)") }
    finally { db.close() }
    const changed = { kind: 'all', offset: 7, limit: 7 }
    assert.deepEqual(await session.request('analysis-page', changed), analysisPage(filename, changed))
    const altered = openAnalysis(filename, { readOnly: false })
    try { altered.prepare("UPDATE meta SET value='unrelated' WHERE key='kind'").run() } finally { altered.close() }
    await assert.rejects(session.request('analysis-page', { kind: 'all', offset: 14, limit: 7 }), /归属/)
  } finally { await session.dispose() }
})

test('A replaced search record cannot be read through an old background connection', async t => {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'tv-search-replaced-')), filename = path.join(base, 'analysis.sqlite')
  t.after(async () => { assert.equal(path.dirname(base), os.tmpdir()); assert.ok(path.basename(base).startsWith('tv-search-replaced-')); await fs.rm(base, { recursive: true, force: true }) })
  const writer = require('./indexed-analysis-store').analysisWriter(filename, 'search')
  writer.add(null, null, 1, 'software', { id: 'first' }); writer.finish()
  const session = createFileReadSession({ analysisFilename: filename }, { timeoutMs: 0 })
  try {
    await session.request('analysis-page', { kind: 'software' })
    const previous = filename + '.previous'
    try { await fs.rename(filename, previous) }
    catch (error) { if (['EBUSY', 'EPERM', 'EACCES'].includes(error.code)) { t.skip('OS prevents replacing the open test record'); return }; throw error }
    await fs.copyFile(previous, filename)
    await assert.rejects(session.request('analysis-page', { kind: 'software' }), /记录已变化/)
  } finally { await session.dispose() }
})

test('A changed search record identity is rejected before reusing its connection', async t => {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'tv-search-identity-')), filename = path.join(base, 'analysis.sqlite')
  t.after(async () => { assert.equal(path.dirname(base), os.tmpdir()); assert.ok(path.basename(base).startsWith('tv-search-identity-')); await fs.rm(base, { recursive: true, force: true }) })
  const { analysisWriter, createAnalysisPageReader } = require('./indexed-analysis-store')
  const writer = analysisWriter(filename, 'search'); writer.add(null, null, 1, 'software', { id: 'first' }); writer.finish()
  const reader = createAnalysisPageReader(filename), syncFs = require('node:fs'), original = syncFs.lstatSync.bind(syncFs)
  try {
    assert.equal(reader.page({ kind: 'software' }).total, 1)
    t.mock.method(syncFs, 'lstatSync', (target, options) => {
      const stat = original(target, options)
      return target === filename && options?.bigint ? { dev: stat.dev, ino: stat.ino + 1n, birthtimeNs: stat.birthtimeNs, isSymbolicLink: () => false } : stat
    })
    assert.throws(() => reader.page({ kind: 'software' }), /记录已变化/)
  } finally { reader.close() }
})

test('Background aggregation matches index totals and rejects paths outside the recorded root', async t => {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'tv-file-read-test-'))
  t.after(async () => { assert.equal(path.dirname(base), os.tmpdir()); assert.ok(path.basename(base).startsWith('tv-file-read-test-')); await fs.rm(base, { recursive: true, force: true }) })
  const root = path.join(base, 'data'), indexFilename = path.join(base, 'index.sqlite')
  await fs.mkdir(root); await fs.writeFile(path.join(root, 'sample.txt'), 'hello')
  await buildIndex(root, indexFilename, { probe: async () => ({ allowed: true }) })
  const session = createFileReadSession({ indexFilename })
  try {
    const [first, second] = await Promise.all([session.request('measure', root), session.request('measure', root)])
    assert.equal(first.bytes, 5); assert.equal(first.fileCount, 1); assert.deepEqual(first, second)
    await assert.rejects(session.request('measure', base), /超出/)
    const page = await session.request('page', { target: root, offset: 0, limit: 50 })
    assert.equal(page.total, 1); assert.equal(page.items[0].path, path.join(root, 'sample.txt'))
    await assert.rejects(session.request('page', { target: base, offset: 0, limit: 50 }), /超出/)
  } finally { await session.dispose() }
})

test('Sequential pages use the same ordering as random access and refresh after records change', async t => {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'tv-page-session-')), root = path.join(base, 'data'), filename = path.join(base, 'index.sqlite')
  t.after(async () => { assert.equal(path.dirname(base), os.tmpdir()); assert.ok(path.basename(base).startsWith('tv-page-session-')); await fs.rm(base, { recursive: true, force: true }) })
  await fs.mkdir(root)
  for (let i = 0; i < 135; i++) await fs.writeFile(path.join(root, `sample-${i}.tmp`), 'x'.repeat(i % 4))
  await buildIndex(root, filename, { probe: async () => ({ allowed: true }) })
  const session = createFileReadSession({ indexFilename: filename })
  try {
    const first = await session.request('page', { target: root, offset: 50, limit: 10 })
    const next = await session.request('page', { target: root, offset: 60, limit: 10 })
    const reader = require('./unified-index-store').indexReader(filename)
    try { assert.deepEqual(next, reader.page(root, { offset: 60, limit: 10 })) } finally { reader.close() }
    const previous = await session.request('page', { target: root, offset: 50, limit: 10 })
    assert.deepEqual(previous, first)
    assert.deepEqual(await session.request('page', { target: root, offset: 60, limit: 10 }), next)
    const db = require('./unified-index-store').openIndex(filename, { readOnly: false })
    try { db.prepare('DELETE FROM files WHERE id=?').run(Number(first.items[0].id)) } finally { db.close() }
    const changed = await session.request('page', { target: root, offset: 70, limit: 10 })
    const current = require('./unified-index-store').indexReader(filename)
    try { assert.equal(changed.total, 134); assert.deepEqual(changed, current.page(root, { offset: 70, limit: 10 })) } finally { current.close() }
  } finally { await session.dispose() }
})

test('Background recognition retains installed ownership and storage protection', async () => {
  const target = path.join(__dirname, 'file-read-session.js'), expectedStat = await fs.lstat(target)
  const result = await recognizeInWorker(target, { expectedStat, installedSoftware: [], storageRoots: [] })
  assert.equal(result.type, 'file'); assert.ok(result.explanation.what); assert.equal(result.stat, undefined)
  const owned = await recognizeInWorker(target, { expectedStat, installedSoftware: [{ directory: __dirname, name: 'ReadFixture' }] })
  assert.equal(owned.explanation.owner, 'ReadFixture')
  const protectedResult = await recognizeInWorker(target, { expectedStat, storageRoots: [{ path: __dirname, kind: 'cloud' }] })
  assert.equal(protectedResult.explanation.kind, 'cloud-data'); assert.equal(protectedResult.explanation.preserve, true)
  await assert.rejects(recognizeInWorker(target, { expectedStat: { ...expectedStat, size: expectedStat.size + 1 } }), /变化/)
})

test('A blocked scan reader does not stop independent folder recognition or timers', async () => {
  const { createFileInspector } = require('./file-inspector')
  const controller = new AbortController(), scan = createFileReadSession({}, { signal: controller.signal, workerPath, timeoutMs: 10000 })
  await scan.request('measure', 'ready')
  const pending = assert.rejects(scan.request('measure', 'stall'), /scan-stopped/)
  let ticks = 0
  const timer = setInterval(() => ticks++, 10)
  try {
    const inspector = createFileInspector({ recognize: recognizeInWorker })
    const result = await inspector.inspect(__dirname, 1)
    assert.equal(result.kind, 'folder'); assert.equal(result.canDelete, false); assert.ok(ticks > 0)
    await inspector.releaseOwner(1)
  } finally { clearInterval(timer); controller.abort(Error('scan-stopped')); await pending; await scan.dispose() }
})
