const test = require('node:test')
const assert = require('node:assert/strict')
const net = require('node:net')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { randomUUID } = require('node:crypto')
const { requestElevatedScan, requestTaskScan, registerHelper, runScannerProcess, validateSnapshotTarget, parseTaskXmlCommand, JOB_ARGUMENT, JOB_DEFAULT_ARGUMENT, closeElevationSession, elevationConsent } = require('./elevated-mft-scan')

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

test('Elevated helper rejects arbitrary file targets and only allows fresh snapshots in owned directories', async t => {
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'tv-mft-guard-'))
  t.after(() => fs.rm(folder, { recursive: true, force: true }))
  const snapshotName = `snapshot-${randomUUID()}.sqlite`
  await assert.rejects(validateSnapshotTarget(path.join(folder, 'evil.dll')), /标准快照文件/)
  await assert.rejects(validateSnapshotTarget(path.join(folder, snapshotName)))
  await fs.writeFile(path.join(folder, 'owner.json'), JSON.stringify({ kind: 'wrong-owner' }))
  await assert.rejects(validateSnapshotTarget(path.join(folder, snapshotName)), /归属无法确认/)
  await fs.writeFile(path.join(folder, 'owner.json'), JSON.stringify({ kind: 'TV-unified-index-directory-v1' }))
  const validPath = path.join(folder, snapshotName)
  assert.equal(await validateSnapshotTarget(validPath), path.resolve(validPath))
  await fs.writeFile(validPath, 'existing')
  await assert.rejects(validateSnapshotTarget(validPath), /拒绝覆盖/)
})

test('Zero-prompt task scan authenticates, consumes single-use job file, and forwards exclusions', async t => {
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'tv-mft-task-'))
  t.after(() => fs.rm(folder, { recursive: true, force: true }))
  await fs.writeFile(path.join(folder, 'owner.json'), JSON.stringify({ kind: 'TV-unified-index-directory-v1' }))
  const filename = path.join(folder, `snapshot-${randomUUID()}.sqlite`)
  const jobFile = path.join(folder, 'fast-scan-job.json')
  let captured = null
  const state = await requestTaskScan({
    root: 'C:\\',
    filename,
    jobFile,
    excludedRoots: ['C:\\Temp\\tv-records'],
    storageRoots: [{ path: 'c:\\users\\demo\\onedrive', kind: 'cloud' }],
    checkRegistered: async () => true,
    startTask: async () => {
      await runScannerProcess([JOB_ARGUMENT, jobFile], {
        build: async (root, target, options) => {
          captured = { root, target, mft: options.mft, excludedRoots: options.excludedRoots }
          options.onProgress?.({ files: 42, directories: 7, pendingDirectories: 0 })
          return { kind: 'TV-unified-snapshot-v1', root, files: 42, directories: 7, unreadable: 0 }
        }
      })
    }
  })
  assert.equal(state.files, 42)
  assert.equal(captured.mft, true)
  assert.deepEqual(captured.excludedRoots, [path.resolve('C:\\Temp\\tv-records')])
  await assert.rejects(fs.lstat(jobFile), { code: 'ENOENT' })
})

test('A failed task launch cleans up connectTimer without leaving an unhandled rejection', async t => {
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'tv-mft-fail-'))
  t.after(() => fs.rm(folder, { recursive: true, force: true }))
  const filename = path.join(folder, `snapshot-${randomUUID()}.sqlite`)
  const jobFile = path.join(folder, 'fast-scan-job.json')
  const unhandled = []
  const onUnhandled = reason => unhandled.push(reason)
  process.on('unhandledRejection', onUnhandled)
  t.after(() => process.off('unhandledRejection', onUnhandled))

  await assert.rejects(requestTaskScan({
    root: 'C:\\',
    filename,
    jobFile,
    connectTimeoutMs: 40,
    checkRegistered: async () => true,
    startTask: async () => { throw Object.assign(Error('快速扫描任务没有启动。'), { code: 'ELEVATION_UNAVAILABLE' }) }
  }), /快速扫描任务没有启动/)

  await assert.rejects(fs.lstat(jobFile), { code: 'ENOENT' })
  await new Promise(resolve => setTimeout(resolve, 120))
  assert.deepEqual(unhandled, [])
})

test('Aborting while waiting for the task helper stops immediately without waiting for timeout', async t => {
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'tv-mft-abort-'))
  t.after(() => fs.rm(folder, { recursive: true, force: true }))
  const filename = path.join(folder, `snapshot-${randomUUID()}.sqlite`)
  const jobFile = path.join(folder, 'fast-scan-job.json')
  const controller = new AbortController()
  const started = Date.now()

  await assert.rejects(requestTaskScan({
    root: 'C:\\',
    filename,
    jobFile,
    signal: controller.signal,
    connectTimeoutMs: 5000,
    checkRegistered: async () => true,
    startTask: async () => { setTimeout(() => controller.abort(), 30) }
  }), { code: 'ABORT_ERR' })

  assert.ok(Date.now() - started < 1500, 'abort must not wait for connectTimeoutMs')
  await assert.rejects(fs.lstat(jobFile), { code: 'ENOENT' })
})

test('Default runScannerProcess reads packaged Electron argv where the flag is at index 1', async t => {
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'tv-mft-packaged-argv-'))
  t.after(() => fs.rm(folder, { recursive: true, force: true }))
  const appDataDir = path.join(folder, 'trashvoid-app')
  await fs.mkdir(appDataDir, { recursive: true })
  await fs.writeFile(path.join(folder, 'owner.json'), JSON.stringify({ kind: 'TV-unified-index-directory-v1' }))
  const filename = path.join(folder, `snapshot-${randomUUID()}.sqlite`)
  const jobFile = path.join(appDataDir, 'fast-scan-job.json')
  const previousArgv = process.argv
  const previousAppData = process.env.APPDATA
  t.after(() => {
    process.argv = previousArgv
    if (previousAppData === undefined) delete process.env.APPDATA
    else process.env.APPDATA = previousAppData
  })
  process.env.APPDATA = folder
  process.argv = ['D:\\Download\\TrashVoid\\TrashVoid.exe', JOB_DEFAULT_ARGUMENT]

  const state = await requestTaskScan({
    root: 'C:\\',
    filename,
    jobFile,
    checkRegistered: async () => true,
    startTask: async () => {
      await runScannerProcess(undefined, {
        build: async root => ({ kind: 'TV-unified-snapshot-v1', root, files: 19, directories: 3, unreadable: 0 })
      })
    }
  })
  assert.equal(state.files, 19)
  await assert.rejects(fs.lstat(jobFile), { code: 'ENOENT' })
})

test('parseTaskXmlCommand detects disabled tasks and extracts quoted executable paths', () => {
  assert.deepEqual(
    parseTaskXmlCommand('<Task><Settings><Enabled>false</Enabled></Settings><Actions><Exec><Command>"D:\\TrashVoid\\TrashVoid.exe"</Command></Exec></Actions></Task>'),
    { enabled: false, command: '' }
  )
  assert.deepEqual(
    parseTaskXmlCommand('<Task><Settings><Enabled>true</Enabled></Settings><Actions><Exec><Command>"D:\\Download\\TrashVoid\\TrashVoid.exe"</Command></Exec></Actions></Task>'),
    { enabled: true, command: 'D:\\Download\\TrashVoid\\TrashVoid.exe' }
  )
})

test('Active progress heartbeats keep requestTaskScan alive past the per-stall timeoutMs', async t => {
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'tv-mft-heartbeat-'))
  t.after(() => fs.rm(folder, { recursive: true, force: true }))
  await fs.writeFile(path.join(folder, 'owner.json'), JSON.stringify({ kind: 'TV-unified-index-directory-v1' }))
  const filename = path.join(folder, `snapshot-${randomUUID()}.sqlite`)
  const jobFile = path.join(folder, 'fast-scan-job.json')
  const state = await requestTaskScan({
    root: 'C:\\',
    filename,
    jobFile,
    timeoutMs: 120,
    maxTotalMs: 2000,
    checkRegistered: async () => true,
    startTask: async () => {
      await runScannerProcess([JOB_ARGUMENT, jobFile], {
        build: async (root, _target, options) => {
          for (let i = 1; i <= 4; i++) {
            await new Promise(resolve => setTimeout(resolve, 60))
            options.onProgress?.({ files: i * 100, directories: i * 5, pendingDirectories: 4 - i })
          }
          return { kind: 'TV-unified-snapshot-v1', root, files: 400, directories: 20, unreadable: 0 }
        }
      })
    }
  })
  assert.equal(state.files, 400)
})

test('registerHelper and runScannerProcess reject invalid characters, relative paths, and non-UUID pipes or nonces', async () => {
  assert.throws(() => registerHelper({ executable: 'TrashVoid.exe' }), /绝对路径/)
  assert.throws(() => registerHelper({ executable: 'C:\\Temp\\bad"exe.exe' }), /无效字符/)
  assert.throws(() => registerHelper({ executable: 'C:\\Apps\\TrashVoid.exe', jobFile: 'relative.json' }), /绝对路径/)
  assert.throws(() => registerHelper({ executable: 'C:\\Apps\\TrashVoid.exe', jobFile: 'C:\\Temp\\bad\njob.json' }), /无效字符/)
  await assert.rejects(runScannerProcess(['--tv-mft-scan', '\\\\.\\pipe\\TrashVoid-mft-not-a-uuid', randomUUID()]), /参数无效/)
  await assert.rejects(runScannerProcess(['--tv-mft-scan', `\\\\.\\pipe\\TrashVoid-mft-${randomUUID()}`, 'short-nonce']), /参数无效/)
})
