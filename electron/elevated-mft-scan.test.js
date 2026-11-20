const test = require('node:test')
const assert = require('node:assert/strict')
const net = require('node:net')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { requestElevatedScan, closeElevationSession, elevationConsent } = require('./elevated-mft-scan')

// A stand-in for the elevated helper: same protocol, no UAC, so the parent-side
// session reuse, cancellation and refusal handling can be tested deterministically.
function fakeChild({ pipe, nonce }, { fail } = {}) {
  const socket = net.connect(pipe)
  socket.setEncoding('utf8')
  socket.write(JSON.stringify({ type: 'hello', nonce, pid: process.pid }) + '\n')
  let buffer = ''
  socket.on('data', chunk => {
    buffer += chunk
    let index
    while ((index = buffer.indexOf('\n')) !== -1) {
      const line = buffer.slice(0, index); buffer = buffer.slice(index + 1)
      const value = JSON.parse(line)
      if (value.type === 'dispose') { socket.end(); return }
      if (value.type === 'cancel') { socket.write(JSON.stringify({ type: 'error', id: value.id, message: '已停止', code: 'ABORT_ERR' }) + '\n'); continue }
      if (value.type !== 'scan') continue
      if (fail) { socket.write(JSON.stringify({ type: 'error', id: value.id, message: fail }) + '\n'); continue }
      socket.write(JSON.stringify({ type: 'progress', id: value.id, files: 10, directories: 2, pendingDirectories: 3 }) + '\n')
      socket.write(JSON.stringify({ type: 'done', id: value.id, state: { kind: 'TV-unified-snapshot-v1', root: value.root, files: 10, directories: 2 } }) + '\n')
    }
  })
  return socket
}

async function target(t) {
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'tv-mft-session-'))
  t.after(() => fs.rm(folder, { recursive: true, force: true }))
  return path.join(folder, 'snapshot.sqlite')
}

test('One elevated helper serves every scan in the session', async t => {
  const filename = await target(t)
  let launches = 0
  const launch = async options => { launches += 1; const fake = fakeChild(options); t.after(() => fake.destroy()); return 4321 }
  const first = await requestElevatedScan({ root: 'C:\\', filename, launch, timeoutMs: 5000 })
  const second = await requestElevatedScan({ root: 'C:\\', filename, launch, timeoutMs: 5000 })
  assert.equal(first.files, 10)
  assert.equal(second.files, 10)
  assert.equal(launches, 1)
  assert.equal(elevationConsent(), 'granted')
  closeElevationSession()
})

test('Cancelling a scan reports ABORT and keeps the helper reusable', async t => {
  const filename = await target(t)
  let launches = 0
  const launch = async options => { launches += 1; const fake = fakeChild(options); t.after(() => fake.destroy()); return 987 }
  const controller = new AbortController()
  controller.abort()
  await assert.rejects(requestElevatedScan({ root: 'C:\\', filename, launch, signal: controller.signal, timeoutMs: 5000 }), /扫描已停止/)
  const state = await requestElevatedScan({ root: 'C:\\', filename, launch, timeoutMs: 5000 })
  assert.equal(state.files, 10)
  assert.equal(launches, 1)
  closeElevationSession()
})

test('A refused prompt is remembered for the rest of the session', async t => {
  const filename = await target(t)
  closeElevationSession()
  let launches = 0
  const launch = async () => { launches += 1; throw Object.assign(Error('未获得管理员授权'), { code: 'ELEVATION_DENIED' }) }
  await assert.rejects(requestElevatedScan({ root: 'C:\\', filename, launch, timeoutMs: 5000 }), /未获得管理员授权/)
  await assert.rejects(requestElevatedScan({ root: 'C:\\', filename, launch, timeoutMs: 5000 }), /已拒绝管理员权限/)
  assert.equal(launches, 1)
  assert.equal(elevationConsent(), 'denied')
})
