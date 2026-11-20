const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const path = require('node:path')
const os = require('node:os')
const { createCapacitySession } = require('./capacity-session')
async function fixture(t, count = 65) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'tv-worker-capacity-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  for (let i = 0; i < count; i++) {
    await fs.mkdir(path.join(root, 'dir-' + i))
    await fs.writeFile(path.join(root, 'dir-' + i, 'note.txt'), 'hello')
  }
  return root
}
test('Worker keeps the tree off the main thread and pages results without losing counts', async t => {
  const root = await fixture(t), session = createCapacitySession(root)
  t.after(() => session.dispose())
  const result = await session.result
  assert.equal(result.files, 65); assert.equal(result.bytes, 325)
  assert.equal(result.rootCount, 65); assert.equal(result.roots.length, 30)
  assert.equal(result.largeCandidates.length, 50)
  assert.ok(result.largeCandidates.every(item => Number.isFinite(item.mtimeMs) && item.fileIdentity))
  assert.ok(result.roots.every(row => row.children.length === 0 && row.summary === undefined))
  const next = await session.getPage(root, 30, 1000)
  assert.equal(next.children.length, 35)
  assert.equal(new Set([...result.roots, ...next.children].map(row => row.path)).size, 65)
  assert.equal((await session.getPage(result.roots[0].path)).total, 0)
  await assert.rejects(session.getPage(path.dirname(root)), /没有找到/)
  session.dispose()
  await assert.rejects(session.getPage(root), /失效/)
})
test('A stalled worker is cancelled within a bound and returns only honest partial statistics', async t => {
  const controller = new AbortController(), started = Date.now()
  const session = createCapacitySession(os.tmpdir(), { signal: controller.signal, stopTimeoutMs: 100,
    workerPath: path.resolve(__dirname, '../scripts/fixtures/capacity-stall-worker.cjs'), onProgress: () => controller.abort() })
  t.after(() => session.dispose())
  const result = await session.result
  assert.equal(result.cancelled, true); assert.equal(result.partial, true)
  assert.equal(result.files, 7); assert.equal(result.roots.length, 0)
  assert.match(result.stopReason, /最后上报/)
  assert.ok(Date.now() - started < 3000)
})
test('Background CPU work does not block main-thread heartbeat', async t => {
  let ticks = 0
  const timer = setInterval(() => ticks++, 10); t.after(() => clearInterval(timer))
  const session = createCapacitySession(os.tmpdir(), { workerPath: path.resolve(__dirname, '../scripts/fixtures/capacity-stall-worker.cjs'), workerData: { busyMs: 250 } })
  t.after(() => session.dispose())
  await session.result
  assert.ok(ticks >= 5, 'main thread should continue responding')
})
test('Worker errors reject promptly, and disposal invalidates pending results', async t => {
  const root = await fixture(t, 0), absent = createCapacitySession(path.join(root, 'absent'))
  t.after(() => absent.dispose())
  await assert.rejects(absent.result, error => error.code === 'ENOENT' && /位置已不存在|磁盘已断开/.test(error.message))
  const session = createCapacitySession(root)
  session.dispose()
  await assert.rejects(session.result, /失效/)
})
test('Repeated scans fully terminate their workers and cannot reuse disposed pages', async t => {
  const root = await fixture(t, 3)
  for (let i = 0; i < 5; i++) {
    const session = createCapacitySession(root)
    const result = await session.result
    assert.equal(result.files, 3)
    await session.dispose()
    assert.equal(session.isLive(), false)
    await assert.rejects(session.getPage(root), /失效/)
  }
})
test('Completed workers close their resources before disposal returns', async t => {
  const root = await fixture(t, 0), marker = path.join(root, 'closed.marker')
  const session = createCapacitySession(root, { workerPath: path.resolve(__dirname, '../scripts/fixtures/capacity-dispose-worker.cjs'), workerData: { marker } })
  t.after(() => session.dispose())
  await session.result; await session.dispose()
  assert.equal(await fs.readFile(marker, 'utf8'), 'closed')
  assert.equal(session.isLive(), false)
})
test('Deferred explanations preserve capacity totals and mark inaccessible directories partial', async () => {
  const { virtualFs, loadScanner } = require('../scripts/fixtures/capacity-virtual-fs.cjs')
  const fixture = virtualFs({ files: 1000, denied: true })
  const result = await loadScanner(null, fixture.filesystem).scanCapacity(fixture.root, { describeRows: false })
  assert.equal(result.files, 990); assert.equal(result.bytes, 990 * 1024)
  assert.equal(result.unreadable, 1); assert.equal(result.partial, true)
  assert.ok(result.roots.every(row => row.summary === undefined))
})
