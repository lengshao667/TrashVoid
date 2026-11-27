const fs = require('node:fs/promises')
const path = require('node:path')
const { Worker } = require('node:worker_threads')
const { randomUUID, createHash } = require('node:crypto')
const { queryOptions } = require('./disk-monitor-store')

// Manual change records only. TrashVoid compares a snapshot when the user asks for
// one, so there is no timer, pause switch or saved "enabled" state to keep alive.

function monitorDrive(value) {
  if (typeof value !== 'string' || !/^[A-Z]:$/i.test(value)) throw Error('请选择有效磁盘。')
  return value.toUpperCase()
}
async function plainPath(target) {
  let cursor = path.resolve(target)
  while (cursor) {
    try { if ((await fs.lstat(cursor)).isSymbolicLink()) throw Error('磁盘记录位置包含链接，已停止。') }
    catch (error) { if (error.code !== 'ENOENT') throw error }
    const parent = path.dirname(cursor)
    if (parent === cursor) break
    cursor = parent
  }
}
function createDiskMonitor({ directory, validateDrive, getStorageRoots = async () => [], isBusy = () => false,
  onChange = () => {}, workerPath = path.join(__dirname, 'disk-monitor-worker.js'), scanIndex = null }) {
  const jobs = new Map(), workers = new Set(), states = new Map()
  let disposed = false, configQueue = Promise.resolve()
  const selectedRecords = new Map()
  async function remember(filename, drive) {
    try { await fs.access(filename) } catch (error) { if (error.code === 'ENOENT') return; throw error }
    await require('./record-maintenance').touchRecord(filename + '.usage.json')
    selectedRecords.set(drive, filename)
  }
  const folder = () => path.join(typeof directory === 'function' ? directory() : directory, 'disk-monitor')
  const runtime = drive => states.get(drive) || { phase: 'idle', message: '', files: 0 }
  function emit(drive, value) { states.set(drive, value); onChange({ drive, ...value }) }
  async function prepare() { await plainPath(folder()); await fs.mkdir(folder(), { recursive: true }) }
  async function readConfig() {
    const filename = path.join(folder(), 'settings.json')
    await plainPath(filename)
    try {
      const stat = await fs.stat(filename)
      if (stat.size > 16384) throw Error('磁盘监管设置损坏，原文件已保留。')
      const value = JSON.parse(await fs.readFile(filename, 'utf8'))
      if (value.version !== 1 || !value.drives || Array.isArray(value.drives)) throw Error('设置版本无效。')
      for (const [drive, settings] of Object.entries(value.drives)) {
        monitorDrive(drive)
        // Older records also stored enabled/interval/background flags; they are ignored now.
        queryOptions({ minimumMb: settings.minimumMb })
      }
      return value
    } catch (error) { if (error.code === 'ENOENT') return { version: 1, drives: {} }; throw Error('磁盘监管设置无法读取，原文件已保留。') }
  }
  const setting = (config, drive) => ({ minimumMb: 200, ...config.drives[drive] })
  function scopePath(value, drive) {
    if (value == null || value === '') return null
    if (typeof value !== 'string' || !path.isAbsolute(value) || /[\0\r\n]/.test(value)) throw Error('检查范围无效，请重新选择。')
    const root = path.resolve(value)
    if (path.parse(root).root.slice(0, 2).toUpperCase() !== drive) throw Error('检查范围不在当前磁盘。')
    return root
  }
  async function database(drive, scopeRoot = null, comparisonId = null) {
    await prepare()
    const root = scopePath(scopeRoot, drive)
    const suffix = root ? '-scope-' + createHash('sha256').update(root.toLowerCase()).digest('hex').slice(0, 24) : ''
    let parent = folder()
    if (comparisonId !== null) {
      if (typeof comparisonId !== 'string' || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/u.test(comparisonId)) throw Error('对比记录无效。')
      parent = path.join(parent, 'comparisons', comparisonId)
      await plainPath(parent)
      await fs.mkdir(parent, { recursive: true })
    }
    const target = path.join(parent, drive[0] + suffix + '.sqlite')
    await plainPath(target)
    return target
  }
  function workerTask(data, progress, signal) {
    if (disposed) return Promise.reject(Error('磁盘监管已停止。'))
    return new Promise((resolve, reject) => {
      const cancellation = new Int32Array(new SharedArrayBuffer(4))
      const worker = new Worker(workerPath, { workerData: { ...data, cancellation: cancellation.buffer }, resourceLimits: { maxOldGenerationSizeMb: 256 } })
      workers.add(worker)
      let done = false, stopTimer
      const deadline = setTimeout(() => { Atomics.store(cancellation, 0, 1); finish(Error('磁盘检查超时，请重试。')) }, ['scan', 'compare-index'].includes(data.operation) ? 615000 : 15000)
      function finish(error, result) {
        if (done) return
        done = true; clearTimeout(deadline); clearTimeout(stopTimer); signal?.removeEventListener('abort', cancel)
        worker.terminate().then(() => { if (error) reject(error); else resolve(result) }, reject).finally(() => workers.delete(worker))
      }
      function cancel() {
        Atomics.store(cancellation, 0, 1)
        worker.postMessage({ type: 'cancel' })
        stopTimer = setTimeout(() => finish(Error('磁盘检查已停止。')), 2500)
      }
      worker.on('message', message => {
        if (message.type === 'progress') progress?.(message.progress)
        else if (message.type === 'done') finish(null, message.result)
        else if (message.type === 'error') finish(Error(message.message))
      })
      worker.on('error', error => finish(error.code === 'ERR_WORKER_OUT_OF_MEMORY' ? Error('本次检查达到内存上限，已停止；请稍后重试。') : error))
      worker.on('exit', () => { if (!done) finish(Error('磁盘检查已停止，原记录未改变。')) })
      signal?.addEventListener('abort', cancel, { once: true })
      if (signal?.aborted) cancel()
    })
  }
  async function report(input = {}) {
    const drive = monitorDrive(input.drive), config = await readConfig(), options = { ...input, minimumMb: input.minimumMb ?? setting(config, drive).minimumMb }
    queryOptions(options)
    const scopeRoot = scopePath(input.scopeRoot, drive)
    const [filename, storageRoots] = await Promise.all([database(drive, scopeRoot, input.comparisonId), getStorageRoots()])
    const result = await workerTask({ operation: 'report', database: filename, input: options, storageRoots })
    await remember(filename, drive)
    return { ...setting(config, drive), ...result, drive, ...runtime(drive), scopeRoot, legacyHistory: !scopeRoot, at: result.at }
  }
  async function details(input = {}) {
    const drive = monitorDrive(input.drive), config = await readConfig()
    const options = { ...input, minimumMb: input.minimumMb ?? setting(config, drive).minimumMb }
    queryOptions(options)
    const [filename, storageRoots] = await Promise.all([database(drive, scopePath(input.scopeRoot, drive), input.comparisonId), getStorageRoots()])
    const result = await workerTask({ operation: 'details', database: filename, input: options, storageRoots })
    await remember(filename, drive)
    return result
  }
  async function check(value, scopeRoot = null, comparisonId = null) {
    const drive = monitorDrive(value)
    scopeRoot = scopePath(scopeRoot, drive)
    if (disposed) throw Error('磁盘监管已停止。')
    const current = jobs.get(drive)
    if (current?.scopeRoot === scopeRoot && current?.comparisonId === comparisonId) return current.promise
    if (isBusy() || jobs.size) {
      emit(drive, { phase: 'waiting', message: '当前任务正在进行，请稍后检查。', files: 0 })
      return runtime(drive)
    }
    const job = { controller: new AbortController(), reason: '', promise: null, scopeRoot, comparisonId }
    jobs.set(drive, job)
    job.promise = (async () => {
      let busyTimer
      try {
        const root = scopeRoot ? await require('./scoped-index-scan').selectedScanRoot(scopeRoot, drive) : await validateDrive(drive)
        const storageRoots = await getStorageRoots()
        if (isBusy()) { job.reason = 'waiting'; job.controller.abort() }
        if (disposed || job.controller.signal.aborted) throw Error('磁盘检查已停止。')
        emit(drive, { phase: 'checking', message: '', files: 0 })
        busyTimer = setInterval(() => { if (isBusy()) { job.reason = 'waiting'; job.controller.abort() } }, 1000)
        const input = { operation: 'scan', root, database: await database(drive, scopeRoot, comparisonId), excluded: [folder()], storageRoots }
        const onProgress = progress => {
          if (disposed || job.controller.signal.aborted) return
          const { phase: scanPhase, ...value } = progress
          emit(drive, { ...value, phase: 'checking', scanPhase, message: value.message || '' })
        }
        const result = scanIndex ? await scanIndex(input, { onProgress, signal: job.controller.signal,
          compareSnapshot: snapshot => workerTask({ ...input, operation: 'compare-index', snapshot }, onProgress, job.controller.signal)
        }) : await workerTask(input, onProgress, job.controller.signal)
        await remember(input.database, drive)
        emit(drive, { phase: 'idle', message: result.baseline ? '已建立首次记录。' : '', files: result.files, at: result.at })
      } catch (error) {
        const phase = job.reason === 'waiting' ? 'waiting' : job.controller.signal.aborted ? 'idle' : 'error'
        emit(drive, { phase, message: phase === 'waiting' ? '等待当前任务结束后再检查。' : error.message, files: runtime(drive).files })
      } finally {
        clearInterval(busyTimer); jobs.delete(drive)
      }
      return runtime(drive)
    })()
    return job.promise
  }
  async function configure(input) {
    const drive = monitorDrive(input?.drive)
    queryOptions({ minimumMb: input.minimumMb })
    const write = configQueue.catch(() => {}).then(async () => {
      if (disposed) throw Error('磁盘监管已停止。')
      const config = await readConfig()
      const previous = setting(config, drive)
      config.drives[drive] = { minimumMb: Number(input.minimumMb ?? previous.minimumMb) }
      await saveConfig(config)
      const result = { ...config.drives[drive] }
      onChange({ drive, ...runtime(drive), ...result })
      return result
    })
    configQueue = write
    return write
  }
  async function saveConfig(config) {
    await prepare()
    const target = path.join(folder(), 'settings.json'), temporary = target + '.' + randomUUID() + '.new'
    await plainPath(target); await plainPath(temporary)
    await fs.writeFile(temporary, JSON.stringify(config), { flag: 'wx', mode: 0o600 }); await fs.rename(temporary, target)
  }
  async function status() {
    return { checking: jobs.size > 0 }
  }
  function cancel(value, comparisonId) {
    const drive = monitorDrive(value), job = jobs.get(drive)
    if (comparisonId !== undefined && job?.comparisonId !== comparisonId) return { stopped: false }
    if (job) { job.reason = 'cancelled'; job.controller.abort(); emit(drive, { ...runtime(drive), phase: 'stopping', message: '正在停止检查…' }) }
    return { stopped: Boolean(job) }
  }
  async function dispose() {
    disposed = true
    const pending = [...jobs.values()]
    for (const job of pending) job.controller.abort()
    await Promise.allSettled([...workers].map(worker => worker.terminate()))
    await Promise.allSettled([...pending.map(job => job.promise), configQueue])
  }
  return { settings: async drive => setting(await readConfig(), monitorDrive(drive)), report, details, check, configure, cancel, dispose, status, busy: () => jobs.size > 0, protectedRecords: () => [...selectedRecords.values()] }
}
module.exports = { createDiskMonitor, monitorDrive, plainPath }
