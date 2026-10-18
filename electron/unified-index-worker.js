const { parentPort, workerData } = require('node:worker_threads')
const { buildIndex } = require('./unified-index-scan')
const { setStorageRoots } = require('./cloud-storage')
setStorageRoots(workerData.storageRoots || [])
const cancelled = new Int32Array(workerData.cancellation)
buildIndex(workerData.root, workerData.filename, {
  signal: { get aborted() { return Atomics.load(cancelled, 0) !== 0 } },
  onProgress: progress => parentPort.postMessage({ type: 'progress', progress })
}).then(state => parentPort.postMessage({ type: 'done', state }), error => parentPort.postMessage({ type: 'error', message: error.message, code: error.code }))
