const fs = require('node:fs/promises')
const { inspectStoragePath, readWindowsPathStates, stateDecision } = require('./file-storage-state')
const { stateOf, inside, monitorEvidence } = require('./disk-monitor-store')
const { monitorFileKey, monitorGroupKey } = require('./disk-monitor-identity')
const { storageContext } = require('./cloud-storage')

async function verifyMonitorView(db, input, result, { details = false, now = Date.now(), io = fs, probe = inspectStoragePath, readStates = readWindowsPathStates } = {}) {
  const state = stateOf(db), entries = details ? result.items : result.groups
  if (!state || !entries?.length) return result
  const hide = message => ({ ...result, ...(details ? { items: [], liveHiddenItems: entries.length } : { groups: [], liveHiddenGroups: entries.length }), verificationMessage: message })
  try {
    const rootDecision = await probe(state.root)
    if (!rootDecision.allowed) return hide('磁盘暂时无法核实，原记录已保留，请确认连接后重新检查。')
    const root = await io.lstat(state.root, { bigint: true })
    if (!root.isDirectory() || root.isSymbolicLink() || `${root.dev}:${root.ino}` !== state.rootIdentity) return hide('磁盘位置已变化，原记录已保留，请重新检查。')
  } catch { return hide('磁盘暂时无法核实，原记录已保留，请确认连接后重新检查。') }
  const candidates = details ? result.items : result.verificationEvidence ?? monitorEvidence(db, input, result.groups, now)
  const valid = new Set()
  for (let offset = 0; offset < candidates.length; offset += 128) {
    const batch = candidates.slice(offset, offset + 128).filter(item => inside(item.path, state.root) && !storageContext(item.path) && typeof item.fileKey === 'string' && !item.fileKey.startsWith('path:'))
    if (!batch.length) continue
    let decisions
    try { decisions = probe === inspectStoragePath ? (await readStates(batch.map(item => item.path))).map(stateDecision) : await Promise.all(batch.map(item => probe(item.path))) }
    catch { decisions = batch.map(() => ({ allowed: false })) }
    for (let start = 0; start < batch.length; start += 16) {
      await Promise.all(batch.slice(start, start + 16).map(async (item, index) => {
        if (!decisions[start + index]?.allowed) return
        try {
          const stat = await io.lstat(item.path, { bigint: true })
          if (stat.isFile() && !stat.isSymbolicLink() && stat.size > 0n && stat.ino > 0n && monitorFileKey(stat, item.path) === item.fileKey) valid.add(item.path + '\0' + item.fileKey)
        } catch {}
      }))
    }
  }
  if (details) {
    const items = result.items.filter(item => valid.has(item.path + '\0' + item.fileKey)).map(({ fileKey, ...item }) => item)
    return { ...result, items, liveHiddenItems: result.items.length - items.length }
  }
  const visibleGroups = new Set(candidates.filter(item => valid.has(item.path + '\0' + item.fileKey)).map(monitorGroupKey))
  const sampled = new Map()
  for (const item of candidates) { const key = monitorGroupKey(item); sampled.set(key, (sampled.get(key) || 0) + 1) }
  const pending = result.groups.filter(group => {
    const key = monitorGroupKey(group)
    // Eight missing samples cannot establish that every file in a larger folder is gone.
    return !visibleGroups.has(key) && group.kind === 'folder' && group.count > (sampled.get(key) || 0) && inside(group.path, state.root) && !storageContext(group.path)
  })
  const confirmed = new Set()
  for (let offset = 0; offset < pending.length; offset += 128) {
    const batch = pending.slice(offset, offset + 128)
    let decisions
    try {
      decisions = probe === inspectStoragePath ? (await readStates(batch.map(group => group.path))).map(stateDecision) : null
    } catch {}
    for (let start = 0; start < batch.length; start += 16) {
      await Promise.all(batch.slice(start, start + 16).map(async (group, index) => {
        try {
          const decision = decisions ? decisions[start + index] : await probe(group.path)
          if (!decision?.allowed) return
          const stat = await io.lstat(group.path)
          if (stat.isDirectory() && !stat.isSymbolicLink()) confirmed.add(group)
        } catch {}
      }))
    }
  }
  const groups = result.groups.flatMap(group => visibleGroups.has(monitorGroupKey(group)) ? [group]
    : confirmed.has(group) ? [{ ...group, verificationPending: true }] : [])
  return { ...result, groups, liveHiddenGroups: result.groups.length - groups.length,
    livePendingGroups: groups.filter(group => group.verificationPending).length }
}
module.exports = { verifyMonitorView }
