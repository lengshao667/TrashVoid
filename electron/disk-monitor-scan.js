const fs = require('node:fs/promises')
const path = require('node:path')
const { inspectStoragePath, readWindowsPathStates, stateDecision } = require('./file-storage-state')
const { inside, openMonitorDatabase, beginSnapshot, finishSnapshot } = require('./disk-monitor-store')
const { monitorFileKey } = require('./disk-monitor-identity')

async function scanMonitor({ root, database, excluded = [], storageRoots = [], signal, onProgress = () => {},
  maxFiles = 2000000, maxMs = 600000, probe = inspectStoragePath, readStates = readWindowsPathStates, io = fs, clock = Date.now, isCancelled = () => false }) {
  const start = clock(), unknown = [], queue = [root]
  const blocked = target => excluded.some(prefix => inside(target, prefix))
  const remote = target => storageRoots.some(item => inside(target, item.path))
  const rootDecision = await probe(root)
  if (!rootDecision.allowed) throw Error(rootDecision.message || '此磁盘暂时无法读取。')
  const rootStat = await io.lstat(root, { bigint: true })
  if (!rootStat.isDirectory() || rootStat.isSymbolicLink()) throw Error('磁盘位置无效。')
  const db = openMonitorDatabase(database)
  let files = 0, directories = 0, lastProgress = 0
  const check = () => {
    if (signal?.aborted || isCancelled()) throw Error('磁盘检查已停止，原记录未改变。')
    if (files > maxFiles || clock() - start > maxMs) throw Error('本次检查达到上限，原记录未改变；可稍后重试。')
    if (unknown.length > 2000) throw Error('太多位置无法读取，原记录未改变。')
  }
  try {
    const record = beginSnapshot(db)
    const progress = () => {
      if (clock() - lastProgress > 350) { onProgress({ files, directories, unreadable: unknown.length }); lastProgress = clock() }
    }
    // A batch may span several small directories. Every path gets a fresh
    // native ancestry check; do not cache a prior safe/local verdict.
    let pending = []
    const flush = async () => {
      check()
      const batch = pending; pending = []
      const eligible = []
      for (const item of batch) {
        if (blocked(item.target)) continue
        if (remote(item.target) || item.entry.isSymbolicLink()) { unknown.push(item.target); continue }
        eligible.push(item)
      }
      let states
      if (eligible.length && process.platform === 'win32' && probe === inspectStoragePath) states = await readStates(eligible.map(item => item.target))
      const candidates = []
      for (let index = 0; index < eligible.length; index++) {
        check()
        const { entry, target } = eligible[index]
        if (states && !stateDecision(states[index]).allowed) { unknown.push(target); continue }
        if (entry.isDirectory()) { queue.push(target); continue }
        if (entry.isFile()) candidates.push(target)
      }
      for (let offset = 0; offset < candidates.length; offset += 16) {
        check()
        const observations = await Promise.all(candidates.slice(offset, offset + 16).map(async target => {
          try { return { target, stat: await io.lstat(target, { bigint: true }) } }
          catch { return { target } }
        }))
        for (const { target, stat } of observations) {
          check()
          if (!stat || !stat.isFile() || stat.isSymbolicLink()) { unknown.push(target); continue }
          const bytes = Number(stat.size)
          if (!Number.isSafeInteger(bytes) || bytes < 0) { unknown.push(target); continue }
          const identity = monitorFileKey(stat, target)
          record(target, bytes, identity); files++
        }
      }
      progress()
      await new Promise(resolve => setImmediate(resolve))
    }
    while (queue.length || pending.length) {
      check()
      if (!queue.length) { await flush(); continue }
      const folder = queue.pop()
      if (blocked(folder)) continue
      if (remote(folder)) { unknown.push(folder); continue }
      let entries
      try {
        const decision = folder === root ? rootDecision : await probe(folder)
        if (!decision.allowed) { unknown.push(folder); continue }
        const stat = await io.lstat(folder)
        if (!stat.isDirectory() || stat.isSymbolicLink()) { unknown.push(folder); continue }
        entries = await io.readdir(folder, { withFileTypes: true })
      } catch { unknown.push(folder); continue }
      directories++
      if (unknown.length > 2000) throw Error('太多位置无法读取，原记录未改变。')
      for (const entry of entries) {
        check()
        pending.push({ entry, target: path.join(folder, entry.name) })
        if (pending.length === 128) await flush()
      }
      if (!queue.length && pending.length) await flush()
      progress()
      await new Promise(resolve => setImmediate(resolve))
    }
    if (unknown.length > 2000) throw Error('太多位置无法读取，原记录未改变。')
    check()
    const finalRoot = await io.lstat(root, { bigint: true })
    if (`${finalRoot.dev}:${finalRoot.ino}` !== `${rootStat.dev}:${rootStat.ino}`) throw Error('磁盘已变化，原记录未改变。')
    let usedBytes = null
    try { const stat = await io.statfs(root); usedBytes = Math.max(0, (Number(stat.blocks) - Number(stat.bavail)) * Number(stat.bsize)) } catch {}
    const result = finishSnapshot(db, { root, rootIdentity: `${rootStat.dev}:${rootStat.ino}`, at: clock(), usedBytes, uncertain: unknown, signal, isCancelled })
    return { ...result, files, directories }
  } catch (error) { try { db.exec('ROLLBACK;') } catch {}; throw error }
  finally { db.close() }
}
module.exports = { scanMonitor }
