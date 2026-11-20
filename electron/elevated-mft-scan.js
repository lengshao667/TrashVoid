// Fast volume scans read the NTFS master file table, which Windows only allows from an
// elevated process. The app never elevates itself: a scheduled task, registered once
// when the user turns this on, starts a short-lived helper per scan. That task runs at
// the highest available privileges, so scans after the one-time setup never show a UAC
// prompt, and the app itself keeps running as an ordinary user.
const net = require('node:net')
const fs = require('node:fs/promises')
const path = require('node:path')
const { randomUUID, timingSafeEqual } = require('node:crypto')
const { execFile } = require('node:child_process')

const ARGUMENT = '--tv-mft-scan'
const JOB_ARGUMENT = '--tv-mft-job'
const TASK_NAME = 'TrashVoid Fast Scan'
const PIPE_PREFIX = 'TrashVoid-mft-'
const STARTUP_MS = 120000
const MAX_LINE = 1024 * 1024
// The helper exits on its own after this long without work, so a forgotten session
// does not keep an elevated process (and its token) alive for hours.
const IDLE_MS = 10 * 60 * 1000

// The parent process remembers a refusal for the whole session; the helper only reports
// what happened so the parent can decide whether to ask again.
let consent = 'unknown'
let outcome = 'none'
let session = null
let nextJob = 1
let queue = Promise.resolve()
// Registered-task lookups spawn schtasks; remember the answer until it changes.
let registeredCache = null

function sameSecret(given, expected) {
  if (typeof given !== 'string') return false
  const left = Buffer.from(given), right = Buffer.from(expected)
  return left.length === right.length && timingSafeEqual(left, right)
}

function pipePath(id) { return `\\\\.\\pipe\\${PIPE_PREFIX}${id}` }

function childCommand(pipe, nonce, executable, appPath, development) {
  const args = [ARGUMENT, pipe, nonce]
  if (development && appPath) args.push(appPath)
  return { file: executable, args: args.map(value => `'${String(value).replace(/'/g, "''")}'`).join(' ') }
}

function launchElevated({ pipe, nonce, executable, appPath, development }) {
  const command = childCommand(pipe, nonce, executable, appPath, development)
  const script = `$p = Start-Process -FilePath '${command.file.replace(/'/g, "''")}' -ArgumentList ${command.args} -Verb RunAs -PassThru; $p.Id`
  return new Promise((resolve, reject) => {
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { windowsHide: true, timeout: STARTUP_MS },
      (error, stdout) => {
        if (error) { reject(Object.assign(Error('未获得管理员授权，已继续使用普通权限扫描。'), { code: 'ELEVATION_DENIED', cause: error })); return }
        const pid = Number(String(stdout).trim())
        resolve(Number.isSafeInteger(pid) && pid > 0 ? pid : null)
      })
  })
}

// The one-time setup the user triggers from settings: register a task that may start the
// helper with administrator rights. Windows asks for consent here, exactly once.
function registerHelper({ executable = process.execPath, jobFile }) {
  const action = `-Execute '${executable.replace(/'/g, "''")}' -Argument '${JOB_ARGUMENT} "${jobFile.replace(/'/g, "''")}"'`
  const script = [
    `$action = New-ScheduledTaskAction ${action}`,
    `$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -MultipleInstances IgnoreNew -ExecutionTimeLimit (New-TimeSpan -Minutes 30)`,
    `Register-ScheduledTask -TaskName '${TASK_NAME}' -Action $action -Settings $settings -RunLevel Highest -Force | Out-Null`,
    `$task = Get-ScheduledTask -TaskName '${TASK_NAME}'`,
    `"registered=$($task.State)"`
  ].join('; ')
  return new Promise((resolve, reject) => {
    const quoted = script.replace(/"/g, '\\"')
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `$p = Start-Process -FilePath 'powershell.exe' -ArgumentList @('-NoProfile','-NonInteractive','-Command',${JSON.stringify(quoted)}) -Verb RunAs -PassThru -Wait; exit $p.ExitCode`], { windowsHide: true, timeout: 180000 },
      error => {
        if (error) { reject(Object.assign(Error('没有获得管理员授权，快速扫描没有启用。'), { code: 'ELEVATION_DENIED', cause: error })); return }
        registeredCache = null
        resolve(true)
      })
  })
}

function helperRegistered(force = false) {
  if (registeredCache !== null && !force) return Promise.resolve(registeredCache)
  return new Promise(resolve => {
    execFile('schtasks.exe', ['/Query', '/TN', TASK_NAME], { windowsHide: true, timeout: 15000 }, error => {
      registeredCache = !error
      resolve(registeredCache)
    })
  })
}

function removeHelper() {
  return new Promise((resolve, reject) => {
    execFile('schtasks.exe', ['/Delete', '/TN', TASK_NAME, '/F'], { windowsHide: true, timeout: 15000 }, error => {
      if (error) { reject(Object.assign(Error('没能移除快速扫描任务。'), { cause: error })); return }
      registeredCache = false
      resolve(true)
    })
  })
}

function startHelperTask() {
  return new Promise((resolve, reject) => {
    execFile('schtasks.exe', ['/Run', '/TN', TASK_NAME], { windowsHide: true, timeout: 30000 }, error => {
      if (error) { reject(Object.assign(Error('快速扫描任务没有启动。'), { code: 'ELEVATION_UNAVAILABLE', cause: error })); return }
      resolve(true)
    })
  })
}

function lineReader(socket, onValue) {
  let buffer = ''
  socket.setEncoding('utf8')
  socket.on('data', chunk => {
    buffer += chunk
    if (buffer.length > MAX_LINE) { socket.destroy(Error('管理员扫描返回了过长的消息。')); return }
    let index
    while ((index = buffer.indexOf('\n')) !== -1) {
      const line = buffer.slice(0, index); buffer = buffer.slice(index + 1)
      let value
      try { value = JSON.parse(line) } catch { socket.destroy(Error('管理员扫描返回了无法识别的消息。')); return }
      onValue(value)
    }
  })
}

// One elevated helper per app session: the UAC prompt happens when it is started, and
// later scans reuse it instead of asking again.
function openSession({ executable = process.execPath, appPath, development = false, launch = launchElevated, timeoutMs = STARTUP_MS } = {}) {
  const id = randomUUID(), nonce = randomUUID(), pipe = pipePath(id)
  let socket = null, childPid = null, closed = false
  const waiters = new Map()
  const server = net.createServer()
  const ready = new Promise((resolve, reject) => {
    server.on('error', error => reject(Object.assign(Error('无法建立管理员扫描通道。'), { cause: error })))
    server.on('connection', connection => {
      if (socket) { connection.destroy(); return }
      socket = connection
      lineReader(connection, value => {
        if (!connection.authed) {
          if (value?.type !== 'hello' || !sameSecret(value.nonce, nonce)) { connection.destroy(Error('管理员扫描通道身份校验失败。')); return }
          connection.authed = true
          resolve()
          return
        }
        const job = waiters.get(value?.id ?? 0)
        if (!job) return
        if (value.type === 'progress') { try { job.onProgress(value) } catch {} return }
        waiters.delete(value?.id ?? 0)
        if (value.type === 'done') job.resolve(value.state)
        else if (value.type === 'error') job.reject(Object.assign(Error(String(value.message || '管理员扫描失败。')), { code: value.code }))
      })
      connection.on('error', error => { if (!closed) failAll(Object.assign(Error('管理员扫描通道中断。'), { cause: error })) })
      connection.on('close', () => { if (!closed) failAll(Error('管理员扫描通道已关闭。')) })
    })
  })
  function failAll(error) {
    closed = true
    session = null
    for (const job of waiters.values()) job.reject(error)
    waiters.clear()
    try { server.close() } catch {}
  }
  const deadline = setTimeout(() => { if (!socket?.authed) { failAll(Error('管理员扫描没有在预期时间内开始。')); close() } }, timeoutMs)
  function close() {
    closed = true
    session = null
    clearTimeout(deadline)
    try { socket?.write(JSON.stringify({ type: 'dispose' }) + '\n') } catch {}
    try { socket?.end() } catch {}
    setTimeout(() => { if (socket) socket.destroy(); if (childPid) { try { process.kill(childPid) } catch {} } }, 500).unref()
    try { server.close() } catch {}
  }
  const opened = (async () => {
    await new Promise((resolve, reject) => { server.once('error', reject); server.listen(pipe, () => resolve()) })
    try { childPid = await launch({ pipe, nonce, executable, appPath, development }) } catch (error) { if (error.code === 'ELEVATION_DENIED') { consent = 'denied'; outcome = 'denied' } failAll(error); throw error }
    consent = 'granted'; outcome = 'granted'
    await ready
    clearTimeout(deadline)
    return { send: value => socket.write(JSON.stringify(value) + '\n'), close, get closed() { return closed }, waiters, after: (jobId, job) => waiters.set(jobId, job) }
  })()
  const created = { opened, close, get pid() { return childPid } }
  session = created
  return created
}

async function runJob(piece, { root, filename, onProgress = () => {}, signal }) {
  if (piece.closed) throw Object.assign(Error('管理员扫描通道已关闭。'), { code: 'ELEVATION_CLOSED' })
  const id = nextJob++
  return new Promise((resolve, reject) => {
    const job = { onProgress, resolve, reject }
    piece.after(id, job)
    const abort = () => {
      try { piece.send({ type: 'cancel', id }) } catch {}
      reject(Object.assign(Error('扫描已停止，原记录保持不变。'), { code: 'ABORT_ERR' }))
    }
    if (signal?.aborted) { abort(); return }
    signal?.addEventListener('abort', abort, { once: true })
    const done = value => { signal?.removeEventListener?.('abort', abort); resolve(value) }
    const failed = error => { signal?.removeEventListener?.('abort', abort); reject(error) }
    job.resolve = state => done(state)
    job.reject = failed
    try { piece.send({ type: 'scan', id, root, filename }) }
    catch (error) { failed(Object.assign(Error('管理员扫描通道不可用。'), { cause: error })) }
  })
}

// Parent side: reuse the session, queue one scan at a time.
async function requestElevatedScan({ root, filename, onProgress = () => {}, signal, executable = process.execPath, appPath, development = false, timeoutMs = STARTUP_MS, launch = launchElevated }) {
  if (consent === 'denied') throw Object.assign(Error('本次运行已拒绝管理员权限，继续使用普通权限扫描。'), { code: 'ELEVATION_DENIED' })
  const task = queue.then(async () => {
    const piece = session ?? openSession({ executable, appPath, development, timeoutMs, launch })
    let opened
    try { opened = await piece.opened } catch (error) { piece.close(); throw error }
    if (piece.closed) throw Object.assign(Error('管理员扫描通道已关闭。'), { code: 'ELEVATION_CLOSED' })
    if (signal?.aborted) throw Object.assign(Error('扫描已停止，原记录保持不变。'), { code: 'ABORT_ERR' })
    return runJob(opened, { root, filename, onProgress, signal })
  })
  queue = task.catch(() => {})
  return task
}

// Zero-prompt path: the registered task starts a helper that reads its job from a file,
// so no UAC appears during a scan. Falls back to the prompt path only if allowed.
async function requestTaskScan({ root, filename, jobFile, onProgress = () => {}, signal, timeoutMs = STARTUP_MS }) {
  if (!await helperRegistered()) throw Object.assign(Error('快速扫描还没有启用。'), { code: 'ELEVATION_UNAVAILABLE' })
  const id = randomUUID(), nonce = randomUUID(), pipe = pipePath(id)
  const payload = { pipe, nonce, root, filename, pid: process.pid }
  const temporary = jobFile + '.' + randomUUID() + '.new'
  await fs.mkdir(path.dirname(jobFile), { recursive: true })
  await fs.writeFile(temporary, JSON.stringify(payload), { flag: 'wx', mode: 0o600 })
  await fs.rename(temporary, jobFile)
  const server = net.createServer()
  const connection = new Promise((resolve, reject) => {
    server.on('error', error => reject(Object.assign(Error('无法建立快速扫描通道。'), { cause: error })))
    server.on('connection', socket => {
      lineReader(socket, value => {
        if (!socket.authed) {
          if (value?.type !== 'hello' || !sameSecret(value.nonce, nonce)) { socket.destroy(Error('快速扫描通道身份校验失败。')); return }
          socket.authed = true
          socket.write(JSON.stringify({ type: 'start', root, filename }) + '\n')
          resolve(socket)
          return
        }
        if (value?.type === 'progress') { try { onProgress(value) } catch {} return }
        if (value?.type === 'done') { socket.done = true; socket.state = value.state; socket.end(); return }
        if (value?.type === 'error') { socket.done = true; socket.failure = Object.assign(Error(String(value.message || '快速扫描失败。')), { code: value.code }); socket.end() }
      })
    })
  })
  let socket = null
  const abort = () => { if (socket) socket.destroy(); server.close() }
  try {
    await new Promise((resolve, reject) => { server.once('error', reject); server.listen(pipe, () => resolve()) })
    await startHelperTask()
    if (signal?.aborted) throw Object.assign(Error('扫描已停止，原记录保持不变。'), { code: 'ABORT_ERR' })
    signal?.addEventListener('abort', abort, { once: true })
    socket = await connection
    return await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(Error('快速扫描没有在预期时间内结束。')), timeoutMs)
      socket.on('close', () => {
        clearTimeout(timer)
        if (socket.state) resolve(socket.state)
        else reject(socket.failure || Object.assign(Error('快速扫描通道已关闭。'), { code: 'ELEVATION_CLOSED' }))
      })
    })
  } finally {
    signal?.removeEventListener?.('abort', abort)
    try { if (socket) socket.destroy() } catch {}
    try { server.close() } catch {}
  }
}

// Child side: connect back, run the requested scans, exit when idle or told to.
async function serveScanner({ pipe, nonce, appPath, connect = net.connect }) {
  if (appPath) process.chdir(appPath)
  const socket = connect(pipe)
  const { buildIndex } = require('./unified-index-scan')
  const send = value => { try { socket.write(JSON.stringify(value) + '\n') } catch {} }
  let cancelled = null, idleTimer = null
  const armIdle = () => { clearTimeout(idleTimer); idleTimer = setTimeout(() => { socket.end(); process.exit(0) }, IDLE_MS); idleTimer.unref() }
  socket.write(JSON.stringify({ type: 'hello', nonce, pid: process.pid }) + '\n')
  socket.setEncoding('utf8')
  let buffer = ''
  socket.on('close', () => process.exit(0))
  socket.on('error', () => process.exit(0))
  socket.on('data', async chunk => {
    buffer += chunk
    if (buffer.length > 64 * 1024) { socket.destroy(); return }
    let newline
    while ((newline = buffer.indexOf('\n')) !== -1) {
      const line = buffer.slice(0, newline); buffer = buffer.slice(newline + 1)
      let value
      try { value = JSON.parse(line) } catch { socket.destroy(); return }
      if (value?.type === 'dispose') { socket.end(); return }
      if (value?.type === 'cancel') { if (cancelled && cancelled.id === value.id) cancelled.flag.aborted = true; continue }
      if (value?.type !== 'scan') { socket.destroy(); return }
      const root = String(value.root || ''), filename = String(value.filename || ''), id = value.id
      if (root.length !== 3 || root[1] !== ':' || !path.isAbsolute(filename)) { send({ type: 'error', id, message: '管理员扫描范围无效。' }); continue }
      const flag = { aborted: false }
      cancelled = { id, flag }
      armIdle()
      try {
        const state = await buildIndex(root, filename, {
          mft: true,
          signal: { get aborted() { return flag.aborted } },
          onProgress: progress => send({ type: 'progress', id, files: progress.files, directories: progress.directories, pendingDirectories: progress.pendingDirectories })
        })
        send({ type: 'done', id, state })
      } catch (error) {
        send({ type: 'error', id, message: String(error?.message || error), code: error?.code })
      } finally { cancelled = null; armIdle() }
    }
  })
}

// Entry point used by both transports: either a pipe/nonce on the command line, or a job
// file written by the app for the scheduled task.
async function runScannerProcess(argv = process.argv.slice(2), { connect = net.connect } = {}) {
  const jobIndex = argv.indexOf(JOB_ARGUMENT)
  if (jobIndex !== -1) {
    const jobFile = argv[jobIndex + 1]
    if (typeof jobFile !== 'string' || !path.isAbsolute(jobFile)) throw Error('快速扫描缺少任务文件。')
    const raw = await fs.readFile(jobFile, 'utf8')
    const job = JSON.parse(raw)
    if (typeof job.pipe !== 'string' || !job.pipe.startsWith('\\\\.\\pipe\\' + PIPE_PREFIX) || typeof job.nonce !== 'string') throw Error('快速扫描任务无效。')
    return serveScanner({ pipe: job.pipe, nonce: job.nonce, connect })
  }
  const index = argv.indexOf(ARGUMENT)
  if (index === -1) throw Error('管理员扫描缺少参数。')
  const pipe = argv[index + 1], nonce = argv[index + 2], appPath = argv[index + 3]
  if (typeof pipe !== 'string' || !pipe.startsWith('\\\\.\\pipe\\' + PIPE_PREFIX) || typeof nonce !== 'string') throw Error('管理员扫描参数无效。')
  return serveScanner({ pipe, nonce, appPath, connect })
}

module.exports = {
  ARGUMENT, JOB_ARGUMENT, TASK_NAME, pipePath, requestElevatedScan, requestTaskScan, registerHelper,
  helperRegistered, removeHelper, runScannerProcess, elevationOutcome: () => outcome, elevationConsent: () => consent,
  closeElevationSession: () => { session?.close(); session = null }
}
