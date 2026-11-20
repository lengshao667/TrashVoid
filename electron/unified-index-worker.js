const { parentPort, workerData } = require('node:worker_threads')
const { buildIndex } = require('./unified-index-scan')
const { buildScopedIndex } = require('./scoped-index-scan')
const { setStorageRoots } = require('./cloud-storage')
const { elevationOutcome } = require('./elevated-mft-scan')
setStorageRoots(workerData.storageRoots || [])
const cancelled = new Int32Array(workerData.cancellation)
const build = workerData.scopes == null ? buildIndex : buildScopedIndex
// The parent asks for administrator rights at most once per session; report how the
// attempt went so a refusal is remembered instead of prompting again on every scan.
function reportElevation() {
  if (workerData.elevated !== true) return
  const outcome = elevationOutcome()
  if (outcome !== 'none') parentPort.postMessage({ type: 'elevation', outcome })
}
build(workerData.root, workerData.filename, {
  scopes: workerData.scopes,
  excludedRoots: workerData.excludedRoots || [],
  elevated: workerData.elevated === true,
  profiling: workerData.profiling === true,
  signal: { get aborted() { return Atomics.load(cancelled, 0) !== 0 } },
  onProgress: progress => parentPort.postMessage({ type: 'progress', progress })
}).then(state => { reportElevation(); parentPort.postMessage({ type: 'done', state }) },
  error => { reportElevation(); parentPort.postMessage({ type: 'error', message: error.message, code: error.code }) })
