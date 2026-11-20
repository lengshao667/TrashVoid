const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const Module = require('node:module')
const { EventEmitter } = require('node:events')
const { Worker } = require('node:worker_threads')
const { execFileSync } = require('node:child_process')
const { prepareNativeIndex, scanNativeIndex, supportedHost } = require('./native-index-scan')
const { indexReader } = require('./unified-index-store')

function stopVerifiedFixture(pid, signature) {
  const script = "$p=Get-CimInstance Win32_Process -Filter ('ProcessId = ' + $env:TV_LAB_PID); if($p -and $p.ParentProcessId -eq [int]$env:TV_LAB_PARENT -and $p.CommandLine.Contains($env:TV_LAB_SIGNATURE)) {'MATCH'}"
  const powershell = path.join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe')
  const result = execFileSync(powershell, ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')],
    { windowsHide: true, encoding: 'utf8', env: { ...process.env, TV_LAB_PID: String(pid), TV_LAB_PARENT: String(process.pid), TV_LAB_SIGNATURE: signature } })
  if (result.trim() === 'MATCH') { try { process.kill(pid) } catch (error) { if (error.code !== 'ESRCH') throw error } }
}

test('Terminating the scan worker does not leave its prepared helper running', { skip: !supportedHost(), timeout: 20000 }, async t => {
  const worker = new Worker(path.join(__dirname, '../scripts/fixtures/native-prewarm-orphan-worker.cjs'))
  let pid, signature, terminated = false
  const alive = () => { try { process.kill(pid, 0); return true } catch (error) { if (error.code === 'ESRCH') return false; throw error } }
  try {
    await new Promise((resolve, reject) => {
      worker.on('error', reject)
      worker.on('message', value => { if (value.pid) { pid = value.pid; signature = value.signature }; if (value.error) reject(Error(value.error)); if (value.ready) resolve() })
    })
    assert.ok(Number.isSafeInteger(pid) && pid > 0 && signature)
    const started = performance.now()
    await worker.terminate(); terminated = true
    let stillRunning = alive(); const aliveAtWorkerExit = stillRunning
    for (let i = 0; i < 100 && stillRunning; i++) { await new Promise(resolve => setTimeout(resolve, 50)); stillRunning = alive() }
    assert.equal(stillRunning, false, 'prepared helper remains alive after its worker exits')
    t.diagnostic(JSON.stringify({ helperAliveAtWorkerExit: aliveAtWorkerExit, helperExitMs: Math.round(performance.now() - started) }))
  } finally {
    if (!terminated) await worker.terminate()
    if (pid && alive()) stopVerifiedFixture(pid, signature)
  }
})

test('Cancellation stops a prepared helper before the worker needs forced termination', { skip: !supportedHost(), timeout: 20000 }, async t => {
  const cancellation = new SharedArrayBuffer(4), worker = new Worker(path.join(__dirname, '../scripts/fixtures/native-prewarm-orphan-worker.cjs'), { workerData: { cancellation } })
  let pid, signature
  const alive = () => { try { process.kill(pid, 0); return true } catch (error) { if (error.code === 'ESRCH') return false; throw error } }
  try {
    await new Promise((resolve, reject) => {
      worker.on('error', reject)
      worker.on('message', value => { if (value.pid) { pid = value.pid; signature = value.signature }; if (value.error) reject(Error(value.error)); if (value.ready) resolve() })
    })
    assert.ok(Number.isSafeInteger(pid) && pid > 0 && signature)
    const started = performance.now(); Atomics.store(new Int32Array(cancellation), 0, 1)
    let stillRunning = alive()
    for (let i = 0; i < 36 && stillRunning; i++) { await new Promise(resolve => setTimeout(resolve, 50)); stillRunning = alive() }
    assert.equal(stillRunning, false, 'cancellation must stop the helper before the two-second worker cutoff')
    t.diagnostic(JSON.stringify({ helperExitMs: Math.round(performance.now() - started) }))
  } finally {
    await worker.terminate()
    if (pid && alive()) stopVerifiedFixture(pid, signature)
  }
})

async function scopedWith(probe, preparation, scan) {
  const filename = path.join(__dirname, 'scoped-index-scan.js'), instance = new Module(filename, module), original = Module.createRequire(filename)
  instance.filename = filename; instance.paths = Module._nodeModulePaths(__dirname)
  const overrides = { './file-storage-state': { ...original('./file-storage-state'), inspectStoragePath: probe },
    './native-index-scan': { prepareNativeIndex: preparation }, './unified-index-scan': { buildIndex: scan } }
  instance.require = id => Object.hasOwn(overrides, id) ? overrides[id] : original(id)
  instance._compile(await fs.readFile(filename, 'utf8'), filename); return instance.exports.buildScopedIndex
}

test('Denied scope never reaches the prepared scanner and waits for helper cleanup', async t => {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'tv-prewarm-denied-')), root = path.join(base, 'data')
  t.after(async () => { assert.equal(path.dirname(base), os.tmpdir()); assert.ok(path.basename(base).startsWith('tv-prewarm-denied-')); await fs.rm(base, { recursive: true, force: true }) })
  await fs.mkdir(root)
  let stopped = false
  const build = await scopedWith(async () => ({ allowed: false, message: 'isolated denial', code: 'EACCES' }),
    async () => ({ dispose: async () => { await new Promise(resolve => setTimeout(resolve, 20)); stopped = true } }), () => assert.fail('denied target reached scanner'))
  await assert.rejects(build(root, path.join(base, 'index.sqlite'), { scopes: [root] }), /isolated denial/)
  assert.equal(stopped, true)
})

test('Cancellation during the scope check retires preparation before returning', async t => {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'tv-prewarm-cancel-')), root = path.join(base, 'data')
  t.after(async () => { assert.equal(path.dirname(base), os.tmpdir()); assert.ok(path.basename(base).startsWith('tv-prewarm-cancel-')); await fs.rm(base, { recursive: true, force: true }) })
  await fs.mkdir(root)
  const entered = Promise.withResolvers(), release = Promise.withResolvers(), controller = new AbortController()
  let stopped = false
  const build = await scopedWith(async () => { entered.resolve(); await release.promise; return { allowed: true } },
    async () => ({ dispose: async () => { await new Promise(resolve => setTimeout(resolve, 20)); stopped = true } }), () => assert.fail('cancelled target reached scanner'))
  const pending = build(root, path.join(base, 'index.sqlite'), { scopes: [root], signal: controller.signal })
  const rejected = assert.rejects(pending, { code: 'ABORT_ERR' })
  await entered.promise; controller.abort(); release.resolve(); await rejected
  assert.equal(stopped, true)
})

test('Cancelling a multi-scope scan closes both the current and next prepared helper', async t => {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'tv-prewarm-multiple-')), root = path.join(base, 'data')
  t.after(async () => { assert.equal(path.dirname(base), os.tmpdir()); assert.ok(path.basename(base).startsWith('tv-prewarm-multiple-')); await fs.rm(base, { recursive: true, force: true }) })
  const first = path.join(root, 'first'), second = path.join(root, 'second')
  await fs.mkdir(first, { recursive: true }); await fs.mkdir(second)
  const controller = new AbortController(), stopped = []; let created = 0, scans = 0
  const build = await scopedWith(async () => ({ allowed: true }), async () => {
    const id = ++created
    return { id, dispose: async () => { await new Promise(resolve => setTimeout(resolve, 10)); stopped.push(id) } }
  }, async (_target, _filename, options) => {
    scans++; assert.equal(options.preparedNative.id, 1); assert.equal(created, 2)
    controller.abort()
    return { linksSkipped: 0, linksDerived: false }
  })
  await assert.rejects(build(root, path.join(base, 'index.sqlite'), { scopes: [first, second], signal: controller.signal }), { code: 'ABORT_ERR' })
  assert.equal(scans, 1); assert.deepEqual(stopped.sort(), [1, 2])
})

test('Multi-scope prewarming handles a file between folders without losing or leaking helpers', async t => {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'tv-prewarm-mixed-')), root = path.join(base, 'data')
  t.after(async () => { assert.equal(path.dirname(base), os.tmpdir()); assert.ok(path.basename(base).startsWith('tv-prewarm-mixed-')); await fs.rm(base, { recursive: true, force: true }) })
  const first = path.join(root, 'aaa'), middle = path.join(root, 'bbb'), last = path.join(root, 'ccc')
  await fs.mkdir(first, { recursive: true }); await fs.writeFile(middle, 'fixture'); await fs.mkdir(last)
  const stopped = [], used = []; let created = 0
  const build = await scopedWith(async () => ({ allowed: true }), async () => {
    const id = ++created
    return { id, dispose: async () => { stopped.push(id) } }
  }, async (_target, _filename, options) => {
    used.push(options.preparedNative.id)
    return { linksSkipped: 0, linksDerived: false }
  })
  const state = await build(root, path.join(base, 'index.sqlite'), { scopes: [first, middle, last] })
  assert.equal(state.files, 1); assert.deepEqual(used, [1, 3]); assert.deepEqual(stopped.sort(), [1, 2, 3])
})

test('Cancelling a multi-scope scan waits for both real prepared helper processes to close', { skip: !supportedHost(), timeout: 20000 }, async t => {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'tv-prewarm-processes-')), root = path.join(base, 'data')
  t.after(async () => { assert.equal(path.dirname(base), os.tmpdir()); assert.ok(path.basename(base).startsWith('tv-prewarm-processes-')); await fs.rm(base, { recursive: true, force: true }) })
  const first = path.join(root, 'first'), second = path.join(root, 'second')
  await fs.mkdir(first, { recursive: true }); await fs.mkdir(second)
  const nativeFile = path.join(__dirname, 'native-index-scan.js'), instance = new Module(nativeFile, module), original = Module.createRequire(nativeFile)
  const children = [], closed = new Set(), nativeChildProcess = original('node:child_process')
  instance.filename = nativeFile; instance.paths = Module._nodeModulePaths(__dirname)
  instance.require = id => id === 'node:child_process' ? { ...nativeChildProcess, spawn: (...args) => {
    const child = nativeChildProcess.spawn(...args); children.push(child); child.once('close', () => closed.add(child.pid)); return child
  } } : original(id)
  instance._compile(await fs.readFile(nativeFile, 'utf8'), nativeFile)
  const entered = Promise.withResolvers(), release = Promise.withResolvers(), controller = new AbortController()
  const build = await scopedWith(async () => ({ allowed: true }), instance.exports.prepareNativeIndex, async () => {
    try {
      for (let i = 0; i < 200 && children.length < 2; i++) await new Promise(resolve => setTimeout(resolve, 10))
      assert.equal(children.length, 2); entered.resolve(); await release.promise
      return { linksSkipped: 0, linksDerived: false }
    } catch (error) { entered.reject(error); throw error }
  })
  const task = build(root, path.join(base, 'index.sqlite'), { scopes: [first, second], signal: controller.signal })
  const rejected = assert.rejects(task, { code: 'ABORT_ERR' })
  await entered.promise; controller.abort(); release.resolve(); await rejected
  assert.equal(children.length, 2); assert.ok(children.every(child => closed.has(child.pid)))
})

test('Preparation sends no target and disposal waits for the unclaimed helper to close', { skip: !supportedHost() }, async () => {
  const filename = path.join(__dirname, 'native-index-scan.js'), source = await fs.readFile(filename, 'utf8')
  const instance = new Module(filename, module), original = Module.createRequire(filename), child = new EventEmitter(), input = new EventEmitter()
  const writes = []; let ended = 0, killed = 0
  input.write = value => { writes.push(value); return true }; input.end = () => { ended++ }
  child.stdin = input; child.kill = () => { killed++; setImmediate(() => child.emit('close', null)); return true }
  instance.filename = filename; instance.paths = Module._nodeModulePaths(__dirname)
  instance.require = id => id === 'node:child_process' ? { ...original(id), spawn: () => child } : original(id)
  instance._compile(source, filename)
  const prepared = await instance.exports.prepareNativeIndex()
  assert.equal(writes.length, 1)
  const [sourceLine, assemblyLine] = writes[0].split('\n')
  assert.equal(Buffer.from(sourceLine, 'base64').toString('utf8'), await fs.readFile(path.join(__dirname, 'native-index-reader.cs'), 'utf8'))
  assert.ok(assemblyLine)
  let finished = false
  const stop = prepared.dispose().then(() => { finished = true })
  assert.equal(finished, false); assert.equal(prepared.take(), null)
  await stop; await prepared.dispose()
  assert.equal(ended, 1); assert.equal(killed, 1)
  input.write = () => { throw Error('simulated pipe failure') }
  await assert.rejects(instance.exports.prepareNativeIndex(), /simulated pipe failure/)
  assert.equal(ended, 2); assert.equal(killed, 2)
})

test('An early failed prepared helper falls back to a fresh native process', { skip: !supportedHost() }, async t => {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'tv-prewarm-fallback-')), root = path.join(base, 'data')
  t.after(async () => { assert.equal(path.dirname(base), os.tmpdir()); assert.ok(path.basename(base).startsWith('tv-prewarm-fallback-')); await fs.rm(base, { recursive: true, force: true }) })
  await fs.mkdir(root); await fs.writeFile(path.join(root, 'fixture.tmp'), 'sample')
  const filename = path.join(__dirname, 'native-index-scan.js'), instance = new Module(filename, module), original = Module.createRequire(filename)
  const child = new EventEmitter(), input = new EventEmitter(); let launches = 0
  input.write = () => { queueMicrotask(() => { child.emit('exit', 1); child.emit('close', 1) }); return true }; input.end = () => {}
  child.stdin = input; child.kill = () => true
  instance.filename = filename; instance.paths = Module._nodeModulePaths(__dirname)
  instance.require = id => id === 'node:child_process' ? { ...original(id), spawn: (...args) => ++launches === 1 ? child : original(id).spawn(...args) } : original(id)
  instance._compile(await fs.readFile(filename, 'utf8'), filename)
  const prepared = await instance.exports.prepareNativeIndex()
  await new Promise(resolve => setImmediate(resolve))
  const state = await instance.exports.scanNativeIndex(root, path.join(base, 'fallback.sqlite'), { initial: await fs.lstat(root, { bigint: true }), preparedNative: prepared })
  assert.equal(launches, 2); assert.equal(state.files, 1); assert.equal(state.partial, false)
  await prepared.dispose()
})

test('Prepared native scan preserves records and cancellation before use retires the helper', { skip: !supportedHost() }, async t => {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'tv-prewarm-test-')), root = path.join(base, 'data')
  t.after(async () => { assert.equal(path.dirname(base), os.tmpdir()); assert.ok(path.basename(base).startsWith('tv-prewarm-test-')); await fs.rm(base, { recursive: true, force: true }) })
  await fs.mkdir(root); await fs.writeFile(path.join(root, 'fixture.tmp'), 'sample')
  const initial = await fs.lstat(root, { bigint: true }), first = path.join(base, 'first.sqlite'), second = path.join(base, 'second.sqlite')
  await scanNativeIndex(root, first, { initial })
  const prepared = await prepareNativeIndex()
  try { await scanNativeIndex(root, second, { initial, preparedNative: prepared }) } finally { await prepared.dispose() }
  const rows = filename => { const reader = indexReader(filename); try { return [...reader.files()].map(({ id, ...row }) => row) } finally { reader.close() } }
  assert.deepEqual(rows(second), rows(first))
  const unused = await prepareNativeIndex(), controller = new AbortController(); controller.abort()
  try { await assert.rejects(scanNativeIndex(root, path.join(base, 'cancel.sqlite'), { initial, signal: controller.signal, preparedNative: unused }), { code: 'ABORT_ERR' }) }
  finally { await unused.dispose() }
  assert.equal(unused.take(), null)
  await assert.rejects(fs.access(path.join(base, 'cancel.sqlite')), { code: 'ENOENT' })
  await assert.rejects(scanNativeIndex(root, path.join(base, 'fake.sqlite'), { initial, preparedNative: {} }), /准备状态无效/)
})

test('Prepared scoped scan retains cloud and junction protection', { skip: !supportedHost() }, async t => {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'tv-prewarm-protected-')), root = path.join(base, 'data'), cloud = path.join(root, 'cloud'), link = path.join(root, 'linked')
  t.after(async () => { assert.equal(path.dirname(base), os.tmpdir()); assert.ok(path.basename(base).startsWith('tv-prewarm-protected-')); await fs.rm(base, { recursive: true, force: true }) })
  await fs.mkdir(cloud, { recursive: true }); await fs.writeFile(path.join(cloud, 'keep.tmp'), 'private')
  await fs.symlink(cloud, link, 'junction'); await fs.writeFile(path.join(root, 'normal.tmp'), 'normal')
  const { setStorageRoots, storageRoots } = require('./cloud-storage'), previous = storageRoots()
  setStorageRoots([{ kind: 'cloud', path: cloud }]); t.after(() => setStorageRoots(previous))
  const filename = path.join(base, 'scoped.sqlite'), { buildScopedIndex } = require('./scoped-index-scan')
  const state = await buildScopedIndex(root, filename, { scopes: [root] })
  const reader = indexReader(filename)
  try {
    assert.deepEqual([...reader.files()].map(row => path.basename(row.path)), ['normal.tmp'])
    assert.equal(state.files, 1); assert.equal(state.partial, true); assert.ok(state.linksSkipped >= 1)
  } finally { reader.close() }
  assert.equal(await fs.readFile(path.join(cloud, 'keep.tmp'), 'utf8'), 'private')
})
