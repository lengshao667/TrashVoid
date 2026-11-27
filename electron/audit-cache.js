const fs = require('node:fs/promises')
const path = require('node:path')
const { randomUUID } = require('node:crypto')
const { Worker } = require('node:worker_threads')
const { publicAudit } = require('./quick-audit')
const { createFileOperationGate } = require('./file-operation-lock')

function workerAudit(options, signal) {
  if (signal.aborted) return Promise.reject(Error('审查已停止。'))
  return new Promise((resolve, reject) => {
    const worker = new Worker(path.join(__dirname, 'audit-worker.js'), { workerData: options })
    let result, failure
    const abort = () => worker.postMessage('abort')
    signal.addEventListener('abort', abort, { once: true })
    worker.on('message', message => { result = message.result; if (message.error) failure = Error(message.error) })
    worker.once('error', error => { failure = error })
    worker.once('exit', code => {
      signal.removeEventListener('abort', abort)
      if (signal.aborted || failure || code !== 0 || !result) reject(failure || Error('审查已停止或未能完成。'))
      else resolve(result)
    })
  })
}

function createAuditCache({ directory, exclusions, customRules = () => [], scan = workerAudit, onChanged = () => {}, gate } = {}) {
  const location = () => typeof directory === 'function' ? directory() : directory
  const filename = () => path.join(location(), 'quick-audit.json')
  const lock = gate || createFileOperationGate({ directory: location, filename: 'audit-cache.lock' })
  let pending, controller, pendingDrive, disposed = false
  async function read(drive) {
    try {
      const result = JSON.parse(await fs.readFile(filename(), 'utf8'))
      return publicAudit(result) && (!drive || result.drive === drive) ? result : null
    } catch (error) { if (error.code === 'ENOENT' || error instanceof SyntaxError) return null; throw error }
  }
  async function write(result) {
    await fs.mkdir(location(), { recursive: true })
    const temporary = filename() + '.' + randomUUID() + '.tmp'
    try {
      await fs.writeFile(temporary, JSON.stringify(result), { flag: 'wx', mode: 0o600 })
      await fs.rename(temporary, filename())
    } finally { await fs.unlink(temporary).catch(error => { if (error.code !== 'ENOENT') throw error }) }
    onChanged(publicAudit(result))
  }
  async function refresh(drive, { shouldContinue = async () => true } = {}) {
    if (disposed) throw Error('TV 正在退出，审查已停止。')
    if (pending) {
      if (pendingDrive === drive) return pending
      await pending.catch(() => {})
      return refresh(drive, { shouldContinue })
    }
    controller = new AbortController(); pendingDrive = drive
    const signal = controller.signal
    pending = lock.run(async () => {
      const result = { ...await scan({ drive, exclusions: await exclusions(), customRules: await customRules() }, signal), drive }
      if (signal.aborted || disposed) throw Error('审查已停止。')
      if (!await shouldContinue()) return null
      await write(result)
      return result
    }).finally(() => { pending = null; controller = null; pendingDrive = null })
    return pending
  }
  async function cancel() { controller?.abort(); await pending?.catch(() => {}) }
  async function invalidate() {
    await cancel()
    await lock.run(async () => { const result = await read(); if (result) await write({ ...result, stale: true }) })
  }
  async function clear() {
    await cancel()
    await lock.run(() => fs.rm(filename(), { force: true }))
  }
  return { read, refresh, invalidate, clear, cancel, busy: () => Boolean(pending),
    async dispose() { disposed = true; await cancel() } }
}

module.exports = { createAuditCache, workerAudit }
