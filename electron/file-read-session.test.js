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
