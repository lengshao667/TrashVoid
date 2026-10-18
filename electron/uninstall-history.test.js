const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const path = require('node:path')
const os = require('node:os')
const { randomUUID, randomBytes, createCipheriv, createDecipheriv } = require('node:crypto')
const { createUninstallHistoryStore, validHistoryRecord, publicHistory } = require('./uninstall-history')
const { createApplicationUninstaller } = require('./application-uninstaller')

function encryptedFixture() {
  const key = randomBytes(32)
  return { isEncryptionAvailable: () => true, encryptString: value => { const iv = randomBytes(12), cipher = createCipheriv('aes-256-gcm', key, iv), body = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]); return Buffer.concat([iv, cipher.getAuthTag(), body]) },
    decryptString: value => { const cipher = createDecipheriv('aes-256-gcm', key, value.subarray(0, 12)); cipher.setAuthTag(value.subarray(12, 28)); return Buffer.concat([cipher.update(value.subarray(28)), cipher.final()]).toString('utf8') } }
}
function job() {
  const record = { id: 'app-fixture', name: 'Private App', registryKey: 'HKCU\\Uninstall\\PrivateApp', location: 'C:\\Apps\\PrivateApp', publisher: 'Example', uninstallAvailable: true, uninstallCommand: '"C:\\Apps\\PrivateApp\\uninstall.exe"' }
  return { id: randomUUID(), record, restartRequired: false, baseline: { root: record.location, tree: { files: [{ path: record.location + '\\engine.dll', bytes: 30, links: 1, stamp: ['1', '2', '30', '1', '1', '1'] }], partial: false, rootStamp: ['1', '2', '1'] }, registry: [], warnings: [] } }
}
async function storeFixture(t) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'trashvoid-uninstall-history-'))
  t.after(() => fs.rm(directory, { recursive: true, force: true }))
  const options = { directory, encryption: encryptedFixture() }
  return { directory, options, store: createUninstallHistoryStore(options) }
}
test('uninstall evidence survives restart, is encrypted and has no renderer-facing snapshots', async t => {
  const f = await storeFixture(t), value = job()
  assert.equal(await f.store.remember(value), value.id)
  const raw = await fs.readFile(path.join(f.directory, value.id + '.json'), 'utf8')
  assert.doesNotMatch(raw, /Private App|PrivateApp|engine.dll|Uninstall/)
  const reopened = createUninstallHistoryStore(f.options), record = await reopened.read(value.id)
  assert.deepEqual(record.baseline, value.baseline)
  assert.ok(validHistoryRecord(record))
  const summary = publicHistory(record)
  assert.equal(summary.name, value.record.name); assert.equal(summary.recorded, true)
  assert.ok(!('baseline' in summary)); assert.ok(!('uninstallCommand' in record.record))
})
test('missing or blocked baseline is retained as view-only evidence', async t => {
  const f = await storeFixture(t), value = job()
  value.baseline = { blocked: '未能记录原目录。' }
  await f.store.remember(value)
  const record = await f.store.read(value.id)
  assert.equal(publicHistory(record).recorded, false)
  assert.deepEqual(record.baseline.tree.files, []); assert.ok(record.baseline.tree.partial)
})
test('forged paths, duplicate snapshots, traversal and corrupted encrypted records are rejected', async t => {
  const f = await storeFixture(t), value = job()
  await f.store.remember(value)
  const record = await f.store.read(value.id)
  for (const mutate of [v => v.baseline.tree.files[0].path = 'C:\\Other\\secret.dll', v => v.baseline.tree.files = Array(4001).fill(v.baseline.tree.files[0]), v => v.restartRequired = 'no']) {
    const modified = structuredClone(record); mutate(modified); assert.equal(validHistoryRecord(modified), false)
  }
  await assert.rejects(f.store.read('../outside'), /编号/)
  const filename = path.join(f.directory, value.id + '.json'), envelope = JSON.parse(await fs.readFile(filename, 'utf8'))
  const ciphertext = Buffer.from(envelope.encrypted, 'base64'); ciphertext[30] ^= 1
  await fs.writeFile(filename, JSON.stringify({ ...envelope, encrypted: ciphertext.toString('base64') }))
  await assert.rejects(f.store.read(value.id), /损坏/)
  assert.equal((await f.store.list()).warnings.length, 1)
})

test('A complete uninstall baseline is not truncated at 4000 files', async t => {
  const f = await storeFixture(t), value = job()
  const item = value.baseline.tree.files[0]
  value.baseline.tree.files = Array.from({ length: 5001 }, (_, i) => ({ ...item, path: value.record.location + '\\engine-' + i + '.dll' }))
  await f.store.remember(value)
  const saved = await f.store.read(value.id)
  assert.equal(saved.baseline.tree.files.length, 5001)
  assert.equal(saved.baseline.tree.files.at(-1).path, value.record.location + '\\engine-5000.dll')
})

test('An oversized encrypted record is rejected before replacing an existing readable record', async t => {
  const f = await storeFixture(t), value = job()
  await f.store.remember(value)
  const filename = path.join(f.directory, value.id + '.json'), before = await fs.readFile(filename, 'utf8')
  f.options.encryption.encryptString = () => Buffer.alloc(12 * 1024 ** 2)
  await assert.rejects(f.store.remember(value), /记录过大/)
  assert.equal(await fs.readFile(filename, 'utf8'), before)
  assert.equal((await f.store.read(value.id)).id, value.id)
})
test('unavailable encryption does not save unprotected uninstall history', async () => {
  const store = createUninstallHistoryStore({ directory: 'unused', encryption: { isEncryptionAvailable: () => false } })
  await assert.rejects(store.remember(job()), /无法加密/)
})
test('only a confirmed native uninstall saves history, and status rechecks never duplicate it', async () => {
  for (const mode of ['removed', 'cancelled', 'unconfirmed']) {
    const value = job(), saved = [], records = [value.record]
    const manager = createApplicationUninstaller({ listRegisteredApps: async () => records, listWindowsAppxApps: async () => [], inspectExecutable: async () => null,
      planOptions: { exists: async () => true, systemRoot: 'C:\\Windows' }, captureResidue: async () => value.baseline,
      onRemoved: async entry => { saved.push(entry); return entry.id }, launch: async () => { if (mode !== 'cancelled') records.length = 0; return { exitCode: mode === 'removed' ? 0 : 1602 } } })
    const prepared = await manager.prepare(value.record, 7), pending = await manager.execute(prepared.token, 7)
    await new Promise(resolve => setImmediate(resolve))
    const result = await manager.status(pending.id, 7)
    assert.equal(result.state, mode); assert.equal(saved.length, mode === 'removed' ? 1 : 0)
    await manager.status(pending.id, 7, true)
    assert.equal(saved.length, mode === 'removed' ? 1 : 0)
    if (mode === 'removed') assert.equal(result.historyId, pending.id)
  }
})
test('history failure is visible without turning successful uninstall into a failure', async () => {
  const value = job(), records = [value.record]
  const manager = createApplicationUninstaller({ listRegisteredApps: async () => records, listWindowsAppxApps: async () => [], inspectExecutable: async () => null,
    planOptions: { exists: async () => true, systemRoot: 'C:\\Windows' }, onRemoved: async () => { throw Error('disk full') }, launch: async () => { records.length = 0; return { exitCode: 0 } } })
  const prepared = await manager.prepare(value.record, 7), pending = await manager.execute(prepared.token, 7)
  await new Promise(resolve => setImmediate(resolve))
  const result = await manager.status(pending.id, 7)
  assert.equal(result.state, 'removed'); assert.equal(result.historyId, null)
  assert.match(result.historyWarning, /未能保存.*本窗口/)
})
