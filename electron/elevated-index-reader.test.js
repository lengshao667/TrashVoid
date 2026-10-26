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
  const internal = path.join(root, 'reader-profiles'); await fs.mkdir(internal)
  await fs.writeFile(path.join(internal, 'do-not-read.tmp'), 'internal fixture')
  const records = []
  const result = await requestElevatedRead({ root, rootIdentity: stamp(await fs.lstat(root, { bigint: true })), targets: [root], excludedRoots: [internal] }, {
    onRecord: row => records.push(row),
    launch: async (pipe, nonce) => { const socket = net.connect(pipe); await once(socket, 'connect'); await readSession(socket, nonce) }
  })
  const row = records.find(record => record.path === file)
  assert.ok(row); assert.equal(row.kind, 'file'); assert.equal(row.stat.size, 17n)
  assert.equal(await fs.readFile(file, 'utf8'), 'unchanged fixture')
  assert.equal(result.helperPid, process.pid)
  assert.ok(records.every(record => !require('./unified-index-store').inside(record.path, internal)))
  assert.equal(await fs.readFile(path.join(internal, 'do-not-read.tmp'), 'utf8'), 'internal fixture')
  await assert.rejects(requestElevatedRead({ root, targets: [internal], excludedRoots: [internal] }, { launch: () => assert.fail('excluded scope launched helper') }), /排除/)
  await assert.rejects(requestElevatedRead({ root, targets: [root], excludedRoots: [path.dirname(root)] }, { launch: () => assert.fail('invalid exclusion launched helper') }), /超出/)
  await assert.rejects(requestElevatedRead({ root, targets: [root] }, { onRecord: () => assert.fail(), launch: async () => { throw Error('cancelled') } }), /cancelled/)
})

test('A premature done frame cannot silently complete an authorized read', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'qa-reader-coverage-'))
  t.after(async () => { assert.equal(path.dirname(root), os.tmpdir()); assert.ok(path.basename(root).startsWith('qa-reader-coverage-')); await fs.rm(root, { recursive: true, force: true }) })
  await assert.rejects(requestElevatedRead({ root, targets: [root] }, {
    onRecord: () => assert.fail('no metadata was actually sent'),
    launch: async (pipe, nonce) => {
      const socket = net.connect(pipe); await once(socket, 'connect')
      socket.on('error', () => {})
      socket.write(JSON.stringify({ type: 'hello', nonce, pid: process.pid }) + '\n')
      let buffer = ''
      socket.on('data', chunk => {
        buffer += chunk
        while (buffer.includes('\n')) {
          const end = buffer.indexOf('\n'), message = JSON.parse(buffer.slice(0, end)); buffer = buffer.slice(end + 1)
          if (message.type === 'targets-end') socket.write(JSON.stringify({ type: 'done' }) + '\n')
        }
      })
    }
  }), /范围尚未全部完成/)
})

test('A cancelled request never opens an administrator launcher', async () => {
  const controller = new AbortController(); controller.abort()
  let launches = 0
  await assert.rejects(requestElevatedRead({ root: os.tmpdir(), targets: [os.tmpdir()] }, {
    signal: controller.signal, onRecord: () => assert.fail(), launch: async () => { launches++ }
  }), /停止/)
  assert.equal(launches, 0)
})

test('The reader itself rejects a target outside the explicit approved paths before inspecting it', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'qa-reader-scope-')), nonce = 'fixture-nonce'
  t.after(async () => { assert.equal(path.dirname(root), os.tmpdir()); assert.ok(path.basename(root).startsWith('qa-reader-scope-')); await fs.rm(root, { recursive: true, force: true }) })
  const allowed = path.join(root, 'allowed.tmp'), outside = path.join(root, 'private.tmp')
  await fs.writeFile(allowed, 'approved fixture'); await fs.writeFile(outside, 'not approved fixture')
  const pipe = '\\\\.\\pipe\\tv-reader-scope-test-' + require('node:crypto').randomUUID(), server = net.createServer()
  t.after(() => { server.close() })
  server.on('connection', socket => readSession(socket, nonce))
  await new Promise(resolve => server.listen(pipe, resolve))
  const socket = net.connect(pipe); await once(socket, 'connect'); t.after(() => socket.destroy())
  const lines = require('node:readline').createInterface({ input: socket, crlfDelay: Infinity })
  const replies = []
  for await (const line of lines) {
    const message = JSON.parse(line); replies.push(message)
    if (message.type === 'hello') {
      socket.write(JSON.stringify({ type: 'request', nonce, root, allowed: [allowed], coverageProtocol: 1 }) + '\n')
      socket.write(JSON.stringify({ type: 'target', path: outside }) + '\n')
      socket.write(JSON.stringify({ type: 'targets-end' }) + '\n')
    }
  }
  assert.ok(replies.some(row => row.type === 'error' && /授权范围/.test(row.message)))
  assert.ok(replies.every(row => row.type !== 'entry'))
  assert.equal(await fs.readFile(outside, 'utf8'), 'not approved fixture')
})
