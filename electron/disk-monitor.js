const fs = require('node:fs/promises')
const path = require('node:path')
const { Worker } = require('node:worker_threads')
const { randomUUID, createHash } = require('node:crypto')
const { queryOptions } = require('./disk-monitor-store')

function monitorDrive(value) {
  if (typeof value !== 'string' || !/^[A-Z]:$/i.test(value)) throw Error('请选择有效磁盘。')
  return value.toUpperCase()
}
function monitorInterval(value) {
  if (!Number.isSafeInteger(value) || value < 5 || value > 1440) throw Error('检查间隔须为 5 至 1440 分钟。')
  return value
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
  onChange = () => {}, intervalMs = 30 * 60 * 1000, clock = Date.now, workerPath = path.join(__dirname, 'disk-monitor-worker.js'), scanIndex = null, automaticScanning = true }) {
  const jobs = new Map(), workers = new Set(), states = new Map(), attempted = new Map()
  let timer, disposed = false, configQueue = Promise.resolve()
  const folder = () => path.join(typeof directory === 'function' ? directory() : directory, 'disk-monitor')
  const runtime = drive => states.get(drive) || { phase: 'idle', message: '', files: 0 }
  function isDue(drive, settings) {
    const previous = attempted.get(drive), now = clock()
    return previous == null || now < previous || now - previous >= (settings.intervalMinutes == null ? intervalMs : settings.intervalMinutes * 60000)
  }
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
      if (value.paused != null && typeof value.paused !== 'boolean') throw Error('暂停设置无效。')
      if (value.runInBackground != null && typeof value.runInBackground !== 'boolean') throw Error('后台设置无效。')
      for (const [drive, settings] of Object.entries(value.drives)) {
        monitorDrive(drive)
        if (typeof settings.enabled !== 'boolean') throw Error('记录设置无效。')
        queryOptions({ minimumMb: settings.minimumMb })
        if (settings.intervalMinutes != null) monitorInterval(settings.intervalMinutes)
      }
      return value
    } catch (error) { if (error.code === 'ENOENT') return { version: 1, drives: {} }; throw Error('磁盘监管设置无法读取，原文件已保留。') }
  }
  const setting = (config, drive) => ({ enabled: false, minimumMb: 100, intervalMinutes: intervalMs / 60000, ...config.drives[drive] })
  function scopePath(value, drive) {
    if (value == null || value === '') return null
    if (typeof value !== 'string' || !path.isAbsolute(value) || /[\0\r\n]/.test(value)) throw Error('检查范围无效，请重新选择。')
    const root = path.resolve(value)
    if (path.parse(root).root.slice(0, 2).toUpperCase() !== drive) throw Error('检查范围不在当前磁盘。')
    return root
  }
  async function database(drive, scopeRoot = null) {
    await prepare()
    const root = scopePath(scopeRoot, drive)
    const suffix = root ? '-scope-' + createHash('sha256').update(root.toLowerCase()).digest('hex').slice(0, 24) : ''
    const target = path.join(folder(), drive[0] + suffix + '.sqlite')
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
      const deadline = setTimeout(() => { Atomics.store(cancellation, 0, 1); finish(Error('磁盘检查超时，请重试。')) }, data.operation === 'scan' ? 615000 : 15000)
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
    const result = await workerTask({ operation: 'report', database: await database(drive, scopeRoot), input: options })
    return { ...setting(config, drive), ...result, drive, ...runtime(drive), scopeRoot, legacyHistory: !scopeRoot, automaticScanningAvailable: automaticScanning,
      at: result.at, paused: config.paused === true, runInBackground: config.runInBackground !== false }
  }
  async function details(input = {}) {
    const drive = monitorDrive(input.drive), config = await readConfig()
    const options = { ...input, minimumMb: input.minimumMb ?? setting(config, drive).minimumMb }
    queryOptions(options)
    return workerTask({ operation: 'details', database: await database(drive, scopePath(input.scopeRoot, drive)), input: options })
  }
  async function check(value, automatic = false, scopeRoot = null) {
    if (automatic && !automaticScanning) return
    const drive = monitorDrive(value)
    scopeRoot = scopePath(scopeRoot, drive)
    if (disposed) throw Error('磁盘监管已停止。')
    if (jobs.has(drive)) return jobs.get(drive).promise
    let config = await readConfig()
    if (disposed) throw Error('磁盘监管已停止。')
    if (jobs.has(drive)) return jobs.get(drive).promise
    if (automatic && (!setting(config, drive).enabled || config.paused === true)) return
    if (automatic) {
      if (!attempted.has(drive)) {
        try {
          // Restore only the committed completion time; cancelled scans never replace it.
          const saved = await workerTask({ operation: 'last-check', database: await database(drive) })
          if (!attempted.has(drive) && saved.at != null) attempted.set(drive, saved.at)
        } catch (error) {
          if (disposed) throw error
          attempted.set(drive, clock())
          emit(drive, { phase: 'error', message: error.message, files: runtime(drive).files })
          return runtime(drive)
        }
      }
      if (disposed) throw Error('磁盘监管已停止。')
      config = await readConfig()
      if (jobs.has(drive)) return jobs.get(drive).promise
      if (!setting(config, drive).enabled || config.paused === true || !isDue(drive, setting(config, drive))) return
    }
    if (isBusy() || jobs.size) {
      emit(drive, { phase: 'waiting', message: automatic ? '等待当前任务结束后再检查。' : '当前任务正在进行，请稍后检查。', files: 0 })
      return runtime(drive)
    }
    const job = { controller: new AbortController(), reason: '', promise: null }
    jobs.set(drive, job)
    job.promise = (async () => {
      let busyTimer
      try {
        const root = scopeRoot ? await require('./scoped-index-scan').selectedScanRoot(scopeRoot, drive) : await validateDrive(drive)
        const storageRoots = await getStorageRoots()
        if (isBusy()) { job.reason = 'waiting'; job.controller.abort() }
        if (disposed || job.controller.signal.aborted) throw Error('磁盘检查已停止。')
        attempted.set(drive, clock())
        emit(drive, { phase: 'checking', message: '', files: 0 })
        busyTimer = setInterval(() => { if (isBusy()) { job.reason = 'waiting'; job.controller.abort() } }, 1000)
        const input = { operation: 'scan', root, database: await database(drive, scopeRoot), excluded: [folder()], storageRoots }
        const onProgress = progress => {
          if (disposed || job.controller.signal.aborted) return
          const { phase: scanPhase, ...value } = progress
          emit(drive, { ...value, phase: 'checking', scanPhase, message: value.message || '' })
        }
        const result = scanIndex ? await scanIndex(input, { onProgress, signal: job.controller.signal, automatic }) : await workerTask(input, onProgress, job.controller.signal)
        emit(drive, { phase: 'idle', message: result.baseline ? '已建立首次记录。' : '', files: result.files, at: result.at })
      } catch (error) {
        const phase = job.reason === 'waiting' ? 'waiting' : job.controller.signal.aborted ? 'idle' : 'error'
        emit(drive, { phase, message: phase === 'waiting' ? '等待当前任务结束后再检查。' : error.message, files: runtime(drive).files })
        if (phase === 'waiting') attempted.delete(drive)
      } finally {
        clearInterval(busyTimer); jobs.delete(drive)
        if (job.reason !== 'waiting') attempted.set(drive, clock())
      }
      return runtime(drive)
    })()
    return job.promise
  }
  async function configure(input) {
    const drive = monitorDrive(input?.drive)
    if (typeof input.enabled !== 'boolean') throw Error('记录设置无效。')
    queryOptions({ minimumMb: input.minimumMb })
    if (input.intervalMinutes != null) monitorInterval(input.intervalMinutes)
    if (input.runInBackground != null && typeof input.runInBackground !== 'boolean') throw Error('后台设置无效。')
    const write = configQueue.catch(() => {}).then(async () => {
      if (disposed) throw Error('磁盘监管已停止。')
      const config = await readConfig()
      const previous = setting(config, drive)
      config.drives[drive] = { enabled: input.enabled, minimumMb: Number(input.minimumMb ?? previous.minimumMb), intervalMinutes: input.intervalMinutes ?? previous.intervalMinutes }
      if (input.runInBackground != null) config.runInBackground = input.runInBackground
      await saveConfig(config)
      if (!input.enabled) { const job = jobs.get(drive); if (job) { job.reason = 'cancelled'; job.controller.abort() } }
      start()
      const result = { ...config.drives[drive], runInBackground: config.runInBackground !== false }
      onChange({ drive, ...runtime(drive), ...result, paused: config.paused === true })
      return result
    })
    configQueue = write
    const result = await write
    if (result.enabled && !attempted.has(drive)) check(drive, true).catch(() => {})
    return result
  }
  async function saveConfig(config) {
    await prepare()
    const target = path.join(folder(), 'settings.json'), temporary = target + '.' + randomUUID() + '.new'
    await plainPath(target); await plainPath(temporary)
    await fs.writeFile(temporary, JSON.stringify(config), { flag: 'wx', mode: 0o600 }); await fs.rename(temporary, target)
  }
  async function status() {
    const config = await readConfig()
    return { paused: config.paused === true, enabledDrives: automaticScanning ? Object.keys(config.drives).filter(drive => config.drives[drive].enabled) : [],
      automaticScanningAvailable: automaticScanning, checking: jobs.size > 0, runInBackground: config.runInBackground !== false }
  }
  async function setPaused(paused) {
    if (typeof paused !== 'boolean') throw Error('暂停设置无效。')
    const write = configQueue.catch(() => {}).then(async () => {
      if (disposed) throw Error('磁盘监管已停止。')
      const config = await readConfig(); config.paused = paused; await saveConfig(config)
      if (paused) for (const job of jobs.values()) { job.reason = 'paused'; job.controller.abort() }
      for (const drive of Object.keys(config.drives)) onChange({ drive, ...runtime(drive), paused })
      return { paused }
    })
    configQueue = write
    const result = await write
    if (!paused) tick().catch(() => {})
    return result
  }
  async function tick() {
    if (!automaticScanning || disposed || isBusy() || jobs.size) return
    try {
      const config = await readConfig()
      if (config.paused === true) return
      const due = Object.entries(config.drives).filter(([drive, value]) => value.enabled && isDue(drive, value))
        .sort(([a], [b]) => (attempted.get(a) || 0) - (attempted.get(b) || 0))
      for (const [drive] of due) if (await check(drive, true)) break
    } catch {} // A corrupt configuration never enables background access.
  }
  function start() {
    if (!automaticScanning || disposed || timer) return
    timer = setInterval(() => tick().catch(() => {}), 60000); timer.unref()
    const warmup = setTimeout(() => tick().catch(() => {}), 5000); warmup.unref()
  }
  function cancel(value) {
    const drive = monitorDrive(value), job = jobs.get(drive)
    if (job) { job.reason = 'cancelled'; job.controller.abort(); emit(drive, { ...runtime(drive), phase: 'stopping', message: '正在停止检查…' }) }
    return { stopped: Boolean(job) }
  }
  async function dispose() {
    disposed = true; clearInterval(timer)
    const pending = [...jobs.values()]
    for (const job of pending) job.controller.abort()
    await Promise.allSettled([...workers].map(worker => worker.terminate()))
    await Promise.allSettled([...pending.map(job => job.promise), configQueue])
  }
  return { report, details, check, configure, cancel, start, dispose, status, setPaused }
}
module.exports = { createDiskMonitor, monitorDrive, plainPath }
