const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const net = require('node:net')
const { once } = require('node:events')
const { validateTarget, encodeStat, decodeStat, readSession, requestElevatedRead } = require('./elevated-index-reader')
const { stamp } = require('./unified-index-store')

test('Elevated-reader protocol rejects out-of-scope locations and malformed exact metadata', () => {
  const root = path.resolve('C:/Fixture'), allowed = path.join(root, 'denied')
  assert.equal(validateTarget(path.join(allowed, 'a.tmp'), root, [allowed]), path.join(allowed, 'a.tmp'))
  assert.throws(() => validateTarget(path.join(root, 'not-authorized.tmp'), root, [allowed]), /超出/)
  assert.throws(() => validateTarget(path.resolve(root, '..', 'outside'), root), /超出/)
  assert.throws(() => decodeStat({}, 'file'), /无效/)
  const values = { size: 100n, dev: 1n, ino: 18446744073709551610n, nlink: 1n, mtimeNs: 1792070000123456700n, ctimeNs: 1792070000123456800n, birthtimeNs: -11644473600000000000n }
  assert.equal(decodeStat(encodeStat(values), 'file').ino, values.ino)
})

test('Read-only helper streams real temporary metadata without writing or deleting the sample', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'tv-elevated-reader-test-'))
  t.after(async () => { assert.equal(path.dirname(root), os.tmpdir()); assert.ok(path.basename(root).startsWith('tv-elevated-reader-test-')); await fs.rm(root, { recursive: true, force: true }) })
  const file = path.join(root, '中文样本.tmp'); await fs.writeFile(file, 'unchanged fixture')
  const records = []
  await requestElevatedRead({ root, rootIdentity: stamp(await fs.lstat(root, { bigint: true })), targets: [root] }, {
    onRecord: row => records.push(row),
    launch: async (pipe, nonce) => { const socket = net.connect(pipe); await once(socket, 'connect'); await readSession(socket, nonce) }
  })
  const row = records.find(record => record.path === file)
  assert.ok(row); assert.equal(row.kind, 'file'); assert.equal(row.stat.size, 17n)
  assert.equal(await fs.readFile(file, 'utf8'), 'unchanged fixture')
  await assert.rejects(requestElevatedRead({ root, targets: [root] }, { onRecord: () => assert.fail(), launch: async () => { throw Error('cancelled') } }), /cancelled/)
})
