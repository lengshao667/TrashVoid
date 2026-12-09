const fsp = require('node:fs/promises')
const path = require('node:path')
const { storageContext } = require('./cloud-storage')
const { inspectPlainPath, validateFileSnapshot, validateFileSnapshotsBatch, fileIdentity, sameIdentity, statTimeMs, prepareIgnoredExclusions } = require('./file-operation-guard')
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

async function verifyRuleRootRealPath(ruleRoot, cache) {
  const key = normalize(ruleRoot)
  if (cache?.has(key)) return cache.get(key)
  const rootStat = await fsp.lstat(ruleRoot)
  if (rootStat.isSymbolicLink()) return null
  const realRoot = await fsp.realpath(ruleRoot)
  if (cache) cache.set(key, realRoot)
  return realRoot
}

async function validateCleanupTarget(item, exclusions = [], { details = false, ruleRootCache = null } = {}) {
  if (typeof item.path !== 'string' || !path.isAbsolute(item.path)) return false
  if (storageContext(item.path)) return false
  const targetStat = await fsp.lstat(item.path)
  if (targetStat.isSymbolicLink()) return false
  if (item.ruleRecentReview && (!item.fileIdentity || !targetStat.isFile() || item.risk !== 'caution')) return false
  // The single-file execution path runs the full snapshot and ancestor check
  // just before mutation. Other callers still validate the path at this point.
  const deferFileCanonical = details && item.itemKind === 'file' && targetStat.isFile()
  if (!deferFileCanonical) {
    if (item.fileIdentity) await validateFileSnapshot(item, exclusions)
    else await inspectPlainPath(item.path, exclusions)
  }
  if (!item.ruleId) return details ? { stat: targetStat, realRoot: null } : true
  if (typeof item.ruleRoot !== 'string' || !path.isAbsolute(item.ruleRoot)) return false
  if (!isSameOrInside(item.path, item.ruleRoot)) return false
  if (!require('./scanner').ruleAllowsFile(item, path.basename(item.path), path.relative(item.ruleRoot, item.path))) return false

  const realRoot = await verifyRuleRootRealPath(item.ruleRoot, ruleRootCache)
  if (!realRoot) return false
  if (deferFileCanonical) return { stat: targetStat, realRoot }
  const realTarget = await fsp.realpath(item.path)
  return isSameOrInside(realTarget, realRoot) ? (details ? { stat: targetStat, realRoot } : true) : false
}

function canRecycleWhileRunning(ruleId) {
  if (typeof ruleId !== 'string' || !ruleId) return false
  return /^ai\./.test(ruleId) ||
    /^(?:edge\.(?:web|code|gpu|media)-cache|windows\.directx-shader-cache|nvidia\.(?:dx|gl)-cache|amd\.(?:dx|dx9|dxc|vulkan|opengl)-cache|(?:douyin|bilibili|dingtalk|feishu|baidu-netdisk|quark-cloud-drive|adrive|kook|coze|lenovo-pcmanager|discord|slack|obsidian|figma|postman|github-desktop|cursor|windsurf|claude|codex|trae|steam)\.(?:web|code|gpu|ttnet)-cache|jianying\.(?:effect|downloader|prerender|image)-cache|netease\.music\.song-cache|spotify\.data-cache|qqmusic\.web-cache|epic\.web-cache(?:-4430)?|battlenet\.browser-cache|riot\.web-cache|office\.wef-cache|wps\.office-cache|adobe\.media-cache|(?:wechat|wxwork|qq)\.desktop-web-cache)$/.test(ruleId)
}

async function trashSafeItems(items, trashItem, onProgress, options = {}) {
  const context = await require('./file-action-context').canonicalActionContext({ exclusions: options.exclusions || [] })
  const exclusions = prepareIgnoredExclusions(context.exclusions)
  const allowCaution = options.allowCaution === true
  const direct = options.deleteMode === 'direct'
  // In recycle mode (batchRecycle), allow removing unlocked aged cache files for desktop apps
  // and AI-discovered caches while the app is open; any locked file is safely skipped by Windows.
  // Direct permanent deletion, package managers, IDE indexes, and system update rules still
  // strictly require software/services to be closed.
  const recycleWhileRunning = item => item.itemKind === 'file' && canRecycleWhileRunning(item.ruleId)
  const useBatch = items.some(recycleWhileRunning) || (items.length >= 10 && items.every(item => item.itemKind === 'file'))
  const bundleRecycle = !direct && useBatch && typeof options.bundleRecycle === 'function' ? options.bundleRecycle : null
  const batchRecycle = !direct && useBatch && (bundleRecycle || (typeof options.recycleBatch === 'function' ? options.recycleBatch : null))
  const ruleRootCache = new Map()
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
  const stageProgress = typeof options.onStageProgress === 'function' ? options.onStageProgress : null
  const stagePercent = ratio => 20 + Math.round(Math.min(1, Math.max(0, ratio)) * 80)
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
      const done = results.length
      const progressPayload = {
        completed: done,
        total: items.length,
        itemId: item.id,
        name: item.name || path.basename(item.path),
        status: detailedResult.status,
        count: detailedResult.count,
        bytes: detailedResult.bytes
      }
      if (stageProgress && items.length > 0) {
        progressPayload.phase = 'moving'
        progressPayload.phaseLabel = direct ? '正在永久删除…' : '正在整理清理结果…'
        progressPayload.percent = items.length >= 10 && (batchRecycle || direct)
          ? (bundleRecycle ? 95 + Math.round((done / items.length) * 5) : stagePercent(done / items.length))
          : Math.round((done / items.length) * 100)
      }
      onProgress?.(progressPayload)
    } catch {
      // Progress feedback must never interrupt the cleanup itself.
    }
  }

  // Move the public continues to returns so this body can run as a task.
  const processItem = async (item, prechecked = null) => {
    if (!await canContinue()) return null
    const softwareStateUnknown = item.requiresSoftwareClosed && runningProcessNames == null
    const requiredSoftwareRunning = item.requiresSoftwareClosed && item.processNames?.some((name) => (
      runningProcessNames?.has(String(name).toLowerCase())
    ))
    if ((softwareStateUnknown || requiredSoftwareRunning) && !(batchRecycle && recycleWhileRunning(item))) {
      return { id: item.id, status: 'software-running', count: 0, bytes: 0 }
    }
    const serviceStateUnknown = item.requiresServicesStopped && runningServiceNames == null
    const requiredServiceRunning = item.requiresServicesStopped && item.serviceNames?.some((name) => (
      runningServiceNames?.has(String(name).toLowerCase())
    ))
    if (serviceStateUnknown || requiredServiceRunning) {
      return { id: item.id, status: 'service-running', count: 0, bytes: 0 }
    }
    const riskAllowed = item.risk === 'safe' || (allowCaution && item.risk === 'caution')
    if (!riskAllowed || item.type !== 'cache') {
      return { id: item.id, status: 'blocked', count: 0, bytes: 0 }
    }

    // Fast path for pre-verified batch file items (saves ~10 lstat + 2 PowerShell IPCs per file).
    if (prechecked && item.itemKind === 'file') {
      if (!prechecked.ok) {
        const error = prechecked.error
        if (isPermissionDenied(error)) {
          return { id: item.id, status: 'skipped', count: 0, bytes: 0, skippedEntries: [skippedEntry(item.path, PERMISSION_SKIP_REASON)] }
        }
        return { id: item.id, status: error?.code === 'ESTORAGE' ? 'unsafe-path' : 'unreadable', count: 0, bytes: 0, reason: storageFailure(error) }
      }
      const current = prechecked.exactStat
      if (item.ruleRecentReview && (!item.fileIdentity || !current.isFile() || item.risk !== 'caution')) {
        return { id: item.id, status: 'unsafe-path', count: 0, bytes: 0 }
      }
      if (item.ruleId) {
        if (typeof item.ruleRoot !== 'string' || !path.isAbsolute(item.ruleRoot) || !isSameOrInside(item.path, item.ruleRoot)) {
          return { id: item.id, status: 'unsafe-path', count: 0, bytes: 0 }
        }
        if (!require('./scanner').ruleAllowsFile(item, path.basename(item.path), path.relative(item.ruleRoot, item.path))) {
          return { id: item.id, status: 'unsafe-path', count: 0, bytes: 0 }
        }
        let realRoot
        try { realRoot = await verifyRuleRootRealPath(item.ruleRoot, ruleRootCache) } catch (error) {
          if (isPermissionDenied(error)) return { id: item.id, status: 'skipped', count: 0, bytes: 0, skippedEntries: [skippedEntry(item.path, PERMISSION_SKIP_REASON)] }
          return { id: item.id, status: 'unreadable', count: 0, bytes: 0, reason: storageFailure(error) }
        }
        if (!realRoot || !isSameOrInside(prechecked.target, realRoot)) {
          return { id: item.id, status: 'unsafe-path', count: 0, bytes: 0 }
        }
      }
      if (item.ruleMinAgeHours > 0 && Date.now() - statTimeMs(current) < item.ruleMinAgeHours * 60 * 60 * 1000) {
        return { id: item.id, status: 'too-new', count: 0, bytes: 0 }
      }
      if (item.ruleId === 'windows.user-temp' &&
          await require('./cleanup-semantic-guard').isProtectedTempBinary({ ...item, path: prechecked.target })) {
        return { id: item.id, status: 'blocked', count: 0, bytes: 0, reason: '不是可清理的普通 Temp 文件，或检测到系统组件。' }
      }
      if (batchRecycle) {
        return {
          pendingRecycle: {
            path: prechecked.target, device: String(current.dev), index: String(current.ino),
            modifiedNs: String(current.mtimeNs), changedNs: String(current.ctimeNs), bytes: Number(current.size),
            identity: prechecked.fileIdentity, ruleId: item.ruleId || '', ruleLabel: item.ruleLabel || '',
            ruleRoot: item.ruleRoot || '',
            category: item.ruleLabel || item.ruleTestedProduct || item.category || ''
          }
        }
      }
      if (direct && !await canContinue()) return null
      try {
        await remove(prechecked.target, prechecked.fileIdentity)
        return { id: item.id, status: doneStatus, count: 1, bytes: Number(current.size), trashedPaths: [prechecked.target] }
      } catch (error) {
        if (isPermissionDenied(error)) {
          return { id: item.id, status: 'skipped', count: 0, bytes: 0, skippedEntries: [skippedEntry(prechecked.target, PERMISSION_SKIP_REASON)] }
        }
        return { id: item.id, status: 'unreadable', count: 0, bytes: 0, reason: storageFailure(error) }
      }
    }

    let validated
    try {
      validated = await validateCleanupTarget(item, exclusions, { details: true, ruleRootCache })
      if (!validated) {
        return { id: item.id, status: 'unsafe-path', count: 0, bytes: 0 }
      }
    } catch (error) {
      if (isPermissionDenied(error)) return { id: item.id, status: 'skipped', count: 0, bytes: 0,
        skippedEntries: [skippedEntry(item.path, PERMISSION_SKIP_REASON)] }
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
        if (validated.realRoot && !isSameOrInside(actual.target, validated.realRoot)) {
          return { id: item.id, status: 'unsafe-path', count: 0, bytes: 0 }
        }
        const current = await fsp.lstat(actual.target, { bigint: true })
        if (current.isSymbolicLink() || !sameIdentity(current, actual.fileIdentity)) throw Object.assign(new Error('文件已经变化，请重新扫描。'), { code: 'ESTALE' })
        if (item.ruleMinAgeHours > 0 && !current.isFile()) return { id: item.id, status: 'blocked', count: 0, bytes: 0, reason: '文件夹内的保留时间无法逐项确认，本次已保留。' }
        if (item.ruleMinAgeHours > 0 && Date.now() - statTimeMs(current) < item.ruleMinAgeHours * 60 * 60 * 1000) {
          return { id: item.id, status: 'too-new', count: 0, bytes: 0 }
        }
        if (item.ruleId === 'windows.user-temp' && (!current.isFile() ||
            await require('./cleanup-semantic-guard').isProtectedTempBinary({ ...item, path: actual.target }))) {
          return { id: item.id, status: 'blocked', count: 0, bytes: 0, reason: '不是可清理的普通 Temp 文件，或检测到系统组件。' }
        }
        skippedPath = actual.target
        if (batchRecycle && item.itemKind === 'file' && current.isFile()) {
          return { pendingRecycle: { path: actual.target, device: String(current.dev), index: String(current.ino),
            modifiedNs: String(current.mtimeNs), changedNs: String(current.ctimeNs), bytes: Number(current.size),
            identity: actual.fileIdentity, ruleId: item.ruleId || '', ruleLabel: item.ruleLabel || '',
            ruleRoot: item.ruleRoot || '',
            category: item.ruleLabel || item.ruleTestedProduct || item.category || '' } }
        }
        if (direct && !await canContinue()) return null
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
        if (direct && !await canContinue()) break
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

  // A native batch is already in flight when cancellation arrives. Stop before
  // submitting another batch; direct deletion checks cancellation before each file.
  const stoppable = typeof options.shouldContinue === 'function'
  const size = bundleRecycle ? Math.min(items.length, 15000)
    : batchRecycle ? (items.length >= 256 ? 128 : 64)
      : stoppable && !direct ? 1
        : Number.isInteger(options.concurrency) && options.concurrency > 0 ? Math.min(32, options.concurrency)
          : direct ? 32 : 8
  const validateConcurrency = 64
  let pendingPaths = []
  const syncMovedPaths = async () => {
    if (!pendingPaths.length || typeof options.afterTrash !== 'function') return
    const paths = pendingPaths
    pendingPaths = []
    try { await options.afterTrash(paths) } catch {}
  }
  for (let start = 0; start < items.length; start += size) {
    const slice = items.slice(start, start + size)
    const produced = new Array(slice.length)
    // Batch-validate file snapshots once per slice (reduces N single-path PowerShell IPCs to N/128 sibling IPCs).
    const usePrecheck = slice.length >= 10 && slice.every(item => item.itemKind === 'file') && (batchRecycle || direct)
    let precheckedList = null
    if (usePrecheck) {
      if (cancelled || !await canContinue()) { cancelled = true; break }
      precheckedList = await validateFileSnapshotsBatch(slice, exclusions, {
        concurrency: validateConcurrency,
        onProgress: stageProgress ? doneInSlice => {
          const percent = bundleRecycle && slice.length === items.length
            ? 20 + Math.round((doneInSlice / Math.max(1, items.length)) * 35)
            : stagePercent((start + doneInSlice * 0.45) / Math.max(1, items.length))
          stageProgress({
            completed: start + doneInSlice,
            total: items.length,
            phase: 'preparing',
            phaseLabel: '正在核对路径与权限…',
            name: '',
            percent
          })
        } : null
      })
    }
    for (let offset = 0; offset < slice.length; offset += validateConcurrency) {
      if (offset > 0 && (cancelled || !await canContinue())) { cancelled = true; break }
      const sub = slice.slice(offset, offset + validateConcurrency)
      const subResults = await Promise.all(sub.map(async (item, subIndex) => {
        try {
          return await processItem(item, precheckedList ? precheckedList[offset + subIndex] : null)
        } catch (error) {
          return { id: item.id, status: error.code === 'ESTORAGE' ? 'unsafe-path' : 'unreadable', count: 0, bytes: 0, reason: storageFailure(error) }
        }
      }))
      for (let k = 0; k < subResults.length; k += 1) produced[offset + k] = subResults[k]
    }
    const queued = produced.flatMap((result, slot) => result?.pendingRecycle ? [{ slot, ...result.pendingRecycle }] : [])
    if (queued.length) {
      if (cancelled || !await canContinue()) break
      let outcomes, batchError
      try {
        const bundleOptions = stageProgress && bundleRecycle ? {
          onProgress: ({ done, name }) => {
            const percent = slice.length === items.length
              ? 55 + Math.round((done / Math.max(1, items.length)) * 40)
              : stagePercent((start + slice.length * 0.45 + done * 0.50) / Math.max(1, items.length))
            stageProgress({
              completed: start + done,
              total: items.length,
              phase: 'moving',
              phaseLabel: '正在打包移入回收站…',
              name: name || '',
              percent
            })
          }
        } : undefined
        outcomes = bundleOptions ? await batchRecycle(queued, bundleOptions) : await batchRecycle(queued)
      }
      catch (error) { batchError = error }
      for (let i = 0; i < queued.length; i++) {
        const { slot, path: target, bytes, identity } = queued[i]
        const item = slice[slot]
        const strictRecycle = recycleWhileRunning(item)
        if (outcomes === null && !strictRecycle) {
          if (!await canContinue()) { produced[slot] = null; continue }
          try { await remove(target, identity) }
          catch (error) {
            produced[slot] = { id: item.id, status: 'unreadable', count: 0, bytes: 0, reason: storageFailure(error) }; continue
          }
        } else if (outcomes?.[i] === 'permission') {
          produced[slot] = { id: item.id, status: 'skipped', count: 0, bytes: 0,
            skippedEntries: [skippedEntry(target, PERMISSION_SKIP_REASON)] }
          continue
        } else if (outcomes?.[i] !== true && outcomes?.[i] !== 'recycled') {
          produced[slot] = { id: item.id, status: 'unreadable', count: 0, bytes: 0,
            reason: batchError?.message || 'Windows 未确认该文件已移入回收站，请核对后再试。' }
          continue
        }
        produced[slot] = { id: item.id, status: 'trashed', count: 1, bytes, trashedPaths: [target] }
      }
      if (batchError) cancelled = true
    }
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

module.exports = { trashSafeItems, trashExplicitFiles, selectDuplicateFilesToTrash, validateCleanupTarget, canRecycleWhileRunning }
