const net = require('node:net')
const fs = require('node:fs/promises')
const path = require('node:path')
const os = require('node:os')
const readline = require('node:readline')
const { randomUUID } = require('node:crypto')
const { execFile } = require('node:child_process')
const { once } = require('node:events')
const { inside, stamp } = require('./unified-index-store')

function validateTarget(target, root, allowed = [root]) {
  if (typeof target !== 'string' || !path.isAbsolute(target) || target.includes('\0') || !inside(target, root) || !allowed.some(parent => inside(target, parent))) throw Error('补扫位置超出本次授权范围。')
  return path.resolve(target)
}
const statFields = ['size', 'dev', 'ino', 'nlink', 'mtimeNs', 'ctimeNs', 'birthtimeNs']
function encodeStat(stat) { return Object.fromEntries(statFields.map(field => [field, String(stat[field] ?? 0)])) }
function decodeStat(value, kind) {
  if (!['file', 'directory'].includes(kind) || !value || statFields.some(field => typeof value[field] !== 'string' || !/^-?\d{1,30}$/.test(value[field]))) throw Error('补扫返回了无效的文件信息。')
  const stat = Object.fromEntries(statFields.map(field => [field, BigInt(value[field])]))
  if (stat.size < 0n || stat.dev < 0n || stat.ino < 0n || stat.nlink < 0n) throw Error('补扫文件信息无效。')
  return { ...stat, isFile: () => kind === 'file', isDirectory: () => kind === 'directory', isSymbolicLink: () => false }
}
async function send(socket, value) { if (!socket.write(JSON.stringify(value) + '\n')) await once(socket, 'drain') }

// The read session exposes metadata only; it never writes/deletes requested data.
// Runtime bookkeeping uses its separately owned profile; only the parent writes the index.
async function readSession(socket, nonce) {
  const controller = new AbortController()
  socket.on('close', () => controller.abort()); socket.on('error', () => controller.abort())
  const lines = readline.createInterface({ input: socket, crlfDelay: Infinity })
  let request, originalIdentity, sawEnd = false
  try {
    await send(socket, { type: 'hello', nonce, pid: process.pid })
    for await (const line of lines) {
      if (line.length > 2 * 1024 * 1024) throw Error('补扫请求过长。')
      const value = JSON.parse(line)
      if (!request) {
        if (value.type !== 'request' || value.nonce !== nonce || !path.isAbsolute(value.root || '')) throw Error('补扫请求身份无效。')
        request = value
        if (request.coverageProtocol !== 1 || !Array.isArray(request.allowed) || !request.allowed.length) throw Error('补扫授权范围无效。')
        request.allowed = request.allowed.map(target => validateTarget(target, request.root))
        request.excludedRoots = (request.excludedRoots || []).map(target => validateTarget(target, request.root))
        require('./cloud-storage').setStorageRoots(value.storageRoots || [])
        originalIdentity = stamp(await fs.lstat(request.root, { bigint: true }))
        if (request.rootIdentity && originalIdentity !== request.rootIdentity) throw Error('磁盘身份已变化，已停止补扫。')
        continue
      }
      if (value.type === 'targets-end') { sawEnd = true; break }
      if (value.type !== 'target') throw Error('补扫请求类型无效。')
      const target = validateTarget(value.path, request.root, request.allowed)
      if (request.excludedRoots.some(excluded => inside(target, excluded))) throw Error('补扫位置属于已排除的内部目录。')
      const writeEntry = async (targetPath, stat, kind) => send(socket, { type: 'entry', path: targetPath, kind, stat: encodeStat(stat) })
      try {
        const decision = await require('./file-storage-state').inspectStoragePath(target)
        if (!decision.allowed) { await send(socket, { type: 'issue', path: target, code: decision.code || 'ESTORAGE' }); continue }
        const stat = await fs.lstat(target, { bigint: true })
        if (stat.isSymbolicLink()) { await send(socket, { type: 'issue', path: target, code: 'ELINK' }); continue }
        if (stat.isFile()) await writeEntry(target, stat, 'file')
        else if (stat.isDirectory()) {
          await require('./unified-index-scan').buildIndex(target, null, { signal: controller.signal, excludedRoots: request.excludedRoots, writerFactory: () => ({
            directory: async (directory, current) => { if (current) await writeEntry(directory, current, 'directory'); return 0 },
            file: (file, current) => writeEntry(file, current, 'file'),
            issue: (location, code) => send(socket, { type: 'issue', path: location, code }),
            finish: async () => {}, close: () => {}
          }) })
        } else await send(socket, { type: 'issue', path: target, code: 'ETYPE' })
      } catch (error) {
        if (controller.signal.aborted) throw error
        await send(socket, { type: 'issue', path: target, code: error.code || 'EIO' })
      } finally {
        if (!controller.signal.aborted) await send(socket, { type: 'target-done', path: target })
      }
    }
    if (!request || !sawEnd || stamp(await fs.lstat(request.root, { bigint: true })) !== originalIdentity) throw Error('补扫未完成或磁盘已经变化。')
    await send(socket, { type: 'done', rootIdentity: originalIdentity })
    socket.end()
  } catch (error) { if (!socket.destroyed) { await send(socket, { type: 'error', message: error.message }).catch(() => {}); socket.end() } }
  finally { lines.close() }
}

async function launchWindows(pipe, nonce, { executable, appPath, development, profile }) {
  const args = [...(development ? [appPath] : []), '--tv-read-index', pipe, nonce, profile]
  if (typeof executable !== 'string' || !path.isAbsolute(executable) || /["\r\n\0]/.test(executable) || args.some(value => typeof value !== 'string' || /["\r\n\0]/.test(value))) throw Error('提权程序参数无效。')
  const quote = value => "'" + value.replace(/'/g, "''") + "'"
  const systemRoot = process.env.SystemRoot || 'C:\\Windows'
  const command = `$ErrorActionPreference='Stop'; $tvReader=Start-Process -FilePath ${quote(executable)} -ArgumentList ${quote(args.map(value => '"' + value + '"').join(' '))} -Verb RunAs -WindowStyle Hidden -PassThru; [Console]::Out.WriteLine($tvReader.Id)`
  return new Promise((resolve, reject) => execFile(path.join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'), ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(command, 'utf16le').toString('base64')], {
    windowsHide: true,
    timeout: 300000,
    env: { ...process.env, PSModulePath: path.join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'Modules') }
  }, (error, stdout) => {
    if (error) { const failure = Error('管理员授权已取消或提权程序未能启动。'); failure.launchNotStarted = !error.killed && !error.signal; reject(failure); return }
    const pid = Number(stdout.trim())
    Number.isSafeInteger(pid) && pid > 0 ? resolve(pid) : reject(Error('提权程序未返回有效进程标记。'))
  }))
}

async function plainDirectories(target) {
  let cursor = path.resolve(target)
  while (true) { const stat = await fs.lstat(cursor); if (!stat.isDirectory() || stat.isSymbolicLink()) throw Error('读取辅助进程的临时目录包含链接。'); const parent = path.dirname(cursor); if (parent === cursor) break; cursor = parent }
}
async function waitForReaderExit(pid) {
  while (true) {
    try { process.kill(pid, 0) } catch (error) { if (error.code === 'ESRCH') return; if (error.code !== 'EPERM') throw error }
    await new Promise(resolve => setTimeout(resolve, 50))
  }
}
async function requestElevatedRead(request, { onRecord, signal, executable = process.execPath, appPath, development = false,
  profileBase = path.join(os.tmpdir(), 'TrashVoid-read-index-profiles'), launch = launchWindows } = {}) {
  const root = path.resolve(request.root), targets = request.targets.map(target => validateTarget(target, root)), completed = new Set()
  const excludedRoots = (request.excludedRoots || []).map(target => validateTarget(target, root))
  if (targets.some(target => excludedRoots.some(excluded => inside(target, excluded)))) throw Error('补扫位置属于已排除的内部目录。')
  if (!targets.length || new Set(targets.map(target => path.resolve(target).toLowerCase())).size !== targets.length) throw Error('补扫授权范围为空或重复。')
  const pipe = '\\\\.\\pipe\\TrashVoid-read-index-' + randomUUID(), nonce = randomUUID()
  const realLaunch = launch === launchWindows
  let profile, profileIdentity
  if (signal?.aborted) throw Error('补扫已停止，原记录保持不变。')
  if (realLaunch) {
    if (!path.isAbsolute(profileBase) || path.parse(profileBase).root === profileBase) throw Error('辅助进程临时目录无效。')
    await fs.mkdir(profileBase, { recursive: true }); await plainDirectories(profileBase)
    profile = await fs.mkdtemp(path.join(profileBase, 'reader-' + nonce + '-'))
    profileIdentity = stamp(await fs.lstat(profile, { bigint: true }))
    await fs.writeFile(path.join(profile, 'owner.json'), JSON.stringify({ kind: 'TV-readonly-helper-profile-v1', nonce }), { flag: 'wx', mode: 0o600 })
  }
  const server = net.createServer()
  let socket, settled = false, timer, helperPid, launchedPid, launchNotStarted = false, launchDone = Promise.resolve()
  return new Promise((resolve, reject) => {
    const finish = (error, value) => {
      if (settled) return
      settled = true; clearTimeout(timer); signal?.removeEventListener('abort', abort)
      socket?.destroy(); server.close()
      ;(async () => {
        let helperProfileCleaned = false
        if (realLaunch) {
          await launchDone.catch(() => {})
          const pid = helperPid || launchedPid
          if (pid) await waitForReaderExit(pid)
          if (profile && (pid || launchNotStarted || signal?.aborted && !launchedPid)) {
            await plainDirectories(profile)
            const marker = JSON.parse(await fs.readFile(path.join(profile, 'owner.json'), 'utf8'))
            if (path.dirname(profile) !== path.resolve(profileBase) || marker.nonce !== nonce || marker.kind !== 'TV-readonly-helper-profile-v1' || stamp(await fs.lstat(profile, { bigint: true })) !== profileIdentity) throw Error('辅助进程临时目录身份已变化，已保留。')
            await fs.rm(profile, { recursive: true, force: false }); helperProfileCleaned = true
          }
        }
        if (error) { error.helperPid = helperPid || launchedPid; error.helperProfileCleaned = helperProfileCleaned; reject(error) }
        else resolve({ ...value, helperPid: helperPid || launchedPid, helperProfileCleaned })
      })().catch(reject)
    }
    const abort = () => finish(Error('补扫已停止，原记录保持不变。'))
    signal?.addEventListener('abort', abort, { once: true })
    if (signal?.aborted) { abort(); return }
    server.on('error', error => finish(error))
    server.on('connection', candidate => {
      if (socket) { candidate.destroy(); return }
      socket = candidate
      let buffer = '', authenticated = false
      candidate.setEncoding('utf8')
      candidate.on('error', error => finish(error))
      candidate.on('close', () => { if (!settled) finish(Error('补扫连接已中断，原记录保持不变。')) })
      candidate.on('data', chunk => {
        if (settled) return
        buffer += chunk
        try {
          while (buffer.includes('\n')) {
            const boundary = buffer.indexOf('\n'), line = buffer.slice(0, boundary); buffer = buffer.slice(boundary + 1)
            if (line.length > 2 * 1024 * 1024) throw Error('补扫记录格式无效。')
            const value = JSON.parse(line)
            if (!authenticated) {
              if (value.type !== 'hello' || value.nonce !== nonce || !Number.isSafeInteger(value.pid) || value.pid <= 0 || value.pid > 2147483647) throw Error('补扫程序身份无效。')
              helperPid = value.pid
              authenticated = true; clearTimeout(timer)
              ;(async () => {
                await send(candidate, { type: 'request', root, rootIdentity: request.rootIdentity, nonce, allowed: targets, excludedRoots, coverageProtocol: 1, storageRoots: request.storageRoots || [] })
                for (const target of targets) await send(candidate, { type: 'target', path: target })
                await send(candidate, { type: 'targets-end' })
              })().catch(error => finish(error))
            } else if (value.type === 'entry') onRecord({ ...value, path: validateTarget(value.path, root, targets), stat: decodeStat(value.stat, value.kind) })
            else if (value.type === 'issue') onRecord({ type: 'issue', path: validateTarget(value.path, root, targets), code: String(value.code || 'EIO') })
            else if (value.type === 'target-done') {
              const target = validateTarget(value.path, root, targets)
              if (!targets.includes(target) || completed.has(target)) throw Error('补扫范围完成记录无效。')
              completed.add(target); onRecord({ type: 'target-done', path: target })
            }
            else if (value.type === 'done') {
              if (completed.size !== targets.length) throw Error('补扫授权范围尚未全部完成。')
              if (request.rootIdentity && value.rootIdentity !== request.rootIdentity) throw Error('补扫后的磁盘身份不一致。')
              finish(null, value)
              return
            } else if (value.type === 'error') throw Error(value.message || '补扫失败。')
            else throw Error('补扫返回了不支持的消息。')
          }
          if (buffer.length > 2 * 1024 * 1024) throw Error('补扫记录格式无效。')
        } catch (error) { finish(error) }
      })
    })
    server.listen(pipe, async () => {
      if (settled || signal?.aborted) return
      timer = setTimeout(() => finish(Error('等待管理员确认超时，原记录保持不变。')), 300000)
      launchDone = Promise.resolve().then(() => launch(pipe, nonce, { executable, appPath, development, profile }))
        .then(pid => { if (realLaunch) launchedPid = pid; return pid }, error => { launchNotStarted = error.launchNotStarted === true; throw error })
      try { await launchDone } catch (error) { finish(error) }
    })
  })
}

function runReaderProcess() {
  const { app } = require('electron')
  const nativeFs = require('node:fs')
  const position = process.argv.indexOf('--tv-read-index'), pipe = process.argv[position + 1], nonce = process.argv[position + 2], profile = process.argv[position + 3]
  let temporary, temporaryIdentity, profileIdentity
  try {
    if (!/^\\\\\.\\pipe\\TrashVoid-read-index-[a-f0-9-]{36}$/.test(pipe || '') || !/^[a-f0-9-]{36}$/.test(nonce || '') || !path.isAbsolute(profile || '') || !new RegExp('^reader-' + nonce + '-[a-zA-Z0-9]{6}$').test(path.basename(profile))) throw Error('Invalid reader profile')
    let cursor = profile
    while (true) { if (nativeFs.lstatSync(cursor).isSymbolicLink()) throw Error('Linked reader profile'); const parent = path.dirname(cursor); if (parent === cursor) break; cursor = parent }
    const markerPath = path.join(profile, 'owner.json'), markerStat = nativeFs.lstatSync(markerPath)
    if (!markerStat.isFile() || markerStat.isSymbolicLink() || markerStat.nlink !== 1 || markerStat.size > 1024 || nativeFs.readdirSync(profile).join() !== 'owner.json') throw Error('Reader profile is not private')
    const marker = JSON.parse(nativeFs.readFileSync(markerPath, 'utf8'))
    if (marker.kind !== 'TV-readonly-helper-profile-v1' || marker.nonce !== nonce) throw Error('Wrong reader profile owner')
    app.setPath('userData', profile)
    profileIdentity = stamp(nativeFs.lstatSync(profile, { bigint: true }))
    temporary = path.join(profile, 'temp'); nativeFs.mkdirSync(temporary)
    temporaryIdentity = stamp(nativeFs.lstatSync(temporary, { bigint: true }))
    process.env.TEMP = temporary; process.env.TMP = temporary
  } catch { app.exit(1); return }
  app.whenReady().then(async () => {
    const socket = net.connect(pipe)
    await once(socket, 'connect')
    let stopTimer
    const task = readSession(socket, nonce)
    socket.once('close', () => { stopTimer = setTimeout(() => app.exit(0), 2000) })
    try { await task } finally { clearTimeout(stopTimer) }
  }).catch(() => {}).finally(async () => {
    // Compilers can protect their scratch files from the normal token. Clean only
    // this freshly created runtime temp, never a path from the metadata request.
    for (let attempt = 0; attempt < 8; attempt++) {
      try {
        if (!nativeFs.existsSync(temporary)) break
        if (nativeFs.lstatSync(profile).isSymbolicLink() || stamp(nativeFs.lstatSync(profile, { bigint: true })) !== profileIdentity || nativeFs.lstatSync(temporary).isSymbolicLink() || stamp(nativeFs.lstatSync(temporary, { bigint: true })) !== temporaryIdentity) break
        await fs.rm(temporary, { recursive: true, force: false }); break
      } catch { await new Promise(resolve => setTimeout(resolve, 100)) }
    }
    app.quit()
  })
}
module.exports = { validateTarget, encodeStat, decodeStat, readSession, requestElevatedRead, runReaderProcess }
