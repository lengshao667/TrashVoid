const { parentPort, workerData } = require('node:worker_threads')
parentPort.postMessage({ type: 'progress', progress: { files: 7, directories: 1, bytes: 7168 } })
if (workerData.busyMs) {
  const until = Date.now() + workerData.busyMs
  while (Date.now() < until) Math.sqrt(Date.now())
  parentPort.postMessage({ type: 'done', result: { files: 7 } })
}
parentPort.on('message', () => {})
