const { parentPort, workerData } = require('node:worker_threads')
const children = require('node:child_process'), spawn = children.spawn
children.spawn = (...args) => { const child = spawn(...args); parentPort.postMessage({ pid: child.pid, signature: args[1].at(-1) }); return child }
const signal = workerData?.cancellation ? { get aborted() { return Atomics.load(new Int32Array(workerData.cancellation), 0) !== 0 } } : undefined
require('../../electron/native-index-scan').prepareNativeIndex({ signal }).then(() => {
  parentPort.postMessage({ ready: true }); setInterval(() => {}, 1000)
}, error => { parentPort.postMessage({ error: error.message }) })
