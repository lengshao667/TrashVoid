const { parentPort, workerData } = require('node:worker_threads')
const fs = require('node:fs')
const path = require('node:path')
const { scanCapacity } = require('./capacity-scanner')
const { setInstalledSoftwareLocations } = require('./installed-software-index')
const { setStorageRoots } = require('./cloud-storage')
// A worker thread keeps its own module state, so the parent passes the installed-software
// locations along with the worker data and the index is rebuilt here before any explanation.
setInstalledSoftwareLocations(workerData.installedSoftware)
setStorageRoots(workerData.storageRoots)
const controller = new AbortController()
let result, reader, initialIndex, indexVersion
let lastPageKey, lastPageRows, lastPageFolder
const key = value => path.resolve(value).toLowerCase()
function checkIndex() {
  if (!reader) return
  let current
  try { current = fs.lstatSync(workerData.indexFilename, { bigint: true }) } catch { throw Error('文件记录已变化，请重新统计。') }
  if (!current.isFile() || current.isSymbolicLink() || current.dev !== initialIndex.dev || current.ino !== initialIndex.ino ||
      current.birthtimeNs !== initialIndex.birthtimeNs || reader.dataVersion() !== indexVersion) throw Error('文件记录已变化，请重新统计。')
}
function page(target, offset = 0, limit = 30) {
  if (!result) throw new Error('容量结果尚未就绪。')
  checkIndex()
  const targetKey = key(target)
  let rows = targetKey === lastPageKey ? lastPageRows : result.roots
  let selected = targetKey === lastPageKey ? lastPageFolder : null
  if (targetKey !== lastPageKey && targetKey !== key(result.root)) {
    const relative = path.relative(result.root, path.resolve(target))
    if (path.isAbsolute(relative) || relative.split(path.sep).includes('..')) throw new Error('当前统计中没有找到这个目录。')
    for (const part of relative.split(path.sep)) {
      selected = rows?.find(row => row.name.toLowerCase() === part.toLowerCase())
      rows = selected?.children
      if (!rows) break
    }
  }
  if (!rows) throw new Error('当前统计中没有找到这个目录，请重新统计。')
  lastPageKey = targetKey; lastPageRows = rows; lastPageFolder = selected
  offset = Number.isSafeInteger(offset) && offset >= 0 ? offset : 0
  limit = Number.isSafeInteger(limit) ? Math.max(1, Math.min(100, limit)) : 30
  const children = rows.slice(offset, offset + limit).map(({ children, ...row }) => ({
    ...row, children: [], hasChildren: Boolean(row.hasChildren || children.length)
  }))
  let total = rows.length
  if (reader && targetKey !== key(result.root) && selected?.kind === 'folder') {
    total += selected.directFiles || 0
    if (children.length < limit && offset + children.length < total) {
      const fileOffset = Math.max(0, offset - rows.length)
      const files = reader.capacityDirectoryFiles(selected.path, fileOffset, limit - children.length)
      if (files.total !== selected.directFiles || files.items.length !== Math.min(limit - children.length, selected.directFiles - fileOffset)) throw Error('文件记录已变化，请重新统计。')
      children.push(...files.items)
    }
  }
  checkIndex()
  return { total, offset, children }
}
parentPort.on('message', message => {
  if (message.type === 'cancel') { controller.abort(); return }
  if (message.type === 'dispose') { try { reader?.close() } finally { reader = null; parentPort.close() }; return }
  if (message.type !== 'page') return
  try { parentPort.postMessage({ type: 'page', id: message.id, result: page(message.target, message.offset, message.limit) }) }
  catch (error) { parentPort.postMessage({ type: 'page', id: message.id, error: error.message }) }
})
async function run() {
  try {
  if (workerData.indexFilename) {
    initialIndex = fs.lstatSync(workerData.indexFilename, { bigint: true })
    reader = require('./unified-index-store').indexReader(workerData.indexFilename)
    indexVersion = reader.dataVersion(); checkIndex()
  }
  const options = { signal: controller.signal, describeRows: false,
    onProgress: progress => parentPort.postMessage({ type: 'progress', progress }) }
  result = reader ? await require('./indexed-capacity').scanIndexedCapacity(reader, workerData.root, options) : await scanCapacity(workerData.root, options)
  if (reader) { result.scannedAt = reader.state.scannedAt; result.source = 'unified'; result.unreadable = Math.max(result.unreadable, reader.state.unreadable); result.partial ||= reader.state.partial; result.excludedRoots = reader.state.excludedRoots || [] }
  const { roots, ...summary } = result
  parentPort.postMessage({ type: 'done', result: { ...summary, roots: page(result.root).children, rootCount: roots.length, treeCompacted: true } })
  } catch (error) { reader?.close(); reader = null; throw error }
}
run().catch(error => { parentPort.postMessage({ type: 'error', error: error.message, code: error.code }); parentPort.close() })
