const { parentPort } = require('node:worker_threads')
const { setStorageRoots } = require('./cloud-storage')
const { closeStorageProbe } = require('./file-storage-state')
const { reconcileChanges } = require('./unified-index-sync')

let active = false
parentPort.on('message', async message => {
  if (message?.type === 'dispose') { closeStorageProbe(); parentPort.close(); return }
  if (message?.type !== 'run' || active) return
  active = true
  const { id, snapshot, filename, plan, cancellation, storageRoots, excludedRoots } = message
  const flag = new Int32Array(cancellation); let lastProgress = 0
  try {
    setStorageRoots(storageRoots || [])
    const state = await reconcileChanges(snapshot, filename, plan, {
      excludedRoots: excludedRoots || [],
      signal: { get aborted() { return Atomics.load(flag, 0) !== 0 } },
      onProgress: progress => {
        if (Date.now() - lastProgress < 200 && progress.pendingDirectories !== 0) return
        lastProgress = Date.now(); parentPort.postMessage({ type: 'progress', id, progress })
      }
    })
    parentPort.postMessage({ type: 'done', id, state })
  } catch (error) { parentPort.postMessage({ type: 'error', id, message: error.message, code: error.code }) }
  finally { active = false }
})
