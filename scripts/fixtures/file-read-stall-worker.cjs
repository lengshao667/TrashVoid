const { parentPort } = require('node:worker_threads')
parentPort.on('message', ({ id, input }) => {
  if (input === 'crash') process.exit(1)
  // Deliberately block the worker, not the test/window event loop.
  if (input === 'stall') Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0)
  parentPort.postMessage({ id, result: input })
})
