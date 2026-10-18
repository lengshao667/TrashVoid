const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { fork } = require('node:child_process')
const { once } = require('node:events')
const { randomUUID } = require('node:crypto')
const { createFileOperationGate, acquireWindowsFileLease, FILE_MUTATION_CHANNELS } = require('./file-operation-lock')
const { runScheduledCleanup } = require('./scheduled-cleanup')

async function fixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'trashvoid-operation-lock-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  return root
}
const defer = () => { let resolve; const promise = new Promise(done => { resolve = done }); return { promise, resolve } }

test('Same-process protection is reserved before any asynchronous acquisition; failures release it', async t => {
  const root = await fixture(t), obtaining = defer()
  let released = 0
  const gate = createFileOperationGate({ directory: root, acquireLease: async () => {
    await obtaining.promise
    return { isHeld: () => true, release: async () => { released++ } }
  } })
  const first = gate.run(async () => { throw Error('fixture task failed') })
  assert.equal(gate.busy(), true)
  await assert.rejects(gate.run(() => assert.fail('second task must not start')), { code: 'TV_OPERATION_BUSY' })
  obtaining.resolve()
  await assert.rejects(first, /fixture task failed/)
  assert.equal(gate.busy(), false); assert.equal(released, 1)
  assert.equal(await gate.run(() => 42), 42); assert.equal(released, 2)
})

test('A broken protection helper fails closed but does not prevent closing an idle TV', async t => {
  const root = await fixture(t)
  const gate = createFileOperationGate({ directory: root, acquireLease: async () => ({ isHeld: () => true, release: async () => { throw Error('helper lost') } }) })
  assert.equal(await gate.run(() => 17), 17)
  assert.equal(gate.busy(), false); assert.equal(gate.healthy(), false)
  await assert.rejects(gate.run(() => assert.fail('no further mutation')), { code: 'TV_OPERATION_LOCK_UNAVAILABLE' })
})

test('Mutating channels are protected while analysis, search, cancellation and schedule-disable remain free', () => {
  for (const channel of ['cleanup','trash-inspected-file','trash-search','trash-large-file','trash-duplicates','trash-space-advice','empty-recycle-bin','restore-last-cleanup','clean-uninstall-residue','restore-uninstall-residue','apply-rule-update','rollback-rule-update']) {
    assert.ok(FILE_MUTATION_CHANNELS.has('trashvoid:' + channel), channel)
  }
  for (const channel of ['scan-drive','search-local','inspect-file','ai-set-enabled','set-schedule','cancel-scan','application-uninstall-status']) {
    assert.equal(FILE_MUTATION_CHANNELS.has('trashvoid:' + channel), false)
  }
})

test('A busy scheduled run records a skip and never scans or deletes', async () => {
  const saved = []
  const result = await runScheduledCleanup('C:', { readConfig: async () => ({ enabled: true, drive: 'C:', revision: 'current' }),
    withOperation: async () => { const error = Error('已有文件处理'); error.code = 'TV_OPERATION_BUSY'; throw error },
    scan: () => assert.fail('no scan'), clean: () => assert.fail('no deletion'), record: async entry => saved.push(entry) })
  assert.equal(result.status, 'skipped'); assert.equal(result.count, 0); assert.equal(result.bytes, 0)
  assert.equal(saved.length, 1); assert.match(saved[0].error, /已有文件处理/)
})

test('A disabled/revised schedule is rechecked after acquiring protection, before scanning', async () => {
  let config = { enabled: true, drive: 'C:', revision: 'old' }
  const result = await runScheduledCleanup('C:', { readConfig: async () => config,
    withOperation: async task => { config = { ...config, revision: 'new' }; return task() },
    scan: () => assert.fail('stale schedule must not scan'), clean: () => assert.fail('no deletion'), record: async () => {} })
  assert.equal(result.status, 'cancelled')
})

test('Windows native exclusion crosses gate instances and a release permits a later operation', { skip: process.platform !== 'win32' }, async t => {
  const root = await fixture(t), first = createFileOperationGate({ directory: root }), second = createFileOperationGate({ directory: root })
  const release = await first.acquire()
  t.after(release)
  await assert.rejects(second.run(() => assert.fail('must not overlap')), { code: 'TV_OPERATION_BUSY' })
  await release()
  assert.equal(await second.run(() => 'later run'), 'later run')
  assert.equal(await fs.readFile(path.join(root, 'file-operations.lock'), 'utf8'), '')
})

test('Unexpected helper death cannot allow a second process while the owning TV is alive', { skip: process.platform !== 'win32' }, async t => {
  const root = await fixture(t), file = path.join(root, 'file-operations.lock')
  const lease = await acquireWindowsFileLease(file)
  process.kill(lease.helperPid)
  for (let attempt = 0; lease.isHeld() && attempt < 50; attempt++) await new Promise(done => setTimeout(done, 20))
  assert.equal(lease.isHeld(), false)
  await assert.rejects(acquireWindowsFileLease(file), { code: 'TV_OPERATION_BUSY' })
  await assert.rejects(lease.release(), { code: 'TV_OPERATION_LOCK_UNAVAILABLE' })
})

test('Malformed ownership records are preserved, never treated as disposable stale state', { skip: process.platform !== 'win32' }, async t => {
  const root = await fixture(t), file = path.join(root, 'file-operations.lock')
  await fs.writeFile(file, 'fixture personal text: do not overwrite')
  await assert.rejects(acquireWindowsFileLease(file), { code: 'TV_OPERATION_LOCK_UNAVAILABLE' })
  assert.equal(await fs.readFile(file, 'utf8'), 'fixture personal text: do not overwrite')
})

test('Independent Node owners cannot overlap, and an owning process crash is recoverable', { skip: process.platform !== 'win32' }, async t => {
  const root = await fixture(t)
  const child = fork(path.resolve(__dirname, '../scripts/fixtures/operation-lock-owner.cjs'), [], {
    windowsHide: true, stdio: ['ignore', 'ignore', 'ignore', 'ipc'], env: { ...process.env, TV_OPERATION_TEST_ROOT: root }
  })
  t.after(() => { if (child.exitCode === null && child.signalCode === null) child.kill() })
  assert.equal((await once(child, 'message'))[0], 'locked')
  const gate = createFileOperationGate({ directory: root })
  await assert.rejects(gate.run(() => assert.fail('other process must not start')), { code: 'TV_OPERATION_BUSY' })
  const closed = once(child, 'close'); child.kill(); await closed
  for (let attempt = 0; ; attempt++) {
    try { assert.equal(await gate.run(() => 'recovered'), 'recovered'); break }
    catch (error) {
      if (error.code !== 'TV_OPERATION_BUSY' || attempt >= 9) throw error
      await new Promise(done => setTimeout(done, 50))
    }
  }
})

test('A reused PID with a different creation time is not mistaken for the original owner', { skip: process.platform !== 'win32' }, async t => {
  const root = await fixture(t), file = path.join(root, 'file-operations.lock')
  await fs.writeFile(file, `TrashVoid-file-operations-v1:${process.pid}:0:${randomUUID()}`)
  const lease = await acquireWindowsFileLease(file)
  await lease.release()
  assert.equal(await fs.readFile(file, 'utf8'), '')
})
