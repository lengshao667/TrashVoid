const fsp = require('node:fs/promises')
const path = require('node:path')
const { storageContext } = require('./cloud-storage')
const { inspectPlainPath, validateFileSnapshot, fileIdentity } = require('./file-operation-guard')
const { storageFailure } = require('./file-storage-state')

function normalize(targetPath) {
  return path.win32.normalize(targetPath).replace(/[\\/]$/, '').toLowerCase()
}

function isSameOrInside(targetPath, rootPath) {
  const target = normalize(targetPath)
  const root = normalize(rootPath)
  return target === root || target.startsWith(`${root}\\`)
}

async function validateCleanupTarget(item, exclusions = []) {
  if (typeof item.path !== 'string' || !path.isAbsolute(item.path)) return false
  if (storageContext(item.path)) return false
  const targetStat = await fsp.lstat(item.path)
  if (targetStat.isSymbolicLink()) return false
  await inspectPlainPath(item.path, exclusions)
  if (item.fileIdentity) await validateFileSnapshot(item, exclusions)
  if (!item.ruleId) return true
  if (typeof item.ruleRoot !== 'string' || !path.isAbsolute(item.ruleRoot)) return false
  if (!isSameOrInside(item.path, item.ruleRoot)) return false
  if (!require('./scanner').ruleAllowsFile(item, path.basename(item.path), path.relative(item.ruleRoot, item.path))) return false

  const rootStat = await fsp.lstat(item.ruleRoot)
  if (rootStat.isSymbolicLink()) return false
  const [realRoot, realTarget] = await Promise.all([
    fsp.realpath(item.ruleRoot),
    fsp.realpath(item.path)
  ])
  return isSameOrInside(realTarget, realRoot)
}

async function trashSafeItems(items, trashItem, onProgress, options = {}) {
  const context = await require('./file-action-context').canonicalActionContext({ exclusions: options.exclusions || [] })
  const allowCaution = options.allowCaution === true
  const runningProcessNames = options.runningProcessNames
  const runningServiceNames = options.runningServiceNames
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

  for (const item of items) {
    if (!await canContinue()) break
    const softwareStateUnknown = item.requiresSoftwareClosed && runningProcessNames == null
    const requiredSoftwareRunning = item.requiresSoftwareClosed && item.processNames?.some((name) => (
      runningProcessNames?.has(String(name).toLowerCase())
    ))
    if (softwareStateUnknown || requiredSoftwareRunning) {
      pushResult(item, { id: item.id, status: 'software-running', count: 0, bytes: 0 })
      continue
    }
    const serviceStateUnknown = item.requiresServicesStopped && runningServiceNames == null
    const requiredServiceRunning = item.requiresServicesStopped && item.serviceNames?.some((name) => (
      runningServiceNames?.has(String(name).toLowerCase())
    ))
    if (serviceStateUnknown || requiredServiceRunning) {
      pushResult(item, { id: item.id, status: 'service-running', count: 0, bytes: 0 })
      continue
    }
    const riskAllowed = item.risk === 'safe' || (allowCaution && item.risk === 'caution')
    if (!riskAllowed || item.type !== 'cache') {
      pushResult(item, { id: item.id, status: 'blocked', count: 0, bytes: 0 })
      continue
    }

    try {
      if (!(await validateCleanupTarget(item, context.exclusions))) {
        pushResult(item, { id: item.id, status: 'unsafe-path', count: 0, bytes: 0 })
        continue
      }
    } catch (error) {
      pushResult(item, { id: item.id, status: error.code === 'ESTORAGE' ? 'unsafe-path' : 'unreadable', count: 0, bytes: 0, reason: storageFailure(error) })
      continue
    }

    if (item.itemKind === 'file' || item.itemKind === 'directory') {
      try {
        const stat = await fsp.stat(item.path)
        if (item.ruleMinAgeHours > 0) {
          const ageMs = Date.now() - stat.mtimeMs
          if (ageMs < item.ruleMinAgeHours * 60 * 60 * 1000) {
            pushResult(item, { id: item.id, status: 'too-new', count: 0, bytes: 0 })
            continue
          }
        }
        if (!await canContinue()) break
        if (!await validateCleanupTarget(item, context.exclusions)) throw Object.assign(new Error('路径已经变化，请重新扫描。'), { code: 'ESTALE', storageMessage: '路径已经变化，请重新扫描。' })
        const actual = await inspectPlainPath(item.path, context.exclusions)
        await trashItem(actual.target)
        pushResult(item, {
          id: item.id,
          status: 'trashed',
          count: 1,
          bytes: stat.isFile() ? stat.size : item.bytes || 0,
          trashedPaths: [actual.target]
        })
      } catch (error) {
        pushResult(item, { id: item.id, status: 'unreadable', count: 0, bytes: 0, reason: storageFailure(error) })
      }
      continue
    }

    let entries
    try {
      entries = await fsp.readdir(item.path, { withFileTypes: true })
    } catch (error) {
      pushResult(item, { id: item.id, status: 'unreadable', count: 0, bytes: 0, reason: storageFailure(error) })
      continue
    }

    let count = 0
    let bytes = 0
    let failed = 0
    let failureReason = ''
    const trashedPaths = []

    for (const entry of entries) {
      if (!await canContinue()) break
      const childPath = path.join(item.path, entry.name)
      try {
        if (!await validateCleanupTarget({ ...item, path: childPath }, context.exclusions)) {
          failed += 1
          continue
        }
        const stat = await fsp.stat(childPath)
        const childSnapshot = stat.isFile() ? { ...item, path: childPath, bytes: stat.size, mtimeMs: stat.mtimeMs, fileIdentity: fileIdentity(stat) } : { ...item, path: childPath }
        if (!await canContinue()) break
        if (!await validateCleanupTarget(childSnapshot, context.exclusions)) throw Object.assign(new Error('路径已经变化，请重新扫描。'), { code: 'ESTALE', storageMessage: '路径已经变化，请重新扫描。' })
        const actual = await inspectPlainPath(childPath, context.exclusions)
        await trashItem(actual.target)
        count += 1
        bytes += stat.isFile() ? stat.size : 0
        trashedPaths.push(actual.target)
      } catch (error) {
        failed += 1
        if (error.code || error.storageMessage) failureReason ||= storageFailure(error)
      }
    }

    pushResult(item, {
      id: item.id,
      status: cancelled ? 'cancelled' : failed > 0 ? 'partial' : 'trashed',
      count,
      bytes,
      failed,
      ...(failureReason ? { reason: failureReason } : {}),
      trashedPaths
    })
  }

  return {
    cancelled,
    results,
    count: results.reduce((sum, result) => sum + result.count, 0),
    bytes: results.reduce((sum, result) => sum + result.bytes, 0),
    failed: results.reduce((sum, result) => sum + (result.failed || (result.status === 'trashed' ? 0 : 1)), 0)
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
