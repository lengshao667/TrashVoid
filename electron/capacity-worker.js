const { parentPort, workerData } = require('node:worker_threads')
const path = require('node:path')
const { scanCapacity } = require('./capacity-scanner')
const { explainFile } = require('./file-explainer')
const { setInstalledSoftwareLocations } = require('./installed-software-index')
const { setStorageRoots } = require('./cloud-storage')
// A worker thread keeps its own module state, so the parent passes the installed-software
// locations along with the worker data and the index is rebuilt here before any explanation.
setInstalledSoftwareLocations(workerData.installedSoftware)
setStorageRoots(workerData.storageRoots)
const controller = new AbortController()
let result
const key = value => path.resolve(value).toLowerCase()
function page(target, offset = 0, limit = 30) {
  if (!result) throw new Error('容量结果尚未就绪。')
  let rows = result.roots
  if (key(target) !== key(result.root)) {
    const relative = path.relative(result.root, path.resolve(target))
    if (path.isAbsolute(relative) || relative.split(path.sep).includes('..')) throw new Error('当前统计中没有找到这个目录。')
    for (const part of relative.split(path.sep)) {
      rows = rows?.find(row => row.name.toLowerCase() === part.toLowerCase())?.children
      if (!rows) break
    }
  }
  if (!rows) throw new Error('当前统计中没有找到这个目录，请重新统计。')
  offset = Number.isSafeInteger(offset) && offset >= 0 ? offset : 0
  limit = Number.isSafeInteger(limit) ? Math.max(1, Math.min(100, limit)) : 30
  return { total: rows.length, offset, children: rows.slice(offset, offset + limit).map(({ children, ...row }) => ({
    ...row, children: [], hasChildren: Boolean(children.length),
    summary: row.summary || explainFile({ path: row.path, name: row.name, type: row.kind === 'file' ? 'file' : 'folder' }).what
  })) }
}
parentPort.on('message', message => {
  if (message.type === 'cancel') { controller.abort(); return }
  if (message.type !== 'page') return
  try { parentPort.postMessage({ type: 'page', id: message.id, result: page(message.target, message.offset, message.limit) }) }
  catch (error) { parentPort.postMessage({ type: 'page', id: message.id, error: error.message }) }
})
async function run() {
  const reader = workerData.indexFilename ? require('./unified-index-store').indexReader(workerData.indexFilename) : null
  const filesystem = reader ? {
    lstat: async target => reader.stat(target),
    opendir: async target => ({ async *[Symbol.asyncIterator]() {
      for (const row of reader.children(target)) yield { name: row.name, isDirectory: () => row.kind === 'directory', isSymbolicLink: () => false }
    } })
  } : undefined
  try {
  result = await scanCapacity(workerData.root, { signal: controller.signal, describeRows: false, filesystem,
    adviceContext: workerData.adviceContext, keptKeys: workerData.keptKeys,
    onProgress: progress => parentPort.postMessage({ type: 'progress', progress }) })
  if (reader) { result.scannedAt = reader.state.scannedAt; result.source = 'unified'; result.unreadable = Math.max(result.unreadable, reader.state.unreadable); result.partial ||= reader.state.partial }
  const { roots, ...summary } = result
  parentPort.postMessage({ type: 'done', result: { ...summary, roots: page(result.root).children, rootCount: roots.length, treeCompacted: true } })
  } finally { reader?.close() }
}
run().catch(error => { parentPort.postMessage({ type: 'error', error: error.message, code: error.code }); parentPort.close() })
