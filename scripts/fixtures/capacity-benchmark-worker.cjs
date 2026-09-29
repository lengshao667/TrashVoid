const { parentPort, workerData } = require('node:worker_threads')
const { virtualFs, loadScanner } = require('./capacity-virtual-fs.cjs')
const fixture = virtualFs(workerData.fixture)
const filename = require.resolve('../../electron/capacity-scanner')
require.cache[filename] = { id: filename, filename, loaded: true, exports: loadScanner(null, fixture.filesystem) }
let peakHeapBytes = 0
const sample = () => { peakHeapBytes = Math.max(peakHeapBytes, process.memoryUsage().heapUsed) }
const timer = setInterval(sample, 20)
const send = parentPort.postMessage.bind(parentPort)
parentPort.postMessage = message => {
  if (message.type === 'done') { sample(); clearInterval(timer); message.result.benchmarkPeakHeapBytes = peakHeapBytes }
  send(message)
}
require('../../electron/capacity-worker')
