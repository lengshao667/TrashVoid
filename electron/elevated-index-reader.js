const net = require('node:net')
const fs = require('node:fs/promises')
const path = require('node:path')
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

// This entry point has no filesystem-writing or deletion API. Metadata is streamed
// through a private pipe; only the normal parent process owns/writes the index.
async function readSession(socket, nonce) {
  const controller = new AbortController()
  socket.on('close', () => controller.abort()); socket.on('error', () => controller.abort())
  const lines = readline.createInterface({ input: socket, crlfDelay: Infinity })
  let request, originalIdentity, sawEnd = false
  try {
    await send(socket, { type: 'hello', nonce })
    for await (const line of lines) {
      if (line.length > 2 * 1024 * 1024) throw Error('补扫请求过长。')
      const value = JSON.parse(line)
      if (!request) {
        if (value.type !== 'request' || value.nonce !== nonce || !path.isAbsolute(value.root || '')) throw Error('补扫请求身份无效。')
        request = value
        require('./cloud-storage').setStorageRoots(value.storageRoots || [])
        originalIdentity = stamp(await fs.lstat(request.root, { bigint: true }))
        if (request.rootIdentity && originalIdentity !== request.rootIdentity) throw Error('磁盘身份已变化，已停止补扫。')
        continue
      }
      if (value.type === 'targets-end') { sawEnd = true; break }
      if (value.type !== 'target') throw Error('补扫请求类型无效。')
      const target = validateTarget(value.path, request.root)
      const writeEntry = async (targetPath, stat, kind) => send(socket, { type: 'entry', path: targetPath, kind, stat: encodeStat(stat) })
      try {
        const decision = await require('./file-storage-state').inspectStoragePath(target)
        if (!decision.allowed) { await send(socket, { type: 'issue', path: target, code: decision.code || 'ESTORAGE' }); continue }
        const stat = await fs.lstat(target, { bigint: true })
        if (stat.isSymbolicLink()) { await send(socket, { type: 'issue', path: target, code: 'ELINK' }); continue }
        if (stat.isFile()) await writeEntry(target, stat, 'file')
        else if (stat.isDirectory()) {
          await require('./unified-index-scan').buildIndex(target, null, { signal: controller.signal, writerFactory: () => ({
            directory: async (directory, current) => { if (current) await writeEntry(directory, current, 'directory'); return 0 },
            file: (file, current) => writeEntry(file, current, 'file'),
            issue: (location, code) => send(socket, { type: 'issue', path: location, code }),
            finish: async () => {}, close: () => {}
          }) })
        } else await send(socket, { type: 'issue', path: target, code: 'ETYPE' })
      } catch (error) {
        if (controller.signal.aborted) throw error
        await send(socket, { type: 'issue', path: target, code: error.code || 'EIO' })
      }
    }
    if (!request || !sawEnd || stamp(await fs.lstat(request.root, { bigint: true })) !== originalIdentity) throw Error('补扫未完成或磁盘已经变化。')
    await send(socket, { type: 'done', rootIdentity: originalIdentity })
    socket.end()
  } catch (error) { if (!socket.destroyed) { await send(socket, { type: 'error', message: error.message }).catch(() => {}); socket.end() } }
  finally { lines.close() }
}

async function launchWindows(pipe, nonce, { executable, appPath, development }) {
  const args = [...(development ? [appPath] : []), '--tv-read-index', pipe, nonce]
  if (args.some(value => typeof value !== 'string' || /["\r\n\0]/.test(value))) throw Error('提权程序参数无效。')
  const quote = value => "'" + value.replace(/'/g, "''") + "'"
  const command = `$ErrorActionPreference='Stop'; Start-Process -FilePath ${quote(executable)} -ArgumentList ${quote(args.map(value => '"' + value + '"').join(' '))} -Verb RunAs -WindowStyle Hidden | Out-Null`
  await new Promise((resolve, reject) => execFile(path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'), ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(command, 'utf16le').toString('base64')], { windowsHide: true, timeout: 300000 }, error => error ? reject(Error('管理员授权已取消或提权程序未能启动。')) : resolve()))
}

async function requestElevatedRead(request, { onRecord, signal, executable = process.execPath, appPath, development = false, launch = launchWindows } = {}) {
  const root = path.resolve(request.root), targets = request.targets.map(target => validateTarget(target, root))
  const pipe = '\\\\.\\pipe\\TrashVoid-read-index-' + randomUUID(), nonce = randomUUID()
  const server = net.createServer()
  let socket, settled = false, timer
  return new Promise((resolve, reject) => {
    const finish = (error, value) => {
      if (settled) return
      settled = true; clearTimeout(timer); signal?.removeEventListener('abort', abort)
      socket?.destroy(); server.close()
      error ? reject(error) : resolve(value)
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
        buffer += chunk
        try {
          while (buffer.includes('\n')) {
            const boundary = buffer.indexOf('\n'), line = buffer.slice(0, boundary); buffer = buffer.slice(boundary + 1)
            if (line.length > 2 * 1024 * 1024) throw Error('补扫记录格式无效。')
            const value = JSON.parse(line)
            if (!authenticated) {
              if (value.type !== 'hello' || value.nonce !== nonce) throw Error('补扫程序身份无效。')
              authenticated = true; clearTimeout(timer)
              ;(async () => {
                await send(candidate, { type: 'request', root, rootIdentity: request.rootIdentity, nonce, storageRoots: request.storageRoots || [] })
                for (const target of targets) await send(candidate, { type: 'target', path: target })
                await send(candidate, { type: 'targets-end' })
              })().catch(error => finish(error))
            } else if (value.type === 'entry') onRecord({ ...value, path: validateTarget(value.path, root, targets), stat: decodeStat(value.stat, value.kind) })
            else if (value.type === 'issue') onRecord({ type: 'issue', path: validateTarget(value.path, root, targets), code: String(value.code || 'EIO') })
            else if (value.type === 'done') {
              if (request.rootIdentity && value.rootIdentity !== request.rootIdentity) throw Error('补扫后的磁盘身份不一致。')
              finish(null, value)
            } else if (value.type === 'error') throw Error(value.message || '补扫失败。')
            else throw Error('补扫返回了不支持的消息。')
          }
          if (buffer.length > 2 * 1024 * 1024) throw Error('补扫记录格式无效。')
        } catch (error) { finish(error) }
      })
    })
    server.listen(pipe, async () => {
      timer = setTimeout(() => finish(Error('等待管理员确认超时，原记录保持不变。')), 300000)
      try { await launch(pipe, nonce, { executable, appPath, development }) } catch (error) { finish(error) }
    })
  })
}

function runReaderProcess() {
  const { app } = require('electron')
  const position = process.argv.indexOf('--tv-read-index'), pipe = process.argv[position + 1], nonce = process.argv[position + 2]
  if (!/^\\\\\.\\pipe\\TrashVoid-read-index-[a-f0-9-]{36}$/.test(pipe || '') || !/^[a-f0-9-]{36}$/.test(nonce || '')) { app.quit(); return }
  app.whenReady().then(async () => {
    const socket = net.connect(pipe)
    await once(socket, 'connect')
    await readSession(socket, nonce)
  }).catch(() => {}).finally(() => app.quit())
}
module.exports = { validateTarget, encodeStat, decodeStat, readSession, requestElevatedRead, runReaderProcess }
