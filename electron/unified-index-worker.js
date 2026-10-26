const { parentPort, workerData } = require('node:worker_threads')
const { buildIndex } = require('./unified-index-scan')
const { buildScopedIndex } = require('./scoped-index-scan')
const { setStorageRoots } = require('./cloud-storage')
setStorageRoots(workerData.storageRoots || [])
const cancelled = new Int32Array(workerData.cancellation)
const build = workerData.scopes == null ? buildIndex : buildScopedIndex
build(workerData.root, workerData.filename, {
  scopes: workerData.scopes,
  excludedRoots: workerData.excludedRoots || [],
  profiling: workerData.profiling === true,
  signal: { get aborted() { return Atomics.load(cancelled, 0) !== 0 } },
  onProgress: progress => parentPort.postMessage({ type: 'progress', progress })
}).then(state => parentPort.postMessage({ type: 'done', state }), error => parentPort.postMessage({ type: 'error', message: error.message, code: error.code }))
