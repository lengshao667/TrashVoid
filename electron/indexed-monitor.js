const fs = require('node:fs/promises')
const { openMonitorDatabase, beginSnapshot, finishSnapshot, inside } = require('./disk-monitor-store')

async function scanIndexedMonitor(index, { root, database, excluded = [], signal, onProgress = () => {}, refresh = false }) {
  const snapshot = await require('./unified-runtime').waitForIndex(index, root, signal, { refresh })
  const release = index.retain(snapshot)
  let db
  try {
    db = openMonitorDatabase(database)
    const record = beginSnapshot(db)
    const reader = require('./unified-index-store').indexReader(snapshot.filename)
    let unknown
    try { unknown = reader.issues().map(issue => issue.path) } finally { reader.close() }
    let files = 0, directories = snapshot.state.directories
    // The record database changes on every scan. It is app bookkeeping, not user growth.
    const internalRecords = require('node:path').dirname(snapshot.filename)
    for await (const row of index.files(root, root, { snapshot })) {
      if (signal?.aborted) throw Error('磁盘检查已停止，原记录未改变。')
      if (inside(row.path, internalRecords) || excluded.some(prefix => inside(row.path, prefix))) continue
      const identity = row.fileIdentity.ino !== '0' ? `${row.fileIdentity.dev}:${row.fileIdentity.ino}:${row.birthtimeNs}` : 'path:' + row.path.toLowerCase()
      record(row.path, row.bytes, identity)
      if (++files % 256 === 0) onProgress({ phase: '正在比较上次记录', files, directories, unreadable: unknown.length })
    }
    if (signal?.aborted) throw Error('磁盘检查已停止，原记录未改变。')
    let usedBytes = null
    try { const stat = await fs.statfs(root); usedBytes = Math.max(0, (Number(stat.blocks) - Number(stat.bavail)) * Number(stat.bsize)) } catch {}
    // Keep the existing monitor identity format so an engine migration cannot erase history.
    const rootIdentity = snapshot.state.rootIdentity.split(':').slice(0, 2).join(':')
    const result = finishSnapshot(db, { root, rootIdentity, at: Date.parse(snapshot.state.scannedAt), usedBytes, uncertain: unknown, signal })
    return { ...result, files, directories, source: 'unified' }
  } catch (error) { try { db?.exec('ROLLBACK') } catch {}; throw error }
  finally { db?.close(); release() }
}
module.exports = { scanIndexedMonitor }
