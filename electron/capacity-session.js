const { Worker } = require('node:worker_threads')
const path = require('node:path')

// One worker per live scan/result; no files or scan snapshots are persisted.
function createCapacitySession(root, { signal, onProgress = () => {}, stopTimeoutMs = 2000, pageTimeoutMs = 5000,
  workerPath = path.join(__dirname, 'capacity-worker.js'), workerData = {} } = {}) {
  const worker = new Worker(workerPath, { workerData: { ...workerData, root }, resourceLimits: { maxOldGenerationSizeMb: 768 } })
  let live = true, settled = false, ready = false, stopTimer, counter = 0, latest = {}, resolveResult, rejectResult, termination
  const requests = new Map()
  const result = new Promise((resolve, reject) => { resolveResult = resolve; rejectResult = reject })
  function settle(error, value) {
    if (settled) return
    settled = true; clearTimeout(stopTimer); signal?.removeEventListener('abort', cancel)
    if (error) rejectResult(error); else resolveResult(value)
  }
  function fail(error) {
    settle(error)
    for (const request of requests.values()) { clearTimeout(request.timer); request.reject(error) }
    requests.clear()
  }
  function dispose() {
    if (!live) return termination || Promise.resolve()
    live = false; clearTimeout(stopTimer); signal?.removeEventListener('abort', cancel)
    fail(new Error('容量结果已失效，请重新统计。'))
    if (!ready) return termination = worker.terminate().catch(() => {})
    return termination = new Promise(resolve => {
      const timer = setTimeout(() => worker.terminate().catch(() => {}).finally(resolve), 1000)
      worker.once('exit', () => { clearTimeout(timer); resolve() })
      try { worker.postMessage({ type: 'dispose' }) } catch { clearTimeout(timer); worker.terminate().catch(() => {}).finally(resolve) }
    })
  }
  function cancel() {
    if (!live || settled || stopTimer) return
    worker.postMessage({ type: 'cancel' })
    stopTimer = setTimeout(() => {
      settle(null, { root, bytes: latest.bytes || 0, files: latest.files || 0, directories: latest.directories || 0,
        unreadable: latest.unreadable || 0, linksSkipped: latest.linksSkipped || 0, duplicateLinks: latest.duplicateLinks || 0,
        roots: [], rootCount: 0, issues: [], cancelled: true, partial: true,
        scannedAt: new Date().toISOString(), stopReason: '磁盘未及时响应，已停止后台统计；这里只保留最后上报的数量，没有可展开的目录结果。' })
      dispose()
    }, stopTimeoutMs)
  }
  worker.on('message', message => {
    if (!live) return
    if (message.type === 'progress') { latest = message.progress; try { onProgress(latest) } catch {} }
    else if (message.type === 'done') { ready = true; settle(null, message.result) }
    else if (message.type === 'error') { fail(Object.assign(new Error(message.error), { code: message.code })); dispose() }
    else if (message.type === 'page') {
      const request = requests.get(message.id)
      if (!request) return
      requests.delete(message.id); clearTimeout(request.timer)
      if (message.error) request.reject(new Error(message.error)); else request.resolve(message.result)
    }
  })
  worker.on('error', error => {
    fail(error.code === 'ERR_WORKER_OUT_OF_MEMORY' ? new Error('后台统计达到内存保护上限，已停止。可使用搜索或大文件入口缩小检查范围。') : error)
    dispose()
  })
  worker.on('exit', () => { live = false; fail(new Error('后台统计已退出，请重新统计。')) })
  signal?.addEventListener('abort', cancel, { once: true })
  if (signal?.aborted) cancel()
  function getPage(target, offset = 0, limit = 30) {
    if (!live) return Promise.reject(new Error('容量结果已失效，请重新统计。'))
    return new Promise((resolve, reject) => {
      const id = ++counter
      const timer = setTimeout(() => { requests.delete(id); reject(new Error('目录展开超时，请重试。')) }, pageTimeoutMs)
      requests.set(id, { resolve, reject, timer })
      worker.postMessage({ type: 'page', id, target, offset, limit })
    })
  }
  return { result, getPage, cancel, dispose, isLive: () => live }
}
module.exports = { createCapacitySession }
