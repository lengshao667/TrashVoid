const { parentPort, workerData } = require('node:worker_threads')
const fs = require('node:fs')
parentPort.postMessage({ type: 'done', result: { files: 0 } })
parentPort.on('message', message => {
  if (message.type !== 'dispose') return
  fs.writeFileSync(workerData.marker, 'closed')
  parentPort.close()
})
