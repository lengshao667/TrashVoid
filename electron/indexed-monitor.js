const fs = require('node:fs/promises')
const path = require('node:path')
const { openMonitorDatabase, beginSnapshot, finishSnapshot, insideMatcher } = require('./disk-monitor-store')

async function scanIndexedMonitor(index, options) {
  const { root, signal, refresh = false, compareSnapshot } = options
  const snapshot = await require('./unified-runtime').waitForIndex(index, root, signal, { refresh })
  const release = index.retain(snapshot)
  try {
    // The desktop service runs the synchronous SQLite work in its existing worker.
    return await (compareSnapshot ? compareSnapshot(snapshot) : compareIndexedSnapshot({ ...options, snapshot }))
  } finally { release() }
}

async function compareIndexedSnapshot({ snapshot, root, database, excluded = [], signal, isCancelled = () => false, onProgress = () => {} }) {
  let db, reader
  const check = () => { if (signal?.aborted || isCancelled()) throw Error('磁盘检查已停止，原记录未改变。') }
  try {
    check()
    reader = require('./unified-index-store').indexReader(snapshot.filename)
    db = openMonitorDatabase(database)
    const record = beginSnapshot(db)
    const unknown = reader.issues().map(issue => issue.path)
    let files = 0, processed = 0, directories = snapshot.state.directories
    const totalFiles = Number(snapshot.state.files) || 0
    // The record database changes on every scan. It is app bookkeeping, not user growth.
    const internalRecords = path.dirname(snapshot.filename)
    const excludedList = [internalRecords, ...excluded]
    const excludedPath = insideMatcher(excludedList)
    const normalizePath = value => process.platform === 'win32' ? path.resolve(value).toLowerCase() : path.resolve(value)
    const excludedAncestors = new Set()
    for (const target of excludedList) {
      let cursor = path.dirname(normalizePath(target))
      while (cursor) {
        excludedAncestors.add(cursor)
        const parent = path.dirname(cursor)
        if (parent === cursor) break
        cursor = parent
      }
    }
    const folderDecision = new Map()
    const folderTargetId = new Map()
    let lastProgress = 0
    for (const row of reader.monitorFolderEntries(root)) {
      check()
      processed++
      let mode = folderDecision.get(row.folderId)
      if (mode === undefined) {
        mode = excludedPath(row.directory) ? 2 : excludedAncestors.has(normalizePath(row.directory)) ? 1 : 0
        folderDecision.set(row.folderId, mode)
      }
      if (mode === 0 || (mode === 1 && !excludedPath(path.join(row.directory, row.name)))) {
        let dstId = folderTargetId.get(row.folderId)
        if (dstId === undefined) {
          dstId = record.resolveFolder(row.directory)
          folderTargetId.set(row.folderId, dstId)
        }
        record.entryById(dstId, row.name, row.bytes, row.identity)
        files++
      }
      if (processed === 256 || processed % 4096 === 0) {
        const now = Date.now()
        if (processed === 256 || now - lastProgress >= 80) {
          lastProgress = now
          onProgress({ phase: '正在比较上次记录', files, directories, workDone: processed, workTotal: totalFiles, unreadable: unknown.length })
        }
        await new Promise(resolve => setImmediate(resolve))
      }
    }
    record.flush()
    check()
    let usedBytes = null
    try { const stat = await fs.statfs(root); usedBytes = Math.max(0, (Number(stat.blocks) - Number(stat.bavail)) * Number(stat.bsize)) } catch {}
    // Keep the existing monitor identity format so an engine migration cannot erase history.
    const rootIdentity = snapshot.state.rootIdentity.split(':').slice(0, 2).join(':')
    onProgress({ phase: '正在核对变化并保存记录', files, directories, unreadable: unknown.length })
    const result = finishSnapshot(db, { root, rootIdentity, at: Date.parse(snapshot.state.scannedAt), usedBytes, uncertain: unknown, signal, isCancelled })
    return { ...result, files, directories, source: 'unified' }
  } catch (error) { try { db?.exec('ROLLBACK') } catch {}; throw error }
  finally { reader?.close(); db?.close() }
}
module.exports = { scanIndexedMonitor, compareIndexedSnapshot }
