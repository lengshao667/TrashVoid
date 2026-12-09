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
let result, reader, cacheReader, initialIndex, indexVersion, disposed = false
let lastPageKey, lastPageRows, lastPageFolder
const key = value => process.platform === 'win32' ? path.resolve(value).toLowerCase() : path.resolve(value)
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
  const rootKey = key(result.root)
  offset = Number.isSafeInteger(offset) && offset >= 0 ? offset : 0
  limit = Number.isSafeInteger(limit) ? Math.max(1, Math.min(100, limit)) : 30
  if (cacheReader) {
    let selected = null
    if (targetKey !== rootKey) {
      const relative = path.relative(result.root, path.resolve(target))
      if (path.isAbsolute(relative) || relative.split(path.sep).includes('..')) throw new Error('当前统计中没有找到这个目录。')
      selected = cacheReader.nodeByKey(targetKey)
      if (!selected || selected.kind !== 'folder') throw new Error('当前统计中没有找到这个目录，请重新统计。')
    }
    const folderRowsTotal = cacheReader.childCount(targetKey)
    const children = offset < folderRowsTotal ? cacheReader.childrenPage(targetKey, offset, limit) : []
    let total = folderRowsTotal
    if (reader && targetKey !== rootKey && selected?.kind === 'folder') {
      total += selected.directFiles || 0
      if (children.length < limit && offset + children.length < total) {
        const fileOffset = Math.max(0, offset - folderRowsTotal)
        const files = reader.capacityDirectoryFiles(selected.path, fileOffset, limit - children.length)
        if (files.total !== selected.directFiles || files.items.length !== Math.min(limit - children.length, selected.directFiles - fileOffset)) throw Error('文件记录已变化，请重新统计。')
        children.push(...files.items)
      }
    }
    checkIndex()
    return { total, offset, children }
  }
  let rows = targetKey === lastPageKey ? lastPageRows : result.roots
  let selected = targetKey === lastPageKey ? lastPageFolder : null
  if (targetKey !== lastPageKey && targetKey !== rootKey) {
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
  const children = rows.slice(offset, offset + limit).map(({ children, ...row }) => ({
    ...row, children: [], hasChildren: Boolean(row.hasChildren || children.length)
  }))
  let total = rows.length
  if (reader && targetKey !== rootKey && selected?.kind === 'folder') {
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
  if (message.type === 'dispose') { disposed = true; try { cacheReader?.close() } finally { cacheReader = null; try { reader?.close() } finally { reader = null; parentPort.close() } }; return }
  if (message.type !== 'page') return
  try { parentPort.postMessage({ type: 'page', id: message.id, result: page(message.target, message.offset, message.limit) }) }
  catch (error) { parentPort.postMessage({ type: 'page', id: message.id, error: error.message }) }
})
async function run() {
  try {
  let cacheFilename = '', cacheStamp = '', rootKey = key(workerData.root)
  if (workerData.indexFilename) {
    initialIndex = fs.lstatSync(workerData.indexFilename, { bigint: true })
    reader = require('./unified-index-store').indexReader(workerData.indexFilename)
    indexVersion = reader.dataVersion(); checkIndex()
    if (workerData.cacheDir) {
      const { cachePathForSnapshot, buildSnapshotStamp, openCapacityCache } = require('./capacity-cache')
      cacheFilename = cachePathForSnapshot(workerData.cacheDir, workerData.indexFilename, workerData.root)
      cacheStamp = buildSnapshotStamp(initialIndex, indexVersion, rootKey)
      const cached = openCapacityCache(cacheFilename, cacheStamp, rootKey)
      if (cached) {
        try {
          const { inspectStoragePath } = require('./file-storage-state')
          const { stamp } = require('./unified-index-store')
          const storage = await inspectStoragePath(workerData.root)
          if (!storage.allowed) throw Object.assign(Error(storage.message || '此位置暂不能统计。'), { code: storage.code })
          const rootStat = await fs.promises.lstat(workerData.root, { bigint: true })
          if (!rootStat.isDirectory() || rootStat.isSymbolicLink() || reader.state.rootIdentity && stamp(rootStat) !== reader.state.rootIdentity) {
            throw Error('磁盘身份已变化，请先更新文件记录。')
          }
          checkIndex()
          cacheReader = cached
          result = { ...cached.summary, scannedAt: reader.state.scannedAt, source: 'unified',
            unreadable: Math.max(cached.summary.unreadable || 0, reader.state.unreadable || 0),
            partial: Boolean(cached.summary.partial || reader.state.partial),
            excludedRoots: reader.state.excludedRoots || [] }
          const first = page(result.root)
          parentPort.postMessage({ type: 'done', result: { ...result, roots: first.children, rootCount: first.total, treeCompacted: true } })
          return
        } catch (error) {
          cached.close()
          if (error?.code === 'ESTORAGE' || /磁盘身份已变化|文件记录已变化|此位置暂不能统计/.test(error?.message || '')) throw error
        }
      }
    }
  }
  const options = { signal: controller.signal, describeRows: false,
    onProgress: progress => parentPort.postMessage({ type: 'progress', progress }) }
  result = reader ? await require('./indexed-capacity').scanIndexedCapacity(reader, workerData.root, options) : await scanCapacity(workerData.root, options)
  if (reader) { result.scannedAt = reader.state.scannedAt; result.source = 'unified'; result.unreadable = Math.max(result.unreadable, reader.state.unreadable); result.partial ||= reader.state.partial; result.excludedRoots = reader.state.excludedRoots || [] }
  const { roots, ...summary } = result
  parentPort.postMessage({ type: 'done', result: { ...summary, roots: page(result.root).children, rootCount: roots.length, treeCompacted: true } })
  if (cacheFilename && !result.cancelled && !controller.signal.aborted && !disposed) {
    setImmediate(() => {
      if (disposed || controller.signal.aborted) return
      try { require('./capacity-cache').writeCapacityCache(cacheFilename, cacheStamp, rootKey, result, () => disposed || controller.signal.aborted) } catch {}
    })
  }
  } catch (error) { cacheReader?.close(); cacheReader = null; reader?.close(); reader = null; throw error }
}
run().catch(error => { parentPort.postMessage({ type: 'error', error: error.message, code: error.code }); parentPort.close() })
