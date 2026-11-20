const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const path = require('node:path')
const os = require('node:os')
const Module = require('node:module')
const { indexWriter, openIndex, stamp } = require('./unified-index-store')

async function fixture(t, variant = '') {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'tv-capacity-async-')), root = path.join(base, 'data'), folder = path.join(root, 'folder'), other = path.join(root, 'other'), filename = path.join(base, 'index.sqlite')
  let reader, closed = false
  const close = () => { if (!closed && reader) { closed = true; reader.close() } }
  t.after(async () => {
    close()
    delete global.__capacityAsyncSteps; delete global.__capacityAsyncComplete; delete global.__capacityAsyncFailed; delete global.__capacityCacheKb
    assert.equal(path.dirname(base), os.tmpdir()); assert.ok(path.basename(base).startsWith('tv-capacity-async-'))
    await fs.rm(base, { recursive: true, force: true })
  })
  await fs.mkdir(folder, { recursive: true }); await fs.mkdir(other)
  const rootStat = await fs.lstat(root, { bigint: true }), stat = await fs.lstat(folder, { bigint: true }), writer = indexWriter(filename)
  const rootId = writer.directory(root, rootStat), folderId = writer.directory(folder, stat, rootId), otherId = writer.directory(other, await fs.lstat(other, { bigint: true }), rootId)
  for (let i = 0; i < 1200; i++) {
    const name = `${i % 2 ? '中文' : '😀'}-${String(i).padStart(4, '0')}.tmp`
    writer.file(path.join(folder, name), { ...stat, size: BigInt(i % 7), nlink: 1n, ino: BigInt(i + 2) }, folderId)
  }
  writer.file(path.join(other, 'other.tmp'), { ...stat, size: 3n, nlink: 1n, ino: 3000n }, otherId)
  writer.finish({ root, rootIdentity: stamp(rootStat), files: 1201, partial: false })
  const db = openIndex(filename)
  let expected
  try { expected = db.prepare('SELECT name,bytes FROM files WHERE folder=? ORDER BY bytes DESC,name,id').all(folderId).map(({ name, bytes }) => ({ name, bytes })) } finally { db.close() }
  const modulePath = path.resolve(__dirname, 'unified-index-store.js'), source = await fs.readFile(modulePath, 'utf8')
  const replacements = [
    ['pagination.slowFirstPage = performance.now() - started > 120', 'pagination.slowFirstPage = true'],
    ['const CAPACITY_ORDER_BATCH = 4000', 'const CAPACITY_ORDER_BATCH = 10'],
    ['order.inserted += added', 'order.inserted += added; global.__capacityAsyncSteps++'],
    ['order.indexed = true; order.building = false; return', 'order.indexed = true; order.building = false; global.__capacityAsyncComplete++; return'],
    ['order.failed = true', 'order.failed = true; global.__capacityAsyncFailed++']
  ]
  if (variant === 'low-space') replacements.push(['const freeBytes = capacityTempFreeBytes()', 'const freeBytes = 4096n'])
  if (variant === 'quota-full' || variant === 'cleanup-failure') replacements.push(['maxPages = Math.floor(budget / pageSize)', 'maxPages = 2'])
  if (variant === 'cleanup-failure') replacements.push(["if (order.temporary && !readerClosed) db.exec('DROP TABLE IF EXISTS temp.capacity_order; PRAGMA temp_store=DEFAULT')", "if (order.temporary && !readerClosed) throw Error('simulated cleanup failure')"])
  if (variant === 'low-memory' || variant === 'high-memory') {
    replacements.push(['os.freemem() >= 2 * 1024 ** 3', variant === 'low-memory' ? 'false' : 'true'])
    replacements.push(['    db.exec(clustered', '    global.__capacityCacheKb = cacheKb\n    db.exec(clustered'])
  }
  let code = source
  for (const [before, after] of replacements) { assert.ok(code.includes(before), before); code = code.replace(before, after) }
  const captured = new Module(modulePath, module); captured.filename = modulePath; captured.paths = Module._nodeModulePaths(path.dirname(modulePath)); captured._compile(code, modulePath)
  global.__capacityAsyncSteps = global.__capacityAsyncComplete = global.__capacityAsyncFailed = 0
  reader = captured.exports.indexReader(filename)
  return { reader, close, root, folder, other, filename, expected }
}
async function until(check) {
  const deadline = Date.now() + 5000
  while (!check()) { if (Date.now() > deadline) throw Error('background indexing timed out'); await new Promise(resolve => setImmediate(resolve)) }
}
function matches(reader, folder, expected, offset) {
  const page = reader.capacityDirectoryFiles(folder, offset, 30)
  assert.equal(page.total, expected.length)
  assert.deepEqual(page.items.map(({ name, bytes }) => ({ name, bytes })), expected.slice(offset, offset + 30))
}

test('Background ordering serves correct pages while building, then preserves tie and deep-page order', async t => {
  const { reader, folder, expected } = await fixture(t)
  matches(reader, folder, expected, 0); matches(reader, folder, expected, 30)
  assert.equal(global.__capacityAsyncSteps, 0, 'the second page does not wait for the background builder')
  await until(() => global.__capacityAsyncSteps >= 2)
  matches(reader, folder, expected, 60)
  await until(() => global.__capacityAsyncComplete === 1)
  for (const offset of [90, 570, 1170, 1199, 0, 30]) matches(reader, folder, expected, offset)
  assert.equal(global.__capacityAsyncFailed, 0)
})

test('Switching folders cancels the old builder without exposing its partial order', async t => {
  const { reader, folder, other, expected } = await fixture(t)
  matches(reader, folder, expected, 0); matches(reader, folder, expected, 30)
  await until(() => global.__capacityAsyncSteps >= 2)
  assert.equal(reader.capacityDirectoryFiles(other).items[0].name, 'other.tmp')
  for (let i = 0; i < 3; i++) await new Promise(resolve => setImmediate(resolve))
  assert.equal(global.__capacityAsyncComplete, 0)
  matches(reader, folder, expected, 0); matches(reader, folder, expected, 30)
  await until(() => global.__capacityAsyncComplete === 1)
  matches(reader, folder, expected, 1170)
})

for (const mode of ['low-space', 'quota-full', 'cleanup-failure']) test(`Background ordering falls back safely for ${mode}`, async t => {
  const { reader, folder, expected } = await fixture(t, mode)
  matches(reader, folder, expected, 0); matches(reader, folder, expected, 30)
  await until(() => global.__capacityAsyncFailed === 1)
  matches(reader, folder, expected, 60); matches(reader, folder, expected, 1170)
  assert.equal(global.__capacityAsyncComplete, 0)
})

test('Closing during background ordering stops further batches cleanly', async t => {
  const { reader, close, folder, expected } = await fixture(t)
  matches(reader, folder, expected, 0); matches(reader, folder, expected, 30)
  await until(() => global.__capacityAsyncSteps >= 2)
  close()
  const stopped = global.__capacityAsyncSteps
  for (let i = 0; i < 5; i++) await new Promise(resolve => setImmediate(resolve))
  assert.equal(global.__capacityAsyncSteps, stopped)
})

test('A changed source invalidates the in-progress order before it can be used', async t => {
  const { reader, folder, filename, expected } = await fixture(t)
  matches(reader, folder, expected, 0); matches(reader, folder, expected, 30)
  await until(() => global.__capacityAsyncSteps >= 2)
  const changed = expected.at(-1).name, db = openIndex(filename, { readOnly: false })
  try { db.prepare('UPDATE files SET bytes=1000 WHERE name=?').run(changed) } finally { db.close() }
  await until(() => global.__capacityAsyncFailed === 1)
  const page = reader.capacityDirectoryFiles(folder, 0, 30)
  assert.equal(page.items[0].name, changed); assert.equal(page.items[0].bytes, 1000)
  assert.equal(global.__capacityAsyncComplete, 0)
})

for (const mode of ['low-memory', 'high-memory']) test(`Background ordering limits cache for ${mode}`, async t => {
  const { reader, folder, expected } = await fixture(t, mode)
  matches(reader, folder, expected, 0); matches(reader, folder, expected, 30)
  await until(() => global.__capacityAsyncComplete === 1)
  assert.equal(global.__capacityCacheKb, mode === 'low-memory' ? 4096 : 16384)
  matches(reader, folder, expected, 1170)
})

test('Disposing an actual worker during background ordering stops it and preserves the snapshot', async t => {
  const { root, folder, filename } = await fixture(t), { createHash } = require('node:crypto')
  const hash = bytes => createHash('sha256').update(bytes).digest('hex'), before = hash(await fs.readFile(filename))
  let steps = 0, signal
  const reached = new Promise(resolve => { signal = resolve })
  const session = require('./capacity-session').createCapacitySession(root, {
    workerPath: path.resolve(__dirname, '../scripts/fixtures/capacity-adaptive-worker.cjs'),
    workerData: { indexFilename: filename, benchmarkMode: 'background', benchmarkTrace: true },
    onProgress: value => { if (value.benchmarkStep) { steps++; if (steps >= 2) signal() } }
  })
  t.after(() => session.dispose())
  await session.result
  await session.getPage(folder, 0, 30); await session.getPage(folder, 30, 30)
  let timeout
  try { await Promise.race([reached, new Promise((_, reject) => { timeout = setTimeout(() => reject(Error('worker did not begin background ordering')), 5000) })]) }
  finally { clearTimeout(timeout) }
  await session.dispose(); assert.equal(session.isLive(), false)
  const stopped = steps
  await new Promise(resolve => setTimeout(resolve, 30)); assert.equal(steps, stopped)
  assert.equal(hash(await fs.readFile(filename)), before)
})
