const path = require('node:path')
const { Worker } = require('node:worker_threads')

// Keep bounded recognition and SQLite aggregation away from the window's event loop.
function createFileReadSession(data = {}, { signal, timeoutMs = 15000, onProgress = () => {}, workerPath = path.join(__dirname, 'file-read-worker.js') } = {}) {
  const worker = new Worker(workerPath, { workerData: data, resourceLimits: { maxOldGenerationSizeMb: 256 } })
  const pending = new Map()
  let nextId = 0, live = true, termination
  function dispose(error = Error('读取已结束，请重试。')) {
    if (!live) return termination || Promise.resolve()
    live = false
    signal?.removeEventListener('abort', abort)
    for (const request of pending.values()) clearTimeout(request.timer)
    termination = worker.terminate().finally(() => {
      for (const request of pending.values()) request.reject(error)
      pending.clear()
    })
    return termination
  }
  const stop = error => { dispose(error).catch(() => {}) }
  const abort = () => stop(signal.reason || Object.assign(Error('已取消读取。'), { code: 'ABORT_ERR' }))
  worker.on('error', stop)
  worker.on('exit', () => { if (live) stop(Error('后台读取意外结束，请重试。')) })
  worker.on('message', message => {
    if (!live) return
    if (message.type === 'progress') { try { onProgress(message.value) } catch {}; return }
    const request = pending.get(message.id)
    if (!request) return
    pending.delete(message.id); clearTimeout(request.timer)
    if (message.error) request.reject(Object.assign(Error(message.error), { code: message.code }))
    else request.resolve(message.result)
  })
  signal?.addEventListener('abort', abort, { once: true })
  if (signal?.aborted) abort()
  function request(operation, input) {
    if (!live) return Promise.reject(signal?.reason || Error('后台读取已结束，请重试。'))
    return new Promise((resolve, reject) => {
      const id = ++nextId
      const timer = timeoutMs > 0 ? setTimeout(() => { stop(Object.assign(Error('读取超时，已停止。请缩小范围后重试。'), { code: 'ETIMEDOUT' })) }, timeoutMs) : null
      pending.set(id, { resolve, reject, timer })
      try { worker.postMessage({ id, operation, input }) } catch (error) { stop(error) }
    })
  }
  return { request, dispose }
}

async function recognizeInWorker(target, { expectedStat, installedSoftware, storageRoots, signal, ...options }) {
  const session = createFileReadSession({ installedSoftware, storageRoots }, { signal })
  try {
    const expectedMetadata = Object.fromEntries(['dev', 'ino', 'size', 'mtimeMs', 'ctimeMs'].map(key => [key, expectedStat[key]]))
    return await session.request('recognize', { target, expectedMetadata, options })
  } finally { await session.dispose() }
}
module.exports = { createFileReadSession, recognizeInWorker }
