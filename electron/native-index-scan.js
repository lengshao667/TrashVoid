const fs = require('node:fs/promises')
const path = require('node:path')
const os = require('node:os')
const { createHash } = require('node:crypto')
const { spawn } = require('node:child_process')
const { inside, key, stamp, indexWriter } = require('./unified-index-store')
const { storageContext, storageRoots } = require('./cloud-storage')
const { inspectStoragePath, stateDecision } = require('./file-storage-state')
const { createFrameDecoder } = require('./native-index-protocol')

const BOOTSTRAP = String.raw`
$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = [Text.UTF8Encoding]::new($false)
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
$tvNativeSource = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String([Console]::ReadLine()))
$tvAssembly = [Console]::ReadLine()
$tvType = $null
if ($tvAssembly) {
  try { $tvType = [Reflection.Assembly]::Load([Convert]::FromBase64String($tvAssembly)).GetType('TvNativeIndexReader', $true) } catch { $tvType = $null }
}
if (!$tvType) {
  Add-Type -ReferencedAssemblies @('System.dll','System.Core.dll','System.Xml.dll','System.Runtime.Serialization.dll') -TypeDefinition $tvNativeSource
  $tvType = [TvNativeIndexReader]
}
$tvType.GetMethod('Serve').Invoke($null, @())
`
async function precompiledAssembly(source) {
  try {
    const record = JSON.parse(await fs.readFile(path.join(__dirname, 'native-index-precompiled.json'), 'utf8'))
    const hash = bytes => createHash('sha256').update(bytes).digest('hex')
    if (record.kind !== 'TV-native-scanner-assembly-v1' || record.sourceSha256 !== hash(source) || typeof record.assembly !== 'string' || record.assembly.length > 1024 * 1024) return ''
    const bytes = Buffer.from(record.assembly, 'base64')
    return bytes.length && bytes.toString('base64') === record.assembly && hash(bytes) === record.assemblySha256 ? record.assembly : ''
  } catch { return '' }
}
const sourcePayload = (source, assembly) => Buffer.from(source, 'utf8').toString('base64') + '\n' + assembly + '\n'
function nativeStat(message) {
  if (!Array.isArray(message.stat) || message.stat.length !== 7 || !Number.isInteger(message.attributes) || message.attributes < 0 || message.attributes > 0xffffffff || (message.attributes & 0x541400)) throw Error('原生扫描返回的属性无效。')
  const values = message.stat.map((value, index) => {
    if (typeof value !== 'bigint' && (typeof value !== 'string' || !/^-?\d{1,39}$/.test(value))) throw Error('原生扫描返回的精确信息无效。')
    const number = BigInt(value)
    if (index < 4 && number < 0n) throw Error('原生扫描返回了负的大小或身份。')
    return number
  })
  const [dev, ino, size, nlink, birth, mtime, ctime] = values
  if (dev > 0xffffffffn || ino > 0xffffffffffffffffffffffffffffffffn || size > 0x7fffffffffffffffn || nlink > 0xffffffffn ||
    [birth, mtime, ctime].some(value => value < -0x8000000000000000n || value > 0x7fffffffffffffffn)) throw Error('原生扫描信息超出有效范围。')
  const nanos = value => (value - 116444736000000000n) * 100n
  const directory = Boolean(message.attributes & 0x10)
  return { dev, ino, size, nlink, birthtimeNs: nanos(birth), mtimeNs: nanos(mtime), ctimeNs: nanos(ctime),
    isDirectory: () => directory, isFile: () => !directory, isSymbolicLink: () => false }
}
function supportedHost() { return process.platform === 'win32' && process.arch === 'x64' && Number(os.release().split('.')[2]) >= 10240 }
const preparations = new WeakSet()
async function prepareNativeIndex({ signal } = {}) {
  if (!supportedHost() || signal?.aborted) return null
  const source = await fs.readFile(path.join(__dirname, 'native-index-reader.cs'), 'utf8')
  const assembly = await precompiledAssembly(source)
  if (signal?.aborted) return null
  const systemRoot = process.env.SystemRoot || 'C:\\Windows'
  const executable = path.join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
  const child = spawn(executable, ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(BOOTSTRAP, 'utf16le').toString('base64')], {
    windowsHide: true,
    stdio: ['pipe', 'pipe', 'pipe'],
    env: { ...process.env, PSModulePath: path.join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'Modules') }
  })
  let dead = false, claimed = false, disposed = false, cancelTimer
  const closed = new Promise(resolve => child.once('close', resolve))
  child.on('error', () => { dead = true }); child.stdin.on('error', () => { dead = true }); child.on('exit', () => { dead = true }); child.on('close', () => { dead = true; clearInterval(cancelTimer) })
  const prepared = {
    take() { if (dead || claimed) return null; claimed = true; clearInterval(cancelTimer); return { child, source } },
    dispose() {
      if (!disposed) { disposed = true; dead = true; clearInterval(cancelTimer); try { child.stdin.end() } catch {}; try { child.kill() } catch {} }
      return closed
    }
  }
  preparations.add(prepared)
  try { child.stdin.write(sourcePayload(source, assembly)) }
  catch (error) { await prepared.dispose(); throw error }
  if (signal) {
    cancelTimer = setInterval(() => { if (signal.aborted) prepared.dispose().catch(() => {}) }, 50)
    cancelTimer.unref()
    if (signal.aborted) prepared.dispose().catch(() => {})
  }
  return prepared
}

async function scanNativeIndex(root, filename, options = {}) {
  if (!options.mft) return runNativeScan(root, filename, options)
  try { return await runNativeScan(root, filename, options) }
  catch (error) {
    // The fast path is an optimisation: when the helper refuses or dies before any
    // record was written, the verified directory walk still has to produce the index.
    if (!error?.nativeFastUnavailable || options.signal?.aborted) throw error
    return runNativeScan(root, filename, { ...options, mft: false })
  }
}

async function runNativeScan(root, filename, { initial, signal, onProgress = () => {}, excludedRoots = [], writerFactory = indexWriter, io = fs, concurrency = 8, profiling = false, preparedNative, mft = false } = {}) {
  if (!Number.isInteger(concurrency) || concurrency < 1 || concurrency > 32) throw Error('扫描并发设置无效。')
  if (preparedNative && !preparations.has(preparedNative)) throw Error('原生扫描准备状态无效。')
  if (!supportedHost() || storageContext(root) || excludedRoots.some(value => inside(root, value))) return null
  if (signal?.aborted) throw Object.assign(Error('扫描已停止，原记录保持不变。'), { code: 'ABORT_ERR' })
  const ready = preparedNative?.take()
  if (preparedNative && !ready) await preparedNative.dispose()
  const source = ready?.source ?? await fs.readFile(path.join(__dirname, 'native-index-reader.cs'), 'utf8')
  const assembly = ready ? '' : await precompiledAssembly(source)
  const systemRoot = process.env.SystemRoot || 'C:\\Windows'
  const executable = path.join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
  const child = ready?.child ?? spawn(executable, ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(BOOTSTRAP, 'utf16le').toString('base64')], {
    windowsHide: true,
    stdio: ['pipe', 'pipe', 'pipe'],
    env: { ...process.env, PSModulePath: path.join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'Modules') }
  })
  const began = Date.now(), startedAt = new Date().toISOString(), folders = new Map()
  const cpuStart = profiling ? process.cpuUsage() : null
  let peakRss = profiling ? process.memoryUsage().rss : null
  const memoryTimer = profiling ? setInterval(() => { peakRss = Math.max(peakRss, process.memoryUsage().rss) }, 25) : null
  const measured = { parseMs: 0, messageHandlingMs: 0, databaseWriteMs: 0, databaseFinalizeMs: 0, outputBytes: 0, frames: 0, directoryWrites: 0, fileWrites: 0 }
  const wrapWriter = value => {
    if (!profiling) return value
    const wrapped = { ...value }
    for (const name of ['directory', 'file', 'issue', 'finish']) wrapped[name] = (...args) => {
      if (name === 'directory') measured.directoryWrites++
      if (name === 'file') measured.fileWrites++
      const start = performance.now(), metric = name === 'finish' ? 'databaseFinalizeMs' : 'databaseWriteMs'
      const record = () => { measured[metric] += performance.now() - start }
      try { const result = value[name](...args); if (result?.then) return Promise.resolve(result).finally(record); record(); return result }
      catch (error) { record(); throw error }
    }
    return wrapped
  }
  const fold = value => process.platform === 'win32' ? value.toLowerCase() : value
  let writer, writerClosed = false, settled = false, terminalError, doneMessage, stderr = '', sequence = Promise.resolve(), lastProgress = 0
  const decoder = createFrameDecoder()
  let files = 0, directories = 0, linksSkipped = 0, unreadable = 0, permissions = 0, pendingDirectories = 0, readyAt = 0, wideIdentity = false
  const check = () => { if (terminalError) throw terminalError; if (signal?.aborted) throw Object.assign(Error('扫描已停止，原记录保持不变。'), { code: 'ABORT_ERR' }) }
  const rootKey = key(root), rootPrefix = rootKey.replace(/[\\/]$/, '') + path.sep
  // Folding the exclusions once removes a resolve plus a lowercase from every record.
  const excludedKeys = excludedRoots.map(value => { const resolved = fold(path.resolve(value)); return [resolved, resolved.replace(/[\\/]$/, '') + path.sep] })
  const excluded = normalized => excludedKeys.some(([exact, prefix]) => normalized === exact || normalized.startsWith(prefix))
  const excludedPath = target => excluded(fold(target))
  const targetPath = target => {
    if (typeof target !== 'string' || target.includes('\0') || !path.isAbsolute(target)) throw Error('原生扫描返回了范围外的位置。')
    const resolved = path.resolve(target), normalized = fold(resolved)
    if (normalized !== rootKey && !normalized.startsWith(rootPrefix)) throw Error('原生扫描返回了范围外的位置。')
    return { resolved, normalized }
  }
  const progress = (force = false) => { if (!force && Date.now() - lastProgress < 200) return; lastProgress = Date.now(); try { onProgress({ files, directories, linksSkipped, unreadable, permissions, pendingDirectories, phase: '正在完整检查磁盘文件', scanMethod: 'windows-native-metadata-stream' }) } catch {} }
  async function issue(target, code, childEntry = false) {
    if (excludedPath(target) || childEntry && code === 'ENOENT') return
    unreadable++; if (['EACCES','EPERM'].includes(code)) permissions++
    await writer.issue(target, code)
  }
  function validateEntry(message, stat, location, lookup = id => folders.get(id)) {
    const target = location.resolved
    if (!Number.isSafeInteger(message.id) || message.id < 1 || !Number.isSafeInteger(message.parent)) throw Error('原生扫描的目录编号无效。')
    const rootEntry = message.parent === 0 && message.id === 1 && location.normalized === rootKey
    const parent = lookup(message.parent)
    // The record must sit directly inside the parent it names, so a name can never
    // carry a separator and re-point the entry at another directory.
    if (!rootEntry && (!parent || !target.startsWith(parent.prefix) || target.indexOf(path.sep, parent.prefix.length) !== -1)) throw Error('原生扫描的父目录记录不完整。')
    const previous = stat.isDirectory() ? lookup(message.id) : null
    if (previous && key(previous.path) !== key(target)) throw Error('原生扫描重复使用了目录编号。')
    if (stat.isDirectory() && message.fresh && previous?.entered) throw Error('原生扫描重复进入同一个目录。')
    return { rootEntry, parent, previous }
  }
  function prepareBinaryEntries(items) {
    const staged = new Map(), prepared = []
    const lookup = id => staged.get(id) || folders.get(id)
    for (const row of items) {
      const parent = lookup(row.parent)
      let target, location
      if (row.parent === 0 && row.id === 1 && row.name === root) { target = root; location = targetPath(root) }
      else {
        if (!parent || typeof row.name !== 'string' || !row.name || row.name === '.' || row.name === '..' || row.name.includes(path.sep) || row.name.includes('/') || row.name.includes(':') || row.name.includes('\0')) throw Error('原生扫描返回了范围外的位置或无效的父目录。')
        target = parent.prefix + row.name
        // The validated parent is absolute and the child is a single name, so
        // joining cannot introduce path traversal or require path resolution.
        const normalized = fold(target)
        if (normalized !== rootKey && !normalized.startsWith(rootPrefix)) throw Error('原生扫描返回了范围外的位置。')
        location = { resolved: target, normalized }
      }
      const stat = nativeStat(row)
      if (stat.ino > 0xffffffffffffffffn) wideIdentity = true
      if (excluded(location.normalized)) continue
      const { previous } = validateEntry(row, stat, location, lookup)
      if (stat.isDirectory()) staged.set(row.id, { path: target, prefix: target.replace(/[\\/]$/, '') + path.sep, entered: row.fresh || previous?.entered || false })
      prepared.push({ row, stat, location })
    }
    return prepared
  }
  async function entry(message, stat, location = targetPath(message.path)) {
    check()
    const target = location.resolved
    if (excluded(location.normalized)) return { ok: false }
    const { rootEntry, parent, previous } = validateEntry(message, stat, location)
    if (stat.isSymbolicLink()) { linksSkipped++; return { ok: false } }
    if (message.fresh && !stat.isDirectory()) { linksSkipped++; return { ok: false } }
    if (stat.isDirectory()) {
      // The parent's listing already stored this folder. Rewriting identical metadata
      // would cost a statement plus an UPDATE for every folder on the volume.
      const signature = `${stamp(stat)}|${stat.mtimeNs}|${stat.ctimeNs}`
      const stored = previous?.written === signature ? previous : null
      let id
      if (stored) id = stored.id
      else {
        const result = writer.directory(target, stat, rootEntry ? null : parent.id)
        id = result?.then ? await result : result
      }
      const value = previous || { id, path: target, prefix: target.replace(/[\\/]$/, '') + path.sep, entered: false }
      value.id = id; value.written = signature
      if (message.fresh) { if (value.entered) throw Error('原生扫描重复进入同一个目录。'); value.entered = true; directories++ }
      folders.set(message.id, value)
      return { ok: true, directory: true }
    }
    if (!stat.isFile() || rootEntry) return { ok: false }
    const wrote = writer.file(target, stat, parent.id)
    if (wrote?.then) await wrote
    files++
    return { ok: true, file: true }
  }
  return new Promise((resolve, reject) => {
    let startupTimer, cancelTimer
    function finish(error, value) {
      if (settled) return
      settled = true; clearTimeout(startupTimer); clearInterval(cancelTimer)
      clearInterval(memoryTimer)
      try { child.stdin.end() } catch {}; try { child.kill() } catch {}
      if (error && mft && !writer) error.nativeFastUnavailable = true
      if (writer && !writerClosed) { try { writer.close() } catch {} }
      folders.clear()
      error ? reject(error) : resolve(value)
    }
    function requestStop(error) {
      if (settled || terminalError) return
      terminalError = error
      try { child.stdin.end() } catch {}; try { child.kill() } catch {}
      sequence.finally(() => finish(error))
    }
    const reply = value => { check(); child.stdin.write(JSON.stringify(value) + '\n') }
    async function message(value, handlingStarted) {
      check()
      if (doneMessage) throw Error('原生扫描结束后仍返回数据，原记录保持不变。')
      if (value.type === 'unsupported') { if (writer) throw Error('原生扫描在开始后意外失去支持。'); finish(null, null); return }
      if (value.type === 'ready') {
        if (writer) throw Error('原生扫描重复初始化记录。')
        clearTimeout(startupTimer)
        if (typeof value.narrowFallbackSafe !== 'boolean') throw Error('无法确认文件系统的身份核对方式。')
        wideIdentity = !value.narrowFallbackSafe
        const stat = nativeStat(value)
        // The MFT path reports the root record's identity instead of the volume's lstat
        // identity, so re-stat the root here to prove it did not change underneath us.
        if (!stat.isDirectory() || (mft ? stamp(await io.lstat(root, { bigint: true })) !== stamp(initial) : stamp(stat) !== stamp(initial))) {
          if (value.narrowFallbackSafe === false) throw Error('无法完整核对该文件系统的文件身份，原记录保持不变。')
          finish(null, null); return
        }
        writer = wrapWriter(writerFactory(filename))
        readyAt = Date.now()
        const id = await writer.directory(root, initial)
        folders.set(1, { id, path: root, prefix: root.replace(/[\\/]$/, '') + path.sep, entered: false,
          written: `${stamp(initial)}|${initial.mtimeNs}|${initial.ctimeNs}` })
        reply({ ok: true }); return
      }
      if (!writer) throw Error('原生扫描尚未核对根目录。')
      if (value.type === 'binaryEntries') {
        // Validate the entire frame, including parent relationships, before any write.
        const entries = prepareBinaryEntries(value.items)
        for (const { row, stat, location } of entries) await entry(row, stat, location)
        progress(); return
      }
      if (value.type === 'authorize') {
        if (!Array.isArray(value.directories) || !value.directories.length || value.directories.length > 256) throw Error('原生目录核对请求无效。')
        const allow = new Array(value.directories.length)
        for (let index = 0; index < value.directories.length; index++) {
          const item = value.directories[index], location = targetPath(item.path), known = folders.get(item.id)
          if (excluded(location.normalized)) { allow[index] = 'EXCLUDED'; continue }
          // The helper echoes the exact path it was given, so an identity check does
          // not need to resolve and fold both strings again for every directory.
          if (!known || known.path !== location.resolved) throw Error('原生扫描请求了未记录的目录。')
          allow[index] = storageContext(location.resolved) ? 'ESTORAGE' : ''
        }
        reply({ allow }); return
      }
      if (value.type === 'entries') {
        if (!Array.isArray(value.items) || value.items.length > 512) throw Error('原生扫描返回的批次过大。')
        for (const row of value.items) {
          check()
          const location = targetPath(row.path)
          if (excluded(location.normalized)) continue
          if (row.type === 'entry') await entry(row, nativeStat(row), location)
          else if (row.type === 'skipped') linksSkipped++
          else if (row.type === 'issue') {
            if (row.error === -2) wideIdentity = true
            const code = row.error === -1 ? 'ESTORAGE' : row.error === -2 ? 'EIDENTITY' : stateDecision({ state: 'unreadable', errorCode: row.error }).code
            await issue(location.resolved, code, row.child === true)
          } else throw Error('原生扫描返回了未知记录。')
        }
        progress(); return
      }
      if (value.type === 'fallback') {
        const location = targetPath(value.path), target = location.resolved
        if (excluded(location.normalized)) { reply({ ok: false }); return }
        const boundary = await inspectStoragePath(target)
        if (!boundary.allowed) { await issue(target, boundary.code || 'ESTORAGE', !value.fresh); reply({ ok: false }); return }
        let stat
        try { stat = await io.lstat(target, { bigint: true }) }
        catch (error) { if (error.code && error.code !== 'ABORT_ERR') { await issue(target, error.code, !value.fresh); reply({ ok: false }); return } else throw error }
        reply(await entry(value, stat, location))
        return
      }
      if (value.type === 'progress') { pendingDirectories = value.pendingDirectories; progress(); return }
      if (value.type === 'done') {
        doneMessage = value
        return
      }
      throw Error('Windows 原生扫描辅助进程未能完成。')
    }
    async function complete() {
        check()
        const value = doneMessage, handlingStarted = performance.now()
        const traversedAt = Date.now()
        if (stamp(await io.lstat(root, { bigint: true })) !== stamp(initial)) throw Error('扫描期间磁盘已变化，原记录保持不变。')
        const state = { kind: 'TV-unified-snapshot-v1', root, rootIdentity: stamp(initial), startedAt, scannedAt: new Date().toISOString(),
          files, directories, linksSkipped, unreadable, permissions, partial: unreadable > 0, enumerationComplete: true,
          // A directory listing carries no link count, so hardlink counts are derived
          // from how many enumerated names share one identity when the record is closed.
          linksDerived: true, wideIdentity,
          scanMethod: value.mode === 'mft' ? 'windows-mft-fast-scan' : 'windows-native-metadata-stream',
          ...(value.mftFallback ? { mftFallback: String(value.mftFallback) } : {}),
          elapsedMs: Date.now() - began }
        check(); await writer.finish(state); writerClosed = true; check()
        state.timings = { initializationMs: readyAt - began, traversalMs: traversedAt - readyAt, finalizationMs: Date.now() - traversedAt }
        if (profiling) {
          if (!value.profile || value.profile.measured !== true || Object.entries(value.profile).some(([name, number]) => !['measured', 'cumulativeTimingsOverlap'].includes(name) && (typeof number !== 'number' || !Number.isFinite(number) || number < 0))) throw Error('原生扫描计时数据无效。')
          state.nativeProfile = { ...value.profile, js: { ...measured, messageHandlingMs: measured.messageHandlingMs + performance.now() - handlingStarted, messageHandlingIncludesDatabase: true }, sourceSha256: createHash('sha256').update(source).digest('hex') }
          const cpu = process.cpuUsage(cpuStart)
          state.resources = { nodeProcessCpuUserUs: cpu.user, nodeProcessCpuSystemUs: cpu.system,
            nodePeakRssSampledBytes: Math.max(peakRss, process.memoryUsage().rss), nodeRssSamplingIntervalMs: 25,
            helperCpuMs: value.profile.helperCpuMs, helperPeakWorkingSetBytes: value.profile.helperPeakWorkingSetBytes,
            compilerChildCpu: null, nodeProcessIncludesHostThreads: true }
        }
        pendingDirectories = 0; progress(true); check(); finish(null, state); return
    }
    child.stderr.setEncoding('utf8')
    child.stderr.on('data', chunk => { stderr = (stderr + chunk).slice(-2048) })
    let lastYield = Date.now()
    child.stdout.on('data', chunk => {
      if (profiling) measured.outputBytes += chunk.length
      child.stdout.pause()
      sequence = sequence.then(async () => {
        if (settled) return
        const parsedAt = profiling ? performance.now() : 0, frames = decoder.push(chunk)
        if (profiling) { measured.parseMs += performance.now() - parsedAt; measured.frames += frames.length }
        for (const value of frames) {
          if (settled) break
          const handlingAt = profiling ? performance.now() : 0
          await message(value, handlingAt)
          if (profiling) measured.messageHandlingMs += performance.now() - handlingAt
          if (Date.now() - lastYield >= 16) { lastYield = Date.now(); await new Promise(done => setImmediate(done)) }
        }
      }).catch(error => finish(error)).finally(() => { if (!settled) child.stdout.resume() })
    })
    child.on('error', requestStop); child.stdin.on('error', error => { if (!settled) requestStop(error) })
    child.on('close', code => {
      sequence = sequence.then(async () => {
        if (settled) return
        decoder.finish()
        if (code !== 0 || !doneMessage) throw Error('原生扫描进程提前结束。' + (stderr ? ' 辅助进程初始化或执行失败。' : ''))
        await complete()
      }).catch(error => finish(error))
    })
    startupTimer = setTimeout(() => requestStop(Error('原生扫描初始化超时。')), mft ? 60000 : 15000)
    cancelTimer = setInterval(() => { if (signal?.aborted) requestStop(Object.assign(Error('扫描已停止，原记录保持不变。'), { code: 'ABORT_ERR' })) }, 50)
    const requestPayload = { root, concurrency: Math.min(8, concurrency), profiling, mode: mft ? 'mft' : 'walk' }
    if (mft) {
      if (excludedRoots.length) requestPayload.excludedRoots = excludedRoots.map(value => path.resolve(value))
      const protectedStorage = storageRoots().map(row => row.path)
      if (protectedStorage.length) requestPayload.storageRoots = protectedStorage
    }
    child.stdin.write((ready ? '' : sourcePayload(source, assembly)) + JSON.stringify(requestPayload) + '\n')
  })
}
module.exports = { scanNativeIndex, nativeStat, supportedHost, prepareNativeIndex }
