const fs = require('node:fs/promises')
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
    const internalRecords = require('node:path').dirname(snapshot.filename)
    const excludedPath = insideMatcher([internalRecords, ...excluded])
    for (const row of reader.monitorFiles(root)) {
      check()
      processed++
      if (!excludedPath(row.path)) { record(row.path, row.bytes, row.identity); files++ }
      if (processed % 256 === 0) {
        onProgress({ phase: '正在比较上次记录', files, directories, workDone: processed, workTotal: totalFiles, unreadable: unknown.length })
        await new Promise(resolve => setImmediate(resolve))
      }
    }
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
