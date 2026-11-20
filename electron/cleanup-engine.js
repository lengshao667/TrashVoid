const fsp = require('node:fs/promises')
const path = require('node:path')
const { storageContext } = require('./cloud-storage')
const { inspectPlainPath, validateFileSnapshot, fileIdentity, sameIdentity, statTimeMs, prepareIgnoredExclusions } = require('./file-operation-guard')
const { storageFailure } = require('./file-storage-state')
const { PERMISSION_SKIP_REASON, isPermissionDenied, skippedEntry } = require('./cleanup-skips')

function normalize(targetPath) {
  return path.win32.normalize(targetPath).replace(/[\\/]$/, '').toLowerCase()
}

function isSameOrInside(targetPath, rootPath) {
  const target = normalize(targetPath)
  const root = normalize(rootPath)
  return target === root || target.startsWith(`${root}\\`)
}

async function validateCleanupTarget(item, exclusions = [], { details = false } = {}) {
  if (typeof item.path !== 'string' || !path.isAbsolute(item.path)) return false
  if (storageContext(item.path)) return false
  const targetStat = await fsp.lstat(item.path)
  if (targetStat.isSymbolicLink()) return false
  if (item.fileIdentity) await validateFileSnapshot(item, exclusions)
  else await inspectPlainPath(item.path, exclusions)
  if (!item.ruleId) return details ? { stat: targetStat } : true
  if (typeof item.ruleRoot !== 'string' || !path.isAbsolute(item.ruleRoot)) return false
  if (!isSameOrInside(item.path, item.ruleRoot)) return false
  if (!require('./scanner').ruleAllowsFile(item, path.basename(item.path), path.relative(item.ruleRoot, item.path))) return false

  const rootStat = await fsp.lstat(item.ruleRoot)
  if (rootStat.isSymbolicLink()) return false
  const [realRoot, realTarget] = await Promise.all([
    fsp.realpath(item.ruleRoot),
    fsp.realpath(item.path)
  ])
  return isSameOrInside(realTarget, realRoot) ? (details ? { stat: targetStat } : true) : false
}

async function trashSafeItems(items, trashItem, onProgress, options = {}) {
  const context = await require('./file-action-context').canonicalActionContext({ exclusions: options.exclusions || [] })
  const exclusions = prepareIgnoredExclusions(context.exclusions)
  const allowCaution = options.allowCaution === true
  // "direct" deletes for good instead of moving to the recycle bin. Cautious
  // items stay recycle-only: a permanent delete must never be the fast path
  // for something we are not sure about.
  const direct = options.deleteMode === 'direct'
  if (direct && typeof options.deleteItem !== 'function') throw Error('永久删除组件没有加载成功，请重新打开 TrashVoid。')
  const remove = direct ? options.deleteItem : trashItem
  const doneStatus = direct ? 'deleted' : 'trashed'
  const finished = ['trashed', 'deleted']
  const runningProcessNames = options.runningProcessNames
  const runningServiceNames = options.runningServiceNames
  // A file the current account cannot remove is reported as skipped and left in
  // place; cleanup never asks Windows for administrator rights.
  const skipped = []
  const results = []
  let cancelled = false
  const canContinue = async () => {
    if (!options.shouldContinue) return true
    try { if (await options.shouldContinue()) return true } catch {}
    cancelled = true
    return false
  }
  const pushResult = (item, result) => {
    const detailedResult = {
      id: item.id,
      name: item.name || path.basename(item.path),
      path: item.path,
      ...result
    }
    results.push(detailedResult)
    try {
      onProgress?.({
        completed: results.length,
        total: items.length,
        itemId: item.id,
        name: item.name || path.basename(item.path),
        status: detailedResult.status,
        count: detailedResult.count,
        bytes: detailedResult.bytes
      })
    } catch {
      // Progress feedback must never interrupt the cleanup itself.
    }
  }

  // Move the public continues to returns so this body can run as a task.
  const processItem = async (item) => {
    if (!await canContinue()) return null
    const softwareStateUnknown = item.requiresSoftwareClosed && runningProcessNames == null
    const requiredSoftwareRunning = item.requiresSoftwareClosed && item.processNames?.some((name) => (
      runningProcessNames?.has(String(name).toLowerCase())
    ))
    if (softwareStateUnknown || requiredSoftwareRunning) {
      return { id: item.id, status: 'software-running', count: 0, bytes: 0 }
    }
    const serviceStateUnknown = item.requiresServicesStopped && runningServiceNames == null
    const requiredServiceRunning = item.requiresServicesStopped && item.serviceNames?.some((name) => (
      runningServiceNames?.has(String(name).toLowerCase())
    ))
    if (serviceStateUnknown || requiredServiceRunning) {
      return { id: item.id, status: 'service-running', count: 0, bytes: 0 }
    }
    const riskAllowed = item.risk === 'safe' || (!direct && allowCaution && item.risk === 'caution')
    if (!riskAllowed || item.type !== 'cache') {
      return { id: item.id, status: 'blocked', count: 0, bytes: 0 }
    }

    let validated
    try {
      validated = await validateCleanupTarget(item, exclusions, { details: true })
      if (!validated) {
        return { id: item.id, status: 'unsafe-path', count: 0, bytes: 0 }
      }
    } catch (error) {
      return { id: item.id, status: error.code === 'ESTORAGE' ? 'unsafe-path' : 'unreadable', count: 0, bytes: 0, reason: storageFailure(error) }
    }

    if (item.itemKind === 'file' || item.itemKind === 'directory') {
      let skippedPath = item.path
      try {
        const stat = validated.stat
        if (item.ruleMinAgeHours > 0) {
          if (!stat.isFile()) return { id: item.id, status: 'blocked', count: 0, bytes: 0, reason: '文件夹内的保留时间无法逐项确认，本次已保留。' }
          const ageMs = Date.now() - stat.mtimeMs
          if (ageMs < item.ruleMinAgeHours * 60 * 60 * 1000) {
            return { id: item.id, status: 'too-new', count: 0, bytes: 0 }
          }
        }
        if (!await canContinue()) return null
        // The list was built from an earlier scan; a file swapped in while we
        // waited must not inherit this item's decision.
        const actual = item.fileIdentity
          ? await validateFileSnapshot(item, exclusions)
          : await inspectPlainPath(item.path, exclusions)
        const current = await fsp.lstat(actual.target, { bigint: true })
        if (current.isSymbolicLink() || !sameIdentity(current, actual.fileIdentity)) throw Object.assign(new Error('文件已经变化，请重新扫描。'), { code: 'ESTALE' })
        if (item.ruleMinAgeHours > 0 && !current.isFile()) return { id: item.id, status: 'blocked', count: 0, bytes: 0, reason: '文件夹内的保留时间无法逐项确认，本次已保留。' }
        if (item.ruleMinAgeHours > 0 && Date.now() - statTimeMs(current) < item.ruleMinAgeHours * 60 * 60 * 1000) {
          return { id: item.id, status: 'too-new', count: 0, bytes: 0 }
        }
        skippedPath = actual.target
        await remove(actual.target, actual.fileIdentity)
        return {
          id: item.id,
          status: doneStatus,
          count: 1,
          bytes: current.isFile() ? Number(current.size) : item.bytes || 0,
          trashedPaths: [actual.target]
        }
      } catch (error) {
        if (isPermissionDenied(error)) {
          return { id: item.id, status: 'skipped', count: 0, bytes: 0, skippedEntries: [skippedEntry(skippedPath, PERMISSION_SKIP_REASON)] }
        }
        return { id: item.id, status: 'unreadable', count: 0, bytes: 0, reason: storageFailure(error) }
      }
    }

    let entries
    try {
      entries = await fsp.readdir(item.path, { withFileTypes: true })
    } catch (error) {
      return { id: item.id, status: 'unreadable', count: 0, bytes: 0, reason: storageFailure(error) }
    }

    let count = 0
    let bytes = 0
    let failed = 0
    let failureReason = ''
    const trashedPaths = []
    const childSkips = []

    for (const entry of entries) {
      if (!await canContinue()) break
      const childPath = path.join(item.path, entry.name)
      let childBytes = 0
      try {
        if (!await validateCleanupTarget({ ...item, path: childPath }, exclusions)) {
          failed += 1
          continue
        }
        const stat = await fsp.stat(childPath)
        childBytes = stat.isFile() ? stat.size : 0
        if (item.ruleMinAgeHours > 0 && (!stat.isFile() || Date.now() - stat.mtimeMs < item.ruleMinAgeHours * 60 * 60 * 1000)) {
          failed += 1; failureReason ||= '部分文件或文件夹尚未确认符合保留时间，已保留。'; continue
        }
        const childSnapshot = stat.isFile() ? { ...item, path: childPath, bytes: stat.size, mtimeMs: stat.mtimeMs, fileIdentity: fileIdentity(stat) } : { ...item, path: childPath }
        if (!await canContinue()) break
        if (!await validateCleanupTarget(childSnapshot, exclusions)) throw Object.assign(new Error('路径已经变化，请重新扫描。'), { code: 'ESTALE', storageMessage: '路径已经变化，请重新扫描。' })
        const actual = await inspectPlainPath(childPath, exclusions)
        if (item.ruleMinAgeHours > 0) {
          const current = await fsp.lstat(actual.target, { bigint: true })
          if (current.isSymbolicLink() || !sameIdentity(current, actual.fileIdentity)) throw Object.assign(new Error('文件已经变化，请重新扫描。'), { code: 'ESTALE' })
          if (!current.isFile() || Date.now() - statTimeMs(current) < item.ruleMinAgeHours * 60 * 60 * 1000) {
            failed += 1; failureReason ||= '部分文件或文件夹尚未确认符合保留时间，已保留。'; continue
          }
        }
        await remove(actual.target, actual.fileIdentity)
        count += 1
        bytes += stat.isFile() ? stat.size : 0
        trashedPaths.push(actual.target)
      } catch (error) {
        if (isPermissionDenied(error)) {
          childSkips.push({ path: childPath, bytes: childBytes })
          continue
        }
        failed += 1
        if (error.code || error.storageMessage) failureReason ||= storageFailure(error)
      }
    }

    const status = cancelled ? 'cancelled'
      : failed > 0 ? 'partial'
        : childSkips.length ? (count > 0 ? 'partial' : 'skipped')
          : doneStatus
    return {
      id: item.id,
      status,
      count,
      bytes,
      failed,
      ...(failureReason ? { reason: failureReason } : {}),
      trashedPaths,
      ...(childSkips.length ? { skippedEntries: childSkips.map((child) => skippedEntry(child.path, PERMISSION_SKIP_REASON)) } : {})
    }
  }

  // Whole-file batches dominate cleanup, and each trash operation waits on the OS.
  // Running a few at a time keeps a 10k-file list from taking ten minutes while the
  // per-file validation stays identical.
  // A cancel signal has to land between two files, so anything that can be
  // stopped keeps the original one-at-a-time order.
  const stoppable = typeof options.shouldContinue === 'function'
  const size = stoppable ? 1 : Number.isInteger(options.concurrency) && options.concurrency > 0 ? Math.min(16, options.concurrency) : 6
  let pendingPaths = []
  const syncMovedPaths = async () => {
    if (!pendingPaths.length || typeof options.afterTrash !== 'function') return
    const paths = pendingPaths
    pendingPaths = []
    try { await options.afterTrash(paths) } catch {}
  }
  for (let start = 0; start < items.length; start += size) {
    const slice = items.slice(start, start + size)
    const produced = await Promise.all(slice.map(async item => {
      try {
        return await processItem(item)
      } catch (error) {
        return { id: item.id, status: error.code === 'ESTORAGE' ? 'unsafe-path' : 'unreadable', count: 0, bytes: 0, reason: storageFailure(error) }
      }
    }))
    for (let index = 0; index < slice.length; index += 1) {
      if (!produced[index]) { cancelled = true; break }
      pushResult(slice[index], produced[index])
    }
    if (typeof options.afterTrash === 'function') {
      for (const result of produced) for (const target of result?.trashedPaths || []) pendingPaths.push(target)
    }
    if (cancelled) break
  }
  // Permission failures are reported as skipped items; the files stay in place.
  for (const result of results) {
    for (const entry of result.skippedEntries || []) skipped.push(entry)
    delete result.skippedEntries
  }
  await syncMovedPaths()

  return {
    cancelled,
    results,
    skipped,
    count: results.reduce((sum, result) => sum + result.count, 0),
    bytes: results.reduce((sum, result) => sum + result.bytes, 0),
    failed: results.reduce((sum, result) => {
      if (typeof result.failed === 'number') return sum + result.failed
      if (finished.includes(result.status) || result.status === 'skipped') return sum
      return sum + 1
    }, 0)
  }
}

async function trashExplicitFiles(filePaths, trashItem) {
  const results = []
  for (const filePath of filePaths) {
    try {
      await inspectPlainPath(filePath)
      const stat = await fsp.stat(filePath)
      await trashItem(filePath)
      results.push({ path: filePath, status: 'trashed', bytes: stat.isFile() ? stat.size : 0 })
    } catch {
      results.push({ path: filePath, status: 'failed', bytes: 0 })
    }
  }
  return {
    results,
    count: results.filter((result) => result.status === 'trashed').length,
    bytes: results.reduce((sum, result) => sum + result.bytes, 0),
    failed: results.filter((result) => result.status !== 'trashed').length
  }
}

function selectDuplicateFilesToTrash(files, keepPath) {
  if (!Array.isArray(files) || files.length < 2) return null
  if (typeof keepPath !== 'string' || !files.includes(keepPath)) return null
  return files.filter((filePath) => filePath !== keepPath)
}

module.exports = { trashSafeItems, trashExplicitFiles, selectDuplicateFilesToTrash, validateCleanupTarget }
