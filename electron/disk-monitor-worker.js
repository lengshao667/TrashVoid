const { parentPort, workerData } = require('node:worker_threads')
const { openMonitorDatabase, stateOf, monitorReport, monitorDetails } = require('./disk-monitor-store')
const { scanMonitor } = require('./disk-monitor-scan')
const { setStorageRoots } = require('./cloud-storage')
const { verifyMonitorView } = require('./disk-monitor-visible')
const controller = new AbortController()
const cancellation = new Int32Array(workerData.cancellation)
parentPort.on('message', message => { if (message.type === 'cancel') controller.abort() })
async function run() {
  setStorageRoots(workerData.storageRoots || [])
  if (workerData.operation === 'compare-index') {
    return require('./indexed-monitor').compareIndexedSnapshot({ ...workerData, signal: controller.signal,
      isCancelled: () => Atomics.load(cancellation, 0) === 1,
      onProgress: progress => parentPort.postMessage({ type: 'progress', progress }) })
  }
  if (workerData.operation === 'scan') {
    return scanMonitor({ ...workerData, signal: controller.signal, isCancelled: () => Atomics.load(cancellation, 0) === 1,
      onProgress: progress => parentPort.postMessage({ type: 'progress', progress }) })
  }
  const db = openMonitorDatabase(workerData.database, { readOnly: true })
  try {
    db?.exec('BEGIN;')
    const now = Date.now()
    let result = workerData.operation === 'last-check' ? { at: stateOf(db)?.at ?? null }
      : workerData.operation === 'details' ? monitorDetails(db, workerData.input, now) : monitorReport(db, workerData.input, now, { includeEvidence: !workerData.input.comparisonId })
    if (db && !workerData.input?.comparisonId && ['report', 'details'].includes(workerData.operation)) result = await verifyMonitorView(db, workerData.input, result, { details: workerData.operation === 'details', now })
    db?.exec('COMMIT;')
    return result
  }
  finally { db?.close() }
}
run().then(result => parentPort.postMessage({ type: 'done', result }), error => {
  let message = error.message
  if (/database or disk is full/i.test(message) || error.code === 'ENOSPC') message = '保存记录时空间不足，本次记录未保存。'
  else if (error.code === 'ERR_SQLITE_ERROR' || /not a database|database disk image is malformed|unable to open database file/i.test(message)) message = '磁盘记录无法读取，原文件已保留。'
  parentPort.postMessage({ type: 'error', message })
})
  .finally(() => parentPort.close())
