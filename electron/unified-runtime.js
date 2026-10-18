const path = require('node:path')
let service = null
function configureUnifiedRuntime(index) { service = index }
function unifiedRuntime() { return service }
const volumeRoot = target => service?.rootFor?.(target) || path.parse(path.resolve(target)).root
async function waitForTask(task, signal) {
  if (signal?.aborted) throw Object.assign(Error('扫描已停止。'), { code: 'ABORT_ERR' })
  if (!signal?.addEventListener) return task()
  let abort
  const cancelled = new Promise((_, reject) => { abort = () => reject(Object.assign(Error('扫描已停止。'), { code: 'ABORT_ERR' })); signal.addEventListener('abort', abort, { once: true }) })
  try {
    return await Promise.race([Promise.resolve().then(() => {
      if (signal.aborted) throw Object.assign(Error('扫描已停止。'), { code: 'ABORT_ERR' })
      return task()
    }), cancelled])
  } finally { signal.removeEventListener('abort', abort) }
}
function waitForIndex(index, root, signal, options = {}) {
  return waitForTask(() => options.refresh ? index.ensure(root, options).then(() => (index.ready || index.ensure)(root)) : (index.ready || index.ensure)(root), signal)
}
async function *indexedFiles(roots, { signal } = {}) {
  if (!service) throw Error('统一扫描尚未准备好。')
  for (const target of roots) {
    const root = volumeRoot(target)
    const snapshot = await waitForIndex(service, root, signal)
    if (signal?.aborted) return
    for await (const row of service.files(root, target, { snapshot })) { if (signal?.aborted) return; yield { ...row, scanState: snapshot.state } }
  }
}
module.exports = { configureUnifiedRuntime, unifiedRuntime, indexedFiles, volumeRoot, waitForIndex, waitForTask }
