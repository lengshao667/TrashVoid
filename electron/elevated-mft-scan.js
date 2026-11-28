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
const JOB_DEFAULT_ARGUMENT = '--tv-mft-job-default'
const TASK_NAME = 'TrashVoid Fast Scan'
const PIPE_PREFIX = 'TrashVoid-mft-'
const JOB_FILENAME = 'fast-scan-job.json'
const SNAPSHOT_NAME = /^snapshot-[a-f0-9-]{36}\.sqlite$/
const PIPE_PATTERN = /^\\\\\.\\pipe\\TrashVoid-mft-[a-f0-9-]{36}$/
const NONCE_PATTERN = /^[a-f0-9-]{36}$/
const DRIVE_ROOT = /^[a-z]:\\$/i
const STARTUP_MS = 120000
const MAX_SCAN_MS = 25 * 60 * 1000
const MAX_LINE = 1024 * 1024
// The helper exits on its own after this long without work, so a forgotten session
// does not keep an elevated process (and its token) alive for hours.
const IDLE_MS = 10 * 60 * 1000

function systemRootDir() { return process.env.SystemRoot || 'C:\\Windows' }
function powershellExe() { return path.join(systemRootDir(), 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe') }
function schtasksExe() { return path.join(systemRootDir(), 'System32', 'schtasks.exe') }
function powershellEnv() {
  return { ...process.env, PSModulePath: path.join(systemRootDir(), 'System32', 'WindowsPowerShell', 'v1.0', 'Modules') }
}
function encodePowerShell(script) { return Buffer.from(script, 'utf16le').toString('base64') }
function quotePowerShell(value) { return `'${String(value).replace(/'/g, "''")}'` }
function assertSafeArgValue(value, label) {
  if (typeof value !== 'string' || !value || /["\r\n\0]/.test(value)) throw Error(`${label}包含无效字符。`)
}

function defaultJobFile(userDataDir) {
  const base = userDataDir || path.join(process.env.APPDATA || '', 'trashvoid-app')
  return path.join(base, JOB_FILENAME)
}

async function assertPlainDirectoryChain(directory) {
  if (typeof directory !== 'string' || !path.isAbsolute(directory) || directory.includes('\0') || path.dirname(directory) === directory) {
    throw Error('目标目录路径无效。')
  }
  let current = path.resolve(directory)
  while (true) {
    const stat = await fs.lstat(current)
    if (!stat.isDirectory() || stat.isSymbolicLink()) throw Error('目标目录包含链接或不是普通目录。')
    const parent = path.dirname(current)
    if (parent === current) break
    current = parent
  }
}

// The elevated helper may only write a fresh snapshot inside a TrashVoid-owned index
// directory (verified via owner.json with zero symlinks along the chain). It can never
// overwrite an existing file or write anywhere else on disk.
async function validateSnapshotTarget(filename) {
  if (typeof filename !== 'string' || !path.isAbsolute(filename) || filename.includes('\0')) throw Error('管理员扫描目标路径无效。')
  const resolved = path.resolve(filename)
  if (!SNAPSHOT_NAME.test(path.basename(resolved))) throw Error('管理员扫描只能写入标准快照文件。')
  const directory = path.dirname(resolved)
  await assertPlainDirectoryChain(directory)
  const marker = path.join(directory, 'owner.json')
  const markerStat = await fs.lstat(marker)
  if (!markerStat.isFile() || markerStat.isSymbolicLink() || markerStat.nlink !== 1 || markerStat.size > 2048) throw Error('目标目录归属无法确认。')
  const owner = JSON.parse(await fs.readFile(marker, 'utf8'))
  if (owner?.kind !== 'TV-unified-index-directory-v1') throw Error('目标目录归属无法确认。')
  try {
    await fs.lstat(resolved)
    throw Error('目标快照文件已存在，管理员扫描拒绝覆盖。')
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
  }
  return resolved
}

async function readAndConsumeJobFile(jobFile) {
  if (typeof jobFile !== 'string' || !path.isAbsolute(jobFile) || jobFile.includes('\0')) throw Error('快速扫描缺少任务文件。')
  const resolved = path.resolve(jobFile)
  if (path.basename(resolved).toLowerCase() !== JOB_FILENAME) throw Error('快速扫描任务文件名称无效。')
  await assertPlainDirectoryChain(path.dirname(resolved))
  const stat = await fs.lstat(resolved)
  if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1 || stat.size > 16384) throw Error('快速扫描任务文件无效。')
  const raw = await fs.readFile(resolved, 'utf8')
  await fs.unlink(resolved).catch(() => {})
  return JSON.parse(raw)
}

function sanitizeExcludedRoots(values) {
  if (!Array.isArray(values)) return []
  return values.filter(value => typeof value === 'string' && path.isAbsolute(value) && !value.includes('\0')).slice(0, 64).map(value => path.resolve(value))
}

function sanitizeStorageRoots(values) {
  if (!Array.isArray(values)) return []
  return values.filter(row => row && typeof row.path === 'string' && ['cloud', 'network'].includes(row.kind)).slice(0, 256)
}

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
  assertSafeArgValue(executable, '管理员扫描程序路径')
  if (!PIPE_PATTERN.test(String(pipe || '')) || !NONCE_PATTERN.test(String(nonce || ''))) throw Error('管理员扫描通道参数无效。')
  const args = [ARGUMENT, pipe, nonce]
  if (development && appPath) {
    assertSafeArgValue(appPath, '应用路径')
    args.push(appPath)
  }
  return { file: executable, args: args.map(value => `"${value}"`).join(' ') }
}

function launchElevated({ pipe, nonce, executable, appPath, development }) {
  const command = childCommand(pipe, nonce, executable, appPath, development)
  const script = `$ErrorActionPreference = 'Stop'; $p = Start-Process -FilePath ${quotePowerShell(command.file)} -ArgumentList ${quotePowerShell(command.args)} -Verb RunAs -WindowStyle Hidden -PassThru; [Console]::Out.WriteLine($p.Id)`
  return new Promise((resolve, reject) => {
    execFile(powershellExe(), ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', encodePowerShell(script)],
      { windowsHide: true, timeout: STARTUP_MS, env: powershellEnv() },
      (error, stdout) => {
        if (error) { reject(Object.assign(Error('未获得管理员授权，已继续使用普通权限扫描。'), { code: 'ELEVATION_DENIED', cause: error })); return }
        const pid = Number(String(stdout).trim())
        resolve(Number.isSafeInteger(pid) && pid > 0 ? pid : null)
      })
  })
}

// The one-time setup the user triggers from settings: register a task that may start the
// helper with administrator rights. Windows asks for consent here, exactly once.
function registerHelper({ executable = process.execPath, jobFile = null } = {}) {
  assertSafeArgValue(executable, '快速扫描程序路径')
  if (!path.isAbsolute(executable)) throw Error('快速扫描程序路径必须为绝对路径。')
  if (jobFile !== null) {
    assertSafeArgValue(jobFile, '快速扫描任务路径')
    if (!path.isAbsolute(jobFile)) throw Error('快速扫描任务路径必须为绝对路径。')
  }
  const argText = jobFile ? `${JOB_ARGUMENT} "${jobFile}"` : JOB_DEFAULT_ARGUMENT
  const innerScript = [
    `$ErrorActionPreference = 'Stop'`,
    `$action = New-ScheduledTaskAction -Execute ${quotePowerShell(executable)} -Argument ${quotePowerShell(argText)}`,
    `$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -MultipleInstances IgnoreNew -ExecutionTimeLimit (New-TimeSpan -Minutes 30)`,
    `Register-ScheduledTask -TaskName ${quotePowerShell(TASK_NAME)} -Action $action -Settings $settings -RunLevel Highest -Force | Out-Null`,
    `$task = Get-ScheduledTask -TaskName ${quotePowerShell(TASK_NAME)}`,
    `if (-not $task) { exit 1 }`
  ].join('; ')
  const psPath = powershellExe()
  const encodedInner = encodePowerShell(innerScript)
  const outerScript = `$ErrorActionPreference = 'Stop'; $p = Start-Process -FilePath ${quotePowerShell(psPath)} -ArgumentList @('-NoLogo','-NoProfile','-NonInteractive','-EncodedCommand',${quotePowerShell(encodedInner)}) -Verb RunAs -WindowStyle Hidden -PassThru -Wait; exit $p.ExitCode`
  return new Promise((resolve, reject) => {
    execFile(psPath, ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', encodePowerShell(outerScript)],
      { windowsHide: true, timeout: 180000, env: powershellEnv() },
      error => {
        if (error) { reject(Object.assign(Error('没有获得管理员授权，快速扫描没有启用。'), { code: 'ELEVATION_DENIED', cause: error })); return }
        registeredCache = null
        resolve(true)
      })
  })
}

function parseTaskXmlCommand(xml) {
  const text = String(xml || '')
  if (/<Enabled>\s*false\s*<\/Enabled>/i.test(text)) return { enabled: false, command: '' }
  const match = /<Command>([\s\S]*?)<\/Command>/i.exec(text)
  if (!match) return { enabled: true, command: '' }
  const command = match[1]
    .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'")
    .trim().replace(/^"|"$/g, '')
  return { enabled: true, command }
}

function helperRegistered(force = false) {
  if (registeredCache !== null && !force) return Promise.resolve(registeredCache)
  return new Promise(resolve => {
    execFile(schtasksExe(), ['/Query', '/TN', TASK_NAME, '/XML'], { windowsHide: true, timeout: 15000 }, async (error, stdout) => {
      if (error) { registeredCache = false; resolve(false); return }
      const { enabled, command } = parseTaskXmlCommand(stdout)
      if (!enabled) { registeredCache = false; resolve(false); return }
      if (command) {
        const exists = await fs.stat(command).then(stat => stat.isFile(), () => false)
        registeredCache = exists
        resolve(exists)
        return
      }
      registeredCache = true
      resolve(true)
    })
  })
}

function removeHelper() {
  const schtasks = schtasksExe()
  return new Promise((resolve, reject) => {
    execFile(schtasks, ['/Delete', '/TN', TASK_NAME, '/F'], { windowsHide: true, timeout: 15000 }, async error => {
      if (!error) {
        registeredCache = false
        resolve(true)
        return
      }
      if (!await helperRegistered(true)) {
        registeredCache = false
        resolve(true)
        return
      }
      const script = `$ErrorActionPreference = 'Stop'; $p = Start-Process -FilePath ${quotePowerShell(schtasks)} -ArgumentList @('/Delete','/TN','"${TASK_NAME}"','/F') -Verb RunAs -WindowStyle Hidden -PassThru -Wait; exit $p.ExitCode`
      execFile(powershellExe(), ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', encodePowerShell(script)],
        { windowsHide: true, timeout: 120000, env: powershellEnv() }, async elevatedError => {
          registeredCache = null
          if (elevatedError || await helperRegistered(true)) {
            reject(Object.assign(Error('没能移除快速扫描任务，需要管理员权限。'), { cause: elevatedError || error }))
            return
          }
          registeredCache = false
          resolve(true)
        })
    })
  })
}

function startHelperTask() {
  return new Promise((resolve, reject) => {
    execFile(schtasksExe(), ['/Run', '/TN', TASK_NAME], { windowsHide: true, timeout: 30000 }, error => {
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
  ready.catch(() => {})
  let deadline = null
  function failAll(error) {
    closed = true
    session = null
    clearTimeout(deadline)
    for (const job of waiters.values()) job.reject(error)
    waiters.clear()
    try { server.close() } catch {}
  }
  deadline = setTimeout(() => { if (!socket?.authed) { failAll(Error('管理员扫描没有在预期时间内开始。')); close() } }, timeoutMs)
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
// so no UAC appears during a scan. Falls back to the verified directory walk on any error.
async function requestTaskScan({ root, filename, jobFile = defaultJobFile(), excludedRoots = [], storageRoots = [], onProgress = () => {}, signal, timeoutMs = STARTUP_MS, maxTotalMs = MAX_SCAN_MS, connectTimeoutMs = 15000, startTask = startHelperTask, checkRegistered = helperRegistered }) {
  if (!await checkRegistered()) throw Object.assign(Error('快速扫描还没有启用。'), { code: 'ELEVATION_UNAVAILABLE' })
  if (signal?.aborted) throw Object.assign(Error('扫描已停止，原记录保持不变。'), { code: 'ABORT_ERR' })
  const id = randomUUID(), nonce = randomUUID(), pipe = pipePath(id)
  const payload = { pipe, nonce, root, filename, pid: process.pid }
  const temporary = jobFile + '.' + randomUUID() + '.new'
  await fs.mkdir(path.dirname(jobFile), { recursive: true })
  await fs.writeFile(temporary, JSON.stringify(payload), { flag: 'wx', mode: 0o600 })
  await fs.rename(temporary, jobFile)
  const server = net.createServer()
  let socket = null, connectTimer = null, rejectConnection = null, onActivity = null
  const connection = new Promise((resolve, reject) => {
    rejectConnection = reject
    connectTimer = setTimeout(() => reject(Object.assign(Error('快速扫描助手未在预期时间内连接。'), { code: 'ELEVATION_UNAVAILABLE' })), connectTimeoutMs)
    server.on('error', error => { clearTimeout(connectTimer); reject(Object.assign(Error('无法建立快速扫描通道。'), { cause: error })) })
    server.on('connection', incoming => {
      if (socket) { incoming.destroy(); return }
      socket = incoming
      lineReader(incoming, value => {
        if (!incoming.authed) {
          if (value?.type !== 'hello' || !sameSecret(value.nonce, nonce)) { incoming.destroy(Error('快速扫描通道身份校验失败。')); return }
          incoming.authed = true
          clearTimeout(connectTimer)
          incoming.write(JSON.stringify({ type: 'scan', id: 1, root, filename, excludedRoots, storageRoots }) + '\n')
          resolve(incoming)
          return
        }
        if (value?.type === 'progress') { onActivity?.(); try { onProgress(value) } catch {} return }
        if (value?.type === 'done') { incoming.done = true; incoming.state = value.state; incoming.end(); return }
        if (value?.type === 'error') { incoming.done = true; incoming.failure = Object.assign(Error(String(value.message || '快速扫描失败。')), { code: value.code }); incoming.end() }
      })
      incoming.on('close', () => {
        if (!incoming.authed) {
          clearTimeout(connectTimer)
          reject(Object.assign(Error('快速扫描助手未完成身份校验。'), { code: 'ELEVATION_UNAVAILABLE' }))
        }
      })
      incoming.on('error', () => {})
    })
  })
  // Prevent an unhandledRejection if listen/startTask/abort exits before `await connection`.
  connection.catch(() => {})
  const abort = () => {
    clearTimeout(connectTimer)
    try { socket?.write(JSON.stringify({ type: 'cancel', id: 1 }) + '\n') } catch {}
    try { socket?.destroy() } catch {}
    try { server.close() } catch {}
    rejectConnection?.(Object.assign(Error('扫描已停止，原记录保持不变。'), { code: 'ABORT_ERR' }))
  }
  try {
    await new Promise((resolve, reject) => { server.once('error', reject); server.listen(pipe, () => resolve()) })
    await startTask()
    if (signal?.aborted) throw Object.assign(Error('扫描已停止，原记录保持不变。'), { code: 'ABORT_ERR' })
    signal?.addEventListener('abort', abort, { once: true })
    const active = await connection
    return await new Promise((resolve, reject) => {
      let stallTimer = null, totalTimer = null, settled = false
      const cleanupTimers = () => {
        clearTimeout(stallTimer); stallTimer = null
        clearTimeout(totalTimer); totalTimer = null
        onActivity = null
      }
      const failTimeout = message => {
        if (settled) return
        settled = true
        cleanupTimers()
        try { active.destroy() } catch {}
        reject(Error(message))
      }
      const armStall = () => {
        clearTimeout(stallTimer)
        stallTimer = setTimeout(() => failTimeout('快速扫描长时间无进度响应，已回退普通扫描。'), timeoutMs)
      }
      const finish = () => {
        if (settled) return
        settled = true
        cleanupTimers()
        if (signal?.aborted) reject(Object.assign(Error('扫描已停止，原记录保持不变。'), { code: 'ABORT_ERR' }))
        else if (active.state) resolve(active.state)
        else reject(active.failure || Object.assign(Error('快速扫描通道已关闭。'), { code: 'ELEVATION_CLOSED' }))
      }
      if (active.closed || active.destroyed) { finish(); return }
      onActivity = armStall
      armStall()
      totalTimer = setTimeout(() => failTimeout('快速扫描超出最长运行时间，已回退普通扫描。'), Math.max(timeoutMs, maxTotalMs))
      active.on('close', finish)
    })
  } finally {
    clearTimeout(connectTimer)
    onActivity = null
    signal?.removeEventListener?.('abort', abort)
    try { if (socket) socket.destroy() } catch {}
    try { server.close() } catch {}
    await fs.unlink(jobFile).catch(() => {})
  }
}

function exitHelper(code = 0) {
  try {
    if (process.versions?.electron) { require('electron').app.exit(code); return }
  } catch {}
  process.exit(code)
}

// Child side: connect back, run the requested scans, exit when idle or told to.
async function serveScanner({ pipe, nonce, appPath, connect = net.connect, oneShot = false, build = null, startupTimeoutMs = 20000 }) {
  if (appPath) process.chdir(appPath)
  const socket = connect(pipe)
  const buildIndex = build || require('./unified-index-scan').buildIndex
  const { setStorageRoots } = require('./cloud-storage')
  const send = value => { try { socket.write(JSON.stringify(value) + '\n') } catch {} }
  let cancelled = null, idleTimer = null
  const armIdle = (ms = IDLE_MS) => {
    clearTimeout(idleTimer)
    idleTimer = setTimeout(() => {
      try { socket.end() } catch {}
      if (!build) exitHelper(0)
    }, ms)
    idleTimer.unref()
  }
  const finishOneShot = () => {
    clearTimeout(idleTimer)
    try { socket.end() } catch {}
    if (!build) setTimeout(() => exitHelper(0), 1500).unref()
  }
  armIdle(oneShot ? startupTimeoutMs : IDLE_MS)
  socket.write(JSON.stringify({ type: 'hello', nonce, pid: process.pid }) + '\n')
  socket.setEncoding('utf8')
  let buffer = ''
  socket.on('close', () => { clearTimeout(idleTimer); if (!build) exitHelper(0) })
  socket.on('error', () => { clearTimeout(idleTimer); if (!build) exitHelper(0) })
  socket.on('data', async chunk => {
    try {
      buffer += chunk
      if (buffer.length > 64 * 1024) { socket.destroy(); return }
      let newline
      while ((newline = buffer.indexOf('\n')) !== -1) {
        const line = buffer.slice(0, newline); buffer = buffer.slice(newline + 1)
        let value
        try { value = JSON.parse(line) } catch { socket.destroy(); return }
        if (value?.type === 'dispose') { clearTimeout(idleTimer); socket.end(); return }
        if (value?.type === 'cancel') { if (cancelled && cancelled.id === value.id) cancelled.flag.aborted = true; continue }
        if (value?.type !== 'scan') { socket.destroy(); return }
        const root = String(value.root || ''), filename = String(value.filename || ''), id = value.id
        if (!DRIVE_ROOT.test(root)) { send({ type: 'error', id, message: '管理员扫描范围无效。' }); if (oneShot) finishOneShot(); continue }
        let safeFilename
        try { safeFilename = await validateSnapshotTarget(filename) }
        catch (error) { send({ type: 'error', id, message: String(error?.message || '管理员扫描目标路径无效。') }); if (oneShot) finishOneShot(); continue }
        const excludedRoots = sanitizeExcludedRoots(value.excludedRoots)
        setStorageRoots(sanitizeStorageRoots(value.storageRoots))
        const flag = { aborted: false }
        cancelled = { id, flag }
        armIdle(IDLE_MS)
        try {
          const state = await buildIndex(root, safeFilename, {
            mft: true,
            excludedRoots,
            signal: { get aborted() { return flag.aborted } },
            onProgress: progress => send({ type: 'progress', id, files: progress.files, directories: progress.directories, pendingDirectories: progress.pendingDirectories })
          })
          send({ type: 'done', id, state })
        } catch (error) {
          send({ type: 'error', id, message: String(error?.message || error), code: error?.code })
        } finally {
          cancelled = null
          if (oneShot) finishOneShot()
          else armIdle(IDLE_MS)
        }
      }
    } catch {
      clearTimeout(idleTimer)
      try { socket.destroy() } catch {}
      if (!build) exitHelper(1)
    }
  })
}

// Entry point used by both transports: either a pipe/nonce on the command line, or a job
// file written by the app for the scheduled task.
// Slice from index 1 (not 2) so packaged Electron apps—where argv[1] is the first flag—
// and development/Node invocations—where argv[1] is the script path—both match flags.
async function runScannerProcess(argv = process.argv.slice(1), { connect = net.connect, build = null } = {}) {
  const defaultJob = argv.includes(JOB_DEFAULT_ARGUMENT)
  const jobIndex = argv.indexOf(JOB_ARGUMENT)
  if (defaultJob || jobIndex !== -1) {
    const jobFile = defaultJob ? defaultJobFile() : argv[jobIndex + 1]
    const job = await readAndConsumeJobFile(jobFile)
    if (!PIPE_PATTERN.test(String(job.pipe || '')) || !NONCE_PATTERN.test(String(job.nonce || ''))) throw Error('快速扫描任务无效。')
    return serveScanner({ pipe: job.pipe, nonce: job.nonce, connect, oneShot: true, build })
  }
  const index = argv.indexOf(ARGUMENT)
  if (index === -1) throw Error('管理员扫描缺少参数。')
  const pipe = argv[index + 1], nonce = argv[index + 2], appPath = argv[index + 3]
  if (!PIPE_PATTERN.test(String(pipe || '')) || !NONCE_PATTERN.test(String(nonce || ''))) throw Error('管理员扫描参数无效。')
  return serveScanner({ pipe, nonce, appPath, connect, build })
}

module.exports = {
  ARGUMENT, JOB_ARGUMENT, JOB_DEFAULT_ARGUMENT, TASK_NAME, pipePath, defaultJobFile, validateSnapshotTarget, parseTaskXmlCommand,
  requestElevatedScan, requestTaskScan, registerHelper, helperRegistered, removeHelper, runScannerProcess,
  elevationOutcome: () => outcome, elevationConsent: () => consent,
  closeElevationSession: () => { session?.close(); session = null }
}
