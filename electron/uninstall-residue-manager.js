const fs = require('node:fs/promises')
const path = require('node:path').win32
const { randomUUID, createHash } = require('node:crypto')
const { storageContext } = require('./cloud-storage')
const { inspectStoragePath, assertLocalStoragePath } = require('./file-storage-state')
const { fileIdentity } = require('./file-operation-guard')
const { normalize, inside, rootProblem, statStamp, rootStamp, sameStamp, noLinks, scanTree, classifyFile, validRegistrySnapshot, referenceTarget, registryFingerprint } = require('./uninstall-residue-policy')

async function digestFile(target, expectedStamp, filesystem = fs) {
  if (storageContext(target)) throw new Error('同步盘或网络盘内容不读取正文，也不作为残留清理。')
  await assertLocalStoragePath(target)
  const handle = await filesystem.open(target, 'r')
  try {
    const before = await handle.stat({ bigint: true })
    if (!before.isFile() || (expectedStamp && !sameStamp(statStamp(before), expectedStamp))) throw new Error('文件已经变化。')
    const hash = createHash('sha256'), buffer = Buffer.alloc(256 * 1024)
    let offset = 0
    while (true) {
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, offset)
      if (!bytesRead) break
      hash.update(buffer.subarray(0, bytesRead)); offset += bytesRead
    }
    if (!sameStamp(statStamp(before), statStamp(await handle.stat({ bigint: true })))) throw new Error('文件在核对期间发生变化。')
    return hash.digest('hex')
  } finally { await handle.close() }
}

function registryOwned(snapshot, root) {
  if (!validRegistrySnapshot(snapshot) || !inside(referenceTarget(snapshot), root)) return false
  const extraPath = snapshot.values.find(value => value.name.toLowerCase() === 'path')
  return !extraPath || extraPath.value.split(';').filter(Boolean).every(value => inside(value.trim().replace(/^"|"$/g, ''), root))
}
function publicItem(item) {
  return { id: item.id, kind: item.kind, name: item.name, target: item.target, bytes: item.bytes, selectable: item.selectable, reason: item.reason }
}
function publicRecovery(record) {
  const cleaned = record.items.filter(item => ['cleaned', 'prepared', 'restored'].includes(item.state))
  return { id: record.id, name: record.app.name, createdAt: record.createdAt, files: cleaned.filter(item => item.kind === 'file').length,
    registry: cleaned.filter(item => item.kind !== 'file').length, pending: cleaned.filter(item => item.state !== 'restored').length,
    restored: cleaned.filter(item => item.state === 'restored').length, incomplete: record.items.some(item => item.state === 'prepared') }
}

function createUninstallResidueManager({ registry, store, listRegisteredApps, listExclusions = async () => [], trashItem, afterTrash = () => {},
  captureRecycleBinState, findNewRecycleItems, restoreRecycleBinItems, filesystem = fs, storageProbe = inspectStoragePath,
  hashFile = (target, stamp) => digestFile(target, stamp, filesystem), now = Date.now,
  operationBusy = () => false, onChanged = async () => {}, scanOptions = {}, scanDirectory }) {
  const plans = new Map()
  let working = false
  const tree = (root, signal) => scanDirectory ? scanDirectory(root, { signal }) : scanTree(root, { filesystem, storageProbe, ...scanOptions, fresh: true, signal })
  const check = signal => { if (signal?.aborted) throw Object.assign(Error('应用目录检查已停止，未启动后续处理。'), { code: 'ABORT_ERR' }) }
  async function missing(target) {
    try { await filesystem.lstat(target); return false } catch (error) { return error.code === 'ENOENT' }
  }
  async function currentOwner(record, ignoreSelf = false) {
    const registered = await listRegisteredApps(), exclusions = await listExclusions()
    if (!ignoreSelf && registered.some(item => item.registryKey === record.registryKey || String(item.name || '').toLowerCase() === String(record.name || '').toLowerCase())) throw new Error('应用仍在安装清单中或已经重新安装，已停止残留处理。')
    const problem = rootProblem(record, registered, exclusions, { ignoreSelf })
    if (problem) throw new Error(problem)
    return { registered, exclusions }
  }
  async function capture(record, { signal } = {}) {
    try {
      check(signal)
      await currentOwner(record, true)
      check(signal)
      const parts = await Promise.allSettled([tree(record.location, signal), registry.capture(record)])
      check(signal)
      if (parts[0].status === 'rejected' && parts[0].reason.code === 'ABORT_ERR') throw parts[0].reason
      return { root: record.location, capturedAt: now(),
        tree: parts[0].status === 'fulfilled' ? parts[0].value : { files: [], partial: true, rootStamp: null },
        registry: parts[1].status === 'fulfilled' ? parts[1].value : [],
        warnings: parts.flatMap((result, index) => result.status === 'rejected' ? [index ? '卸载前登记快照未能完整读取。' : '卸载前文件快照未能完整读取。'] : []) }
    } catch (error) { check(signal); if (error.code === 'ABORT_ERR') throw error; return { root: record.location, blocked: error.message, tree: { files: [], partial: true }, registry: [], warnings: [] } }
  }
  async function sameRoot(record, baseline) {
    if (!baseline?.tree?.rootStamp || !await noLinks(record.location, { filesystem, storageProbe })) return false
    const stat = await filesystem.lstat(record.location, { bigint: true })
    if (!stat.isDirectory()) return false
    if (String(baseline.tree.rootStamp[2]).startsWith('ns:')) return sameStamp(rootStamp(stat), baseline.tree.rootStamp)
    // Old recovery journals remain usable only where their numeric identity was
    // lossless. Never reconstruct a rounded 64-bit identity to authorize a move.
    if (![stat.dev, stat.ino].every(value => Number.isSafeInteger(Number(value)))) return false
    const legacy = await filesystem.lstat(record.location)
    if (String(legacy.dev) !== String(stat.dev) || String(legacy.ino) !== String(stat.ino)) return false
    return sameStamp(rootStamp(legacy), baseline.tree.rootStamp)
  }
  async function preview(record, baseline, ownerId, { restartRequired = false, signal } = {}) {
    check(signal)
    for (const [key, plan] of plans) if (plan.ownerId === ownerId || plan.expires < now()) plans.delete(key)
    const warnings = [...(baseline?.warnings || [])]
    if (!baseline || baseline.blocked) return { items: [], warnings: [baseline?.blocked || '没有卸载前快照，当前仅能查看位置。'], token: null, name: record.name }
    let exclusions, problem = ''
    try { ({ exclusions } = await currentOwner(record)) } catch (error) { problem = error.message; exclusions = [] }
    if (problem) warnings.push(problem)
    if (restartRequired) warnings.push('卸载需要重启，本次只显示残留，不执行清理。')
    const [treeResult, referenceResult] = await Promise.allSettled([tree(record.location, signal), registry.references(record.location)])
    check(signal)
    if (treeResult.status === 'rejected' && treeResult.reason.code === 'ABORT_ERR') throw treeResult.reason
    const after = treeResult.status === 'fulfilled' ? treeResult.value : { files: [], partial: true }
    if (referenceResult.status === 'rejected') throw referenceResult.reason
    const references = referenceResult.value
    const rootUnchanged = await sameRoot(record, baseline).catch(() => false)
    const legacyPrecision = !String(baseline.tree.rootStamp?.[2]).startsWith('ns:') && after.files.some(file => String(file.stamp[3]).startsWith('ns:'))
    if (legacyPrecision) warnings.push('这份旧文件记录没有保存足够的信息，文件只供查看，不直接清理。')
    if (after.partial || baseline.tree.partial) warnings.push('目录快照不完整，只能处理已在卸载前记录并核对的文件。')
    if (!references.complete) warnings.push('部分运行引用无法核实，文件只供查看。')
    if (references.items?.length) warnings.push('仍有程序、服务或计划任务引用该安装目录，文件只供查看。')
    const beforeFiles = new Map((baseline.tree.files || []).map(item => [normalize(item.path), item]))
    const items = []
    for (const file of after.files) {
      check(signal)
      if (items.length && items.length % 128 === 0) await new Promise(resolve => setImmediate(resolve))
      const policy = classifyFile(file, record, beforeFiles.get(normalize(file.path)), exclusions)
      const reason = problem || (restartRequired ? '等待重启后再核对。' : '') || (legacyPrecision ? '旧记录信息不足，无法确认文件是否改过，本次保留。' : '') || (!rootUnchanged ? '安装目录已变化。' : '') ||
        (!references.complete || references.items?.length ? '仍有运行引用或依赖未核实。' : '') || policy.reason
      items.push({ id: randomUUID(), kind: 'file', name: path.basename(file.path), target: file.path, bytes: file.bytes,
        selectable: policy.selectable && !legacyPrecision && !problem && !restartRequired && rootUnchanged && references.complete && !references.items?.length,
        reason, snapshot: file })
    }
    for (const before of baseline.registry || []) {
      check(signal)
      if (!registryOwned(before, record.location)) { warnings.push('部分登记包含额外配置，已保留。'); continue }
      try {
        const current = await registry.read(before)
        if (!current) continue
        const unchanged = registryFingerprint(current) === registryFingerprint(before)
        const target = referenceTarget(before)
        const absent = await noLinks(target, { filesystem, allowMissing: true }) && await missing(target)
        items.push({ id: randomUUID(), kind: before.kind, name: before.kind === 'registry-value' ? before.values[0].name : path.basename(before.key),
          target: `${before.hive}\\${before.key}${before.kind === 'registry-value' ? ' → ' + before.values[0].name : ''} (${before.view === 'Registry32' ? '32' : '64'} 位视图)`,
          bytes: 0, selectable: !problem && !restartRequired && unchanged && absent,
          reason: problem || (restartRequired ? '等待重启后再核对。' : '') || (!unchanged ? '登记项已经变化。' : !absent ? '引用的程序仍存在或路径无法确认。' : '与卸载前记录一致，且原程序已不存在。'), snapshot: before })
      } catch { warnings.push('部分登记项未能重新核对，已保留。') }
    }
    items.sort((a, b) => Number(b.selectable) - Number(a.selectable) || b.bytes - a.bytes || a.name.localeCompare(b.name, 'zh-CN'))
    check(signal)
    const token = randomUUID()
    plans.set(token, { token, record, baseline, items, ownerId, expires: now() + 10 * 60 * 1000 })
    return { token, name: record.name, items: items.map(publicItem), partial: Boolean(after.partial || baseline.tree.partial), warnings: [...new Set(warnings)] }
  }
  async function validateFile(item, plan) {
    const { exclusions } = await currentOwner(plan.record)
    if (!await sameRoot(plan.record, plan.baseline) || !await noLinks(item.snapshot.path, { filesystem, storageProbe })) throw new Error('文件目录已变化，已保留。')
    const stat = await filesystem.lstat(item.snapshot.path, { bigint: true })
    if (!stat.isFile() || !sameStamp(statStamp(stat), item.snapshot.stamp)) throw new Error('文件已经变化，已保留。')
    const policy = classifyFile({ ...item.snapshot, links: stat.nlink }, plan.record, item.snapshot, exclusions)
    if (!policy.selectable) throw new Error(policy.reason)
    return fileIdentity(stat)
  }
  async function validateRegistry(item, plan) {
    await currentOwner(plan.record)
    if (!registryOwned(item.snapshot, plan.record.location)) throw new Error('登记归属无法确认。')
    const current = await registry.read(item.snapshot), target = referenceTarget(item.snapshot)
    if (!current || registryFingerprint(current) !== registryFingerprint(item.snapshot)) throw new Error('登记已移除或已经变化。')
    if (!await noLinks(target, { filesystem, storageProbe, allowMissing: true }) || !await missing(target)) throw new Error('登记引用的程序仍存在，已保留。')
  }
  async function clean(token, ids, ownerId, progress = () => {}) {
    if (working || operationBusy()) throw new Error('已有卸载、清理或恢复正在进行。')
    const plan = plans.get(token)
    if (!plan || plan.ownerId !== ownerId || plan.expires < now()) throw new Error('残留预览已过期，请重新检查。')
    if (!Array.isArray(ids) || !ids.length || ids.length > 100 || new Set(ids).size !== ids.length) throw new Error('每次请选择 1 至 100 个残留项目。')
    const items = ids.map(id => plan.items.find(item => item.id === id))
    if (items.some(item => !item?.selectable)) throw new Error('所选项目中存在不可清理的内容。')
    working = true; plans.delete(token)
    let journal
    const movedPaths = []
    try {
      await currentOwner(plan.record)
      const fileItems = items.filter(item => item.kind === 'file')
      const references = fileItems.length ? await registry.references(plan.record.location) : { complete: true, items: [] }
      if (!references.complete || references.items?.length) throw new Error('文件仍被引用或依赖检查不完整，已停止处理。')
      let referencesCheckedAt = now()
      const before = fileItems.length ? await captureRecycleBinState() : null
      journal = { version: 1, id: randomUUID(), createdAt: now(), app: { name: plan.record.name, root: plan.record.location, registryKey: plan.record.registryKey },
        baselineRootStamp: plan.baseline.tree.rootStamp, recycleBefore: before,
        items: items.map(item => ({ id: item.id, kind: item.kind, name: item.name, target: item.target, snapshot: item.snapshot, state: 'prepared' })) }
      await store.save(journal)
      let storageFailure = ''
      for (let index = 0; index < items.length; index++) {
        const item = items[index], entry = journal.items[index]
        try { progress({ completed: index, total: items.length, name: item.name }) } catch {}
        try {
          if (item.kind === 'file') {
            const drive = path.parse(item.snapshot.path).root.toLowerCase()
            if (!before?.roots?.some(root => root.toLowerCase().startsWith(drive))) throw new Error('当前磁盘无法建立回收站恢复记录。')
            await validateFile(item, plan)
            entry.hash = await hashFile(item.snapshot.path, item.snapshot.stamp)
            entry.startedAt = now()
            await store.save(journal)
            let expectedIdentity = await validateFile(item, plan)
            if (now() - referencesCheckedAt > 2000) {
              const currentReferences = await registry.references(plan.record.location)
              if (!currentReferences.complete || currentReferences.items?.length) throw new Error('运行引用已变化或无法核实，文件已保留。')
              referencesCheckedAt = now()
              expectedIdentity = await validateFile(item, plan)
            }
            entry.attempted = true
            await trashItem(item.snapshot.path, expectedIdentity)
            movedPaths.push(item.snapshot.path)
            entry.completedAt = now(); entry.state = 'cleaned'; entry.message = '已放入回收站。'
          } else {
            await validateRegistry(item, plan)
            entry.attempted = true
            const result = await registry.remove(item.snapshot)
            entry.state = result.status === 'removed' ? 'cleaned' : 'skipped'
            entry.message = result.status === 'removed' ? '已备份并移除登记。' : '登记已变化或已不存在，未处理。'
          }
        } catch (error) { entry.state = entry.attempted ? 'prepared' : 'skipped'; entry.message = entry.attempted ? '处理结果尚未确认，恢复记录已保留。' : error.message || '未能处理，原内容已保留。' }
        try { await store.save(journal) } catch { storageFailure = '恢复记录更新失败，已停止后续处理；已保存的备份仍可用于恢复。'; break }
        if (entry.attempted && entry.state === 'prepared') { storageFailure = '部分操作结果未确认，已停止后续处理，可从恢复记录核对。'; break }
      }
      const moved = journal.items.filter(item => item.kind === 'file' && item.state === 'cleaned')
      if (moved.length && !storageFailure) {
        try {
          const recovered = await findNewRecycleItems(moved.map(item => item.snapshot.path), before, { deletedAfterMs: journal.createdAt, nowMs: now() })
          for (const entry of moved) entry.recycleItem = recovered.find(item => normalize(item.originalPath) === normalize(entry.snapshot.path) && Number(item.bytes) === Number(entry.snapshot.bytes)) || null
          await store.save(journal)
        } catch { storageFailure = '部分文件的恢复位置尚未核对，恢复时将再次查询回收站。' }
      }
      try { progress({ completed: items.length, total: items.length, name: '' }) } catch {}
      if (journal.items.some(item => item.state === 'cleaned' || item.attempted)) await onChanged().catch(() => {})
      return { backupId: journal.id, cleaned: journal.items.filter(item => item.state === 'cleaned').length,
        skipped: journal.items.filter(item => item.state !== 'cleaned').length, warning: storageFailure,
        results: journal.items.map(item => ({ name: item.name, state: item.state, message: item.message || '未执行，请在恢复记录中核对。' })) }
    } finally { if (movedPaths.length) { try { afterTrash(movedPaths) } catch {} }; working = false }
  }
  async function history() {
    const result = await store.list()
    return { records: result.records.map(publicRecovery), warnings: result.warnings }
  }
  async function restore(id) {
    if (working || operationBusy()) throw new Error('已有卸载、清理或恢复正在进行。')
    working = true
    try {
      const record = await store.read(id), owner = { name: record.app.name, registryKey: record.app.registryKey, location: record.app.root }
      await currentOwner(owner)
      const results = []
      for (const entry of record.items.filter(item => ['cleaned', 'prepared'].includes(item.state))) {
        let status = 'error'
        try {
          await currentOwner(owner)
          if (entry.kind === 'file') {
            if (!inside(entry.snapshot.path, owner.location) || !await noLinks(entry.snapshot.path, { filesystem, storageProbe, allowMissing: true })) throw new Error('unsafe-path')
            if (!await missing(entry.snapshot.path)) status = 'conflict'
            else if (!entry.hash || !await sameRoot(owner, { tree: { rootStamp: record.baselineRootStamp } })) status = 'unsafe-path'
            else {
              let paired = entry.recycleItem
              if (!paired) {
                const found = await findNewRecycleItems([entry.snapshot.path], record.recycleBefore, { deletedAfterMs: entry.startedAt || record.createdAt, nowMs: entry.completedAt || record.createdAt + 5 * 60 * 1000 })
                paired = found.find(item => normalize(item.originalPath) === normalize(entry.snapshot.path) && Number(item.bytes) === Number(entry.snapshot.bytes))
              }
              if (!paired) status = 'missing'
              else if (normalize(paired.originalPath) !== normalize(entry.snapshot.path) || !await noLinks(paired.payloadPath, { filesystem, storageProbe }) || await hashFile(paired.payloadPath) !== entry.hash) status = 'changed'
              else {
                const restored = await restoreRecycleBinItems([paired])
                status = restored.results[0]?.status || 'error'
              }
            }
          } else if (registryOwned(entry.snapshot, owner.location)) status = (await registry.restore(entry.snapshot)).status
          else status = 'unsafe-path'
        } catch { status = 'error' }
        if (['restored', 'partial', 'already-present'].includes(status)) entry.state = 'restored'
        entry.lastRestoreStatus = status
        results.push({ name: entry.name, status })
        await store.save(record)
      }
      await onChanged().catch(() => {})
      return { restored: results.filter(item => ['restored', 'partial', 'already-present'].includes(item.status)).length,
        skipped: results.filter(item => !['restored', 'partial', 'already-present'].includes(item.status)).length, results }
    } finally { working = false }
  }
  return { capture, preview, clean, history, restore, invalidate: () => plans.clear(), busy: () => working }
}
module.exports = { createUninstallResidueManager, digestFile, registryOwned, publicRecovery }
