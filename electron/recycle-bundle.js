'use strict'

const fsp = require('node:fs/promises')
const path = require('node:path')
const os = require('node:os')
const { randomUUID } = require('node:crypto')
const { sameIdentity } = require('./file-operation-guard')

const BUNDLE_KIND = 'TV-recycle-bundle-v1'
const BUNDLE_MANIFEST = 'trashvoid-bundle.json'
const DEFAULT_BUNDLE_THRESHOLD = 10
const DIR_COLLAPSE_THRESHOLD = 16
const MAX_BUNDLE_FILES = 30000
const MAX_MANIFEST_BYTES = 64 * 1024 * 1024
const STORED_ENTRY_RE = /^files\/\d{6,10}$/
const STORED_DIR_RE = /^dirs\/\d{6,10}$/

function normalizePath(value) {
  return path.resolve(value).replace(/[\\/]$/, '').toLowerCase()
}

function driveOf(targetPath) {
  const parsed = path.win32.parse(path.resolve(targetPath))
  return (parsed.root || '').toUpperCase()
}

function sanitizeBundleLabel(label) {
  const cleaned = String(label || '')
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/[. ]+$/g, '')
    .trim()
    .slice(0, 48)
  return cleaned || '日常清理缓存'
}

function formatStamp(date = new Date()) {
  const pad = n => String(n).padStart(2, '0')
  return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`
}

async function runWithConcurrency(items, limit, worker) {
  let cursor = 0
  const count = Math.min(Math.max(1, limit), items.length)
  const workers = Array.from({ length: count }, async () => {
    while (cursor < items.length) {
      const index = cursor++
      await worker(items[index], index)
    }
  })
  await Promise.all(workers)
}

async function assertPlainDirectoryChain(directory) {
  let current = path.resolve(directory)
  while (true) {
    const stat = await fsp.lstat(current)
    if (!stat.isDirectory() || stat.isSymbolicLink()) return false
    const parent = path.dirname(current)
    if (parent === current) return true
    current = parent
  }
}

async function ensurePlainParentDirs(filePath) {
  const targetDir = path.dirname(path.resolve(filePath))
  const missing = []
  let cursor = targetDir
  while (true) {
    try {
      const stat = await fsp.lstat(cursor)
      if (!stat.isDirectory() || stat.isSymbolicLink()) return false
      if (!await assertPlainDirectoryChain(cursor)) return false
      break
    } catch (error) {
      if (error?.code !== 'ENOENT') return false
      const parent = path.dirname(cursor)
      if (parent === cursor) return false
      missing.push(cursor)
      cursor = parent
    }
  }
  for (let i = missing.length - 1; i >= 0; i -= 1) {
    try {
      await fsp.mkdir(missing[i])
    } catch (error) {
      if (error?.code !== 'EEXIST') return false
      const stat = await fsp.lstat(missing[i])
      if (!stat.isDirectory() || stat.isSymbolicLink()) return false
    }
  }
  return true
}

function isSafeRestoreDestination(originalPath, recycleRoot) {
  if (typeof originalPath !== 'string' || !originalPath || /[\x00-\x1f]/.test(originalPath)) return false
  if (/^\\\\/.test(originalPath) || !path.isAbsolute(originalPath)) return false
  const origRoot = driveOf(originalPath)
  const binRoot = driveOf(recycleRoot)
  if (!origRoot || origRoot !== binRoot) return false
  const normOrig = normalizePath(originalPath)
  const normBin = normalizePath(recycleRoot)
  return normOrig !== normBin && !normOrig.startsWith(`${normBin}\\`)
}

function isPermissionOrBusyError(error) {
  return ['EACCES', 'EPERM', 'EBUSY', 'EROFS'].includes(error?.code)
}

async function resolveStagingRoot(drive, preferredStagingBase) {
  const candidates = []
  if (preferredStagingBase && path.isAbsolute(preferredStagingBase) && driveOf(preferredStagingBase) === drive) {
    candidates.push(path.resolve(preferredStagingBase))
  }
  const tmp = os.tmpdir()
  if (tmp && driveOf(tmp) === drive) {
    candidates.push(path.join(tmp, 'TrashVoid-RecycleStaging'))
  }
  if (drive) {
    candidates.push(path.join(drive, '.TrashVoid-RecycleStaging'))
  }
  for (const dir of candidates) {
    try {
      await fsp.mkdir(dir, { recursive: true })
      if (!await assertPlainDirectoryChain(dir)) continue
      return dir
    } catch {
      // Try next writable same-drive staging location.
    }
  }
  return null
}

function directoryCandidateSnapshot(targetPath, stat) {
  return {
    path: targetPath,
    device: String(stat.dev),
    index: String(stat.ino),
    modifiedNs: String(stat.mtimeNs),
    changedNs: String(stat.ctimeNs),
    bytes: Number(stat.size),
    directory: true
  }
}

async function rollbackBundle(bundleDir, movedEntries, originalFilePaths = []) {
  const restored = new Map()
  await runWithConcurrency(movedEntries, 32, async entry => {
    const storedPath = path.join(bundleDir, ...String(entry.stored || '').split('/'))
    try {
      await fsp.rename(storedPath, entry.originalPath)
      if (entry.kind === 'dir') {
        for (const filePath of originalFilePaths) {
          if (normalizePath(path.dirname(filePath)) === normalizePath(entry.originalPath)) {
            const stat = await fsp.lstat(filePath, { bigint: true }).catch(() => null)
            if (stat) restored.set(filePath, stat)
          }
        }
      } else {
        restored.set(entry.originalPath, await fsp.lstat(entry.originalPath, { bigint: true }))
      }
    } catch {
      // Best-effort rollback; leave unmoved files intact inside bundleDir rather than deleting.
    }
  })
  const filesDir = path.join(bundleDir, 'files')
  const dirsDir = path.join(bundleDir, 'dirs')
  const remainingFiles = await fsp.readdir(filesDir).catch(() => [])
  const remainingDirs = await fsp.readdir(dirsDir).catch(() => [])
  if (remainingFiles.length === 0 && remainingDirs.length === 0) {
    await fsp.rm(path.join(bundleDir, BUNDLE_MANIFEST), { force: true }).catch(() => {})
    await fsp.rmdir(filesDir).catch(() => {})
    await fsp.rmdir(dirsDir).catch(() => {})
    await fsp.rmdir(bundleDir).catch(() => {})
  }
  return restored
}

function isStrictSubdirectory(dirPath, rootPath) {
  if (!dirPath || !rootPath) return false
  const dir = normalizePath(dirPath)
  const root = normalizePath(rootPath)
  return dir.startsWith(`${root}\\`)
}

async function tryCollapseSubdirectory(parentDir, indicesInDir, queued, dirsDir, dirSeq) {
  const expectedNames = new Map()
  let totalBytes = 0
  for (const queueIndex of indicesInDir) {
    const item = queued[queueIndex]
    const base = path.basename(item.path).toLowerCase()
    if (expectedNames.has(base)) return null
    expectedNames.set(base, queueIndex)
    totalBytes += Number(item.bytes) || 0
  }
  const parentStat = await fsp.lstat(parentDir).catch(() => null)
  if (!parentStat || !parentStat.isDirectory() || parentStat.isSymbolicLink()) return null
  const entries = await fsp.readdir(parentDir, { withFileTypes: true }).catch(() => null)
  if (!entries || entries.length !== expectedNames.size) return null
  for (const entry of entries) {
    if (!entry.isFile() || entry.isSymbolicLink()) return null
    if (!expectedNames.has(entry.name.toLowerCase())) return null
  }
  const slotId = String(dirSeq).padStart(6, '0')
  const storedRel = `dirs/${slotId}`
  const storedAbs = path.join(dirsDir, slotId)
  await fsp.mkdir(dirsDir, { recursive: true })
  await fsp.rename(parentDir, storedAbs)
  return {
    entry: {
      kind: 'dir',
      stored: storedRel,
      originalPath: parentDir,
      fileCount: indicesInDir.length,
      bytes: totalBytes
    }
  }
}

/**
 * Bundles groups of same-drive files by category into a single staging folder
 * with a `trashvoid-bundle.json` restore manifest, then moves that one folder
 * into Windows Recycle Bin via `recycleDirectory`.
 *
 * When all entries inside a strict child directory under `ruleRoot` are queued
 * (e.g., Chromium `Cache\Cache_Data` with tens of thousands of files), moves
 * the entire child directory in a single O(1) same-drive `rename` call.
 *
 * Groups smaller than `threshold` (or on drives without a writable staging root)
 * fall back cleanly to `recycleBatch`.
 */
async function recycleQueuedFiles(queued, {
  recycleDirectory,
  recycleBatch,
  stagingBase,
  threshold = DEFAULT_BUNDLE_THRESHOLD,
  concurrency = 64,
  shouldContinue = () => true,
  onProgress = null
} = {}) {
  const outcomes = new Array(queued.length).fill('unconfirmed')
  if (!queued.length) return outcomes
  let reportedDone = 0
  const report = (delta, label = '') => {
    if (delta > 0) reportedDone = Math.min(queued.length, reportedDone + delta)
    onProgress?.({ done: reportedDone, total: queued.length, name: label })
  }

  const groups = new Map()
  for (let i = 0; i < queued.length; i += 1) {
    const entry = queued[i]
    const drive = driveOf(entry.path)
    const category = sanitizeBundleLabel(entry.category || entry.ruleLabel || '日常清理缓存')
    const key = `${drive}\0${category}`
    if (!groups.has(key)) groups.set(key, { drive, category, ruleIds: new Set(), indices: [] })
    const group = groups.get(key)
    if (entry.ruleId) group.ruleIds.add(entry.ruleId)
    group.indices.push(i)
  }

  const fallbackIndices = []
  const restoredCandidates = new Map()

  for (const group of groups.values()) {
    if (!await shouldContinue()) break
    if (!recycleDirectory || group.indices.length < threshold) {
      fallbackIndices.push(...group.indices)
      continue
    }

    const stagingRoot = await resolveStagingRoot(group.drive, stagingBase)
    if (!stagingRoot) {
      fallbackIndices.push(...group.indices)
      continue
    }

    // Split huge categories into bounded chunks (<= MAX_BUNDLE_FILES) so manifest JSON stays lean
    for (let offset = 0; offset < group.indices.length; offset += MAX_BUNDLE_FILES) {
      if (!await shouldContinue()) break
      const sliceIndices = group.indices.slice(offset, offset + MAX_BUNDLE_FILES)
      const bundleId = randomUUID()
      const folderName = `TrashVoid-${group.category}-${formatStamp()}-${bundleId.slice(0, 6)}`
      const bundleDir = path.join(stagingRoot, folderName)
      const filesDir = path.join(bundleDir, 'files')
      const dirsDir = path.join(bundleDir, 'dirs')
      try {
        await fsp.mkdir(filesDir, { recursive: true })
        if (!await assertPlainDirectoryChain(filesDir)) throw Error('暂存目录包含符号链接。')
      } catch {
        fallbackIndices.push(...sliceIndices)
        continue
      }

      const movedEntries = []
      const originalStats = new Map()
      const movedQueueIndices = []
      const localFallbacks = []
      let seq = 0
      let dirSeq = 0

      // Fast path: collapse pure-file child directories under ruleRoot via O(1) directory rename.
      const byParent = new Map()
      const looseIndices = []
      for (const queueIndex of sliceIndices) {
        const item = queued[queueIndex]
        const parentDir = path.dirname(path.resolve(item.path))
        if (item.ruleRoot && isStrictSubdirectory(parentDir, item.ruleRoot)) {
          const pKey = normalizePath(parentDir)
          if (!byParent.has(pKey)) byParent.set(pKey, { parentDir, indices: [] })
          byParent.get(pKey).indices.push(queueIndex)
        } else {
          looseIndices.push(queueIndex)
        }
      }

      const collapseBuckets = []
      for (const bucket of byParent.values()) {
        if (bucket.indices.length < DIR_COLLAPSE_THRESHOLD) looseIndices.push(...bucket.indices)
        else collapseBuckets.push(bucket)
      }

      if (collapseBuckets.length) await fsp.mkdir(dirsDir, { recursive: true }).catch(() => {})
      await runWithConcurrency(collapseBuckets, Math.min(16, collapseBuckets.length), async bucket => {
        if (!await shouldContinue()) return
        try {
          const collapsed = await tryCollapseSubdirectory(bucket.parentDir, bucket.indices, queued, dirsDir, ++dirSeq)
          if (collapsed) {
            movedEntries.push(collapsed.entry)
            for (const queueIndex of bucket.indices) {
              movedQueueIndices.push(queueIndex)
              const item = queued[queueIndex]
              if (item.device && item.index && item.modifiedNs) {
                originalStats.set(queueIndex, {
                  dev: BigInt(item.device),
                  ino: BigInt(item.index),
                  size: BigInt(item.bytes || 0),
                  mtimeNs: BigInt(item.modifiedNs)
                })
              }
            }
            report(bucket.indices.length, path.basename(bucket.parentDir))
            return
          }
        } catch {
          // Directory rename failed (e.g., one busy file inside): fall back to per-file moves.
        }
        looseIndices.push(...bucket.indices)
      })

      let loosePendingReport = 0
      await runWithConcurrency(looseIndices, concurrency, async queueIndex => {
        if (!await shouldContinue()) return
        const item = queued[queueIndex]
        try {
          const stat = await fsp.lstat(item.path, { bigint: true })
          if (!stat.isFile() || stat.isSymbolicLink() || (item.identity && !sameIdentity(stat, item.identity))) {
            outcomes[queueIndex] = 'unconfirmed'
            return
          }
          const slotId = String(++seq).padStart(6, '0')
          const storedRel = `files/${slotId}`
          const storedAbs = path.join(bundleDir, 'files', slotId)
          await fsp.rename(item.path, storedAbs)
          movedEntries.push({
            stored: storedRel,
            originalPath: item.path,
            bytes: Number(stat.size),
            mtimeMs: Number(stat.mtimeMs) || 0
          })
          movedQueueIndices.push(queueIndex)
          originalStats.set(queueIndex, stat)
          loosePendingReport++
          if (loosePendingReport >= 16) {
            const delta = loosePendingReport
            loosePendingReport = 0
            report(delta, path.basename(item.path))
          }
        } catch (error) {
          if (error?.code === 'EXDEV') {
            localFallbacks.push(queueIndex)
          } else if (isPermissionOrBusyError(error)) {
            outcomes[queueIndex] = 'permission'
          } else {
            outcomes[queueIndex] = 'unconfirmed'
          }
        }
      })
      if (loosePendingReport > 0) report(loosePendingReport, '')

      if (localFallbacks.length) fallbackIndices.push(...localFallbacks)

      if (!movedEntries.length) {
        await fsp.rmdir(dirsDir).catch(() => {})
        await fsp.rmdir(filesDir).catch(() => {})
        await fsp.rmdir(bundleDir).catch(() => {})
        continue
      }

      // Remove unused empty `files` dir if everything moved via `dirs`
      if (seq === 0) await fsp.rmdir(filesDir).catch(() => {})

      const totalCount = movedEntries.reduce((sum, row) => sum + (row.kind === 'dir' ? (row.fileCount || 1) : 1), 0)
      const manifest = {
        kind: BUNDLE_KIND,
        version: 1,
        id: bundleId,
        category: group.category,
        ruleIds: [...group.ruleIds],
        drive: group.drive,
        createdAt: new Date().toISOString(),
        count: totalCount,
        bytes: movedEntries.reduce((sum, row) => sum + row.bytes, 0),
        entries: movedEntries
      }

      try {
        await fsp.writeFile(path.join(bundleDir, BUNDLE_MANIFEST), JSON.stringify(manifest), { flag: 'wx', mode: 0o600 })
        const dirStat = await fsp.lstat(bundleDir, { bigint: true })
        if (!dirStat.isDirectory() || dirStat.isSymbolicLink()) throw Error('分类回收包状态异常。')
        const result = await recycleDirectory(directoryCandidateSnapshot(bundleDir, dirStat))
        if (result !== 'recycled') {
          const restored = await rollbackBundle(bundleDir, movedEntries, movedQueueIndices.map(idx => queued[idx].path))
          for (const idx of movedQueueIndices) {
            const item = queued[idx]
            const before = originalStats.get(idx)
            const after = restored.get(item.path)
            if (after?.isFile() && before && after.dev === before.dev && after.ino === before.ino &&
                after.size === before.size && after.mtimeNs === before.mtimeNs) {
              restoredCandidates.set(idx, { ...item, changedNs: String(after.ctimeNs) })
              fallbackIndices.push(idx)
            } else {
              outcomes[idx] = result === 'permission' ? 'permission' : 'unconfirmed'
            }
          }
        } else {
          for (const idx of movedQueueIndices) outcomes[idx] = 'recycled'
        }
      } catch {
        await rollbackBundle(bundleDir, movedEntries, movedQueueIndices.map(idx => queued[idx].path))
        for (const idx of movedQueueIndices) outcomes[idx] = 'unconfirmed'
      }
    }
  }

  if (fallbackIndices.length && recycleBatch) {
    const batchItems = fallbackIndices.map(i => restoredCandidates.get(i) || queued[i])
    for (let offset = 0; offset < batchItems.length; offset += 256) {
      if (!await shouldContinue()) break
      const chunk = batchItems.slice(offset, offset + 256)
      const chunkOutcomes = await recycleBatch(chunk)
      if (chunkOutcomes === null) break
      for (let j = 0; j < chunk.length; j += 1) {
        outcomes[fallbackIndices[offset + j]] = chunkOutcomes[j]
      }
      report(chunk.length, path.basename(chunk.at(-1)?.path || ''))
    }
  }

  return outcomes
}

async function readRecycleBundleManifest(payloadPath, { summaryOnly = false } = {}) {
  try {
    const dirStat = await fsp.lstat(payloadPath)
    if (!dirStat.isDirectory() || dirStat.isSymbolicLink()) return null
    const manifestPath = path.join(payloadPath, BUNDLE_MANIFEST)
    const stat = await fsp.lstat(manifestPath)
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size < 16 || stat.size > MAX_MANIFEST_BYTES) return null
    const parsed = JSON.parse(await fsp.readFile(manifestPath, 'utf8'))
    if (parsed?.kind !== BUNDLE_KIND || parsed?.version !== 1 || !Array.isArray(parsed.entries)) return null
    const count = parsed.entries.reduce((sum, entry) => sum + (entry?.kind === 'dir' ? (Number(entry.fileCount) > 0 ? Number(entry.fileCount) : 1) : 1), 0)
    const bytes = parsed.entries.reduce((sum, entry) => sum + (Number.isFinite(entry?.bytes) && entry.bytes >= 0 ? entry.bytes : 0), 0)
    const summary = {
      kind: BUNDLE_KIND,
      id: typeof parsed.id === 'string' && parsed.id ? parsed.id : path.basename(payloadPath),
      category: sanitizeBundleLabel(parsed.category),
      ruleIds: Array.isArray(parsed.ruleIds) ? parsed.ruleIds.filter(v => typeof v === 'string').slice(0, 32) : [],
      drive: typeof parsed.drive === 'string' ? parsed.drive : driveOf(payloadPath),
      createdAt: typeof parsed.createdAt === 'string' ? parsed.createdAt : null,
      count,
      bytes
    }
    return summaryOnly ? summary : { ...summary, entries: parsed.entries, manifestPath }
  } catch {
    return null
  }
}

async function restoreRecycleBundle(record, { allowedRoots, onProgress, concurrency = 24 } = {}) {
  const roots = (allowedRoots || []).map(normalizePath)
  const recycleRoot = normalizePath(record?.recycleRoot || '')
  const metadataPath = path.resolve(record?.metadataPath || '')
  const payloadPath = path.resolve(record?.payloadPath || '')
  const metadataName = path.basename(metadataPath)
  const expectedPayloadName = `$R${metadataName.slice(2)}`

  const immediateChildren = normalizePath(path.dirname(metadataPath)) === recycleRoot
    && normalizePath(path.dirname(payloadPath)) === recycleRoot

  if (!roots.includes(recycleRoot) || !immediateChildren || !/^\$I.+/i.test(metadataName)
      || path.basename(payloadPath).toLowerCase() !== expectedPayloadName.toLowerCase()) {
    throw Error('回收包路径校验未通过，未执行还原。')
  }

  const [metaStat, payloadStat] = await Promise.all([
    fsp.lstat(metadataPath),
    fsp.lstat(payloadPath)
  ])
  if (!metaStat.isFile() || metaStat.isSymbolicLink() || !payloadStat.isDirectory() || payloadStat.isSymbolicLink()) {
    throw Error('回收包已不存在或已被修改，请刷新回收站后重试。')
  }

  const bundle = await readRecycleBundleManifest(payloadPath)
  if (!bundle) throw Error('回收包清单无效或已损坏，无法自动拆包还原。')

  const total = bundle.entries.reduce((sum, entry) => sum + (entry?.kind === 'dir' ? (Number(entry.fileCount) > 0 ? Number(entry.fileCount) : 1) : 1), 0)
  let completed = 0
  let restoredCount = 0
  let restoredBytes = 0
  let conflictCount = 0
  let failedCount = 0
  let missingCount = 0
  const remainingEntries = []

  const reportProgress = () => {
    try {
      onProgress?.({ completed, total, restoredCount, conflictCount, failedCount })
    } catch {}
  }
  reportProgress()

  async function mergeStoredDirectory(storedDir, destDir) {
    const destStat = await fsp.lstat(destDir)
    if (!destStat.isDirectory() || destStat.isSymbolicLink() || !await assertPlainDirectoryChain(destDir)) {
      return { restored: 0, restoredBytes: 0, conflicts: 0, failed: 1, remainingCount: 1, remainingBytes: 0 }
    }
    const items = await fsp.readdir(storedDir, { withFileTypes: true })
    let dirRestored = 0, dirRestoredBytes = 0, dirConflicts = 0, dirFailed = 0, dirRemCount = 0, dirRemBytes = 0
    await runWithConcurrency(items, concurrency, async child => {
      const src = path.join(storedDir, child.name)
      const dst = path.join(destDir, child.name)
      try {
        if (child.isSymbolicLink() || !child.isFile()) {
          dirFailed += 1; dirRemCount += 1; return
        }
        const st = await fsp.lstat(src)
        if (!st.isFile() || st.isSymbolicLink()) { dirFailed += 1; dirRemCount += 1; return }
        const exists = await fsp.lstat(dst).then(() => true, err => err.code === 'ENOENT' ? false : Promise.reject(err))
        if (exists) {
          dirConflicts += 1; dirRemCount += 1; dirRemBytes += st.size; return
        }
        await fsp.rename(src, dst)
        dirRestored += 1; dirRestoredBytes += st.size
      } catch {
        dirFailed += 1; dirRemCount += 1
      }
    })
    if (dirRemCount === 0) await fsp.rmdir(storedDir).catch(() => {})
    return { restored: dirRestored, restoredBytes: dirRestoredBytes, conflicts: dirConflicts, failed: dirFailed, remainingCount: dirRemCount, remainingBytes: dirRemBytes }
  }

  await runWithConcurrency(bundle.entries, concurrency, async entry => {
    const stored = typeof entry?.stored === 'string' ? entry.stored : ''
    const originalPath = typeof entry?.originalPath === 'string' ? entry.originalPath : ''
    const entryBytes = Number.isFinite(entry?.bytes) && entry.bytes >= 0 ? entry.bytes : 0

    if (entry?.kind === 'dir') {
      const expectedFiles = Number(entry.fileCount) > 0 ? Number(entry.fileCount) : 1
      if (!STORED_DIR_RE.test(stored) || !isSafeRestoreDestination(originalPath, record.recycleRoot)) {
        failedCount += expectedFiles
        remainingEntries.push(entry)
        completed += expectedFiles
        reportProgress()
        return
      }
      const storedPath = path.join(payloadPath, ...stored.split('/'))
      try {
        const storedStat = await fsp.lstat(storedPath).catch(error => { if (error?.code === 'ENOENT') return null; throw error })
        if (!storedStat) {
          missingCount += expectedFiles
        } else if (!storedStat.isDirectory() || storedStat.isSymbolicLink()) {
          failedCount += expectedFiles
          remainingEntries.push(entry)
        } else {
          const alreadyExists = await fsp.lstat(originalPath).then(() => true, error => error.code === 'ENOENT' ? false : Promise.reject(error))
          if (!alreadyExists) {
            if (!await ensurePlainParentDirs(originalPath)) {
              failedCount += expectedFiles
              remainingEntries.push(entry)
            } else {
              await fsp.rename(storedPath, originalPath)
              restoredCount += expectedFiles
              restoredBytes += entryBytes
            }
          } else {
            const merged = await mergeStoredDirectory(storedPath, originalPath)
            restoredCount += merged.restored
            restoredBytes += merged.restoredBytes
            conflictCount += merged.conflicts
            failedCount += merged.failed
            if (merged.remainingCount > 0) {
              remainingEntries.push({ ...entry, fileCount: merged.remainingCount, bytes: merged.remainingBytes })
            }
          }
        }
      } catch {
        failedCount += expectedFiles
        remainingEntries.push(entry)
      }
      completed += expectedFiles
      reportProgress()
      return
    }

    if (!STORED_ENTRY_RE.test(stored) || !isSafeRestoreDestination(originalPath, record.recycleRoot)) {
      failedCount += 1
      remainingEntries.push(entry)
      completed += 1
      if (completed % 64 === 0 || completed === total) reportProgress()
      return
    }

    const storedPath = path.join(payloadPath, ...stored.split('/'))
    try {
      const storedStat = await fsp.lstat(storedPath).catch(error => { if (error?.code === 'ENOENT') return null; throw error })
      if (!storedStat) {
        missingCount += 1
      } else if (!storedStat.isFile() || storedStat.isSymbolicLink()) {
        failedCount += 1
        remainingEntries.push(entry)
      } else {
        const alreadyExists = await fsp.lstat(originalPath).then(() => true, error => error.code === 'ENOENT' ? false : Promise.reject(error))
        if (alreadyExists) {
          conflictCount += 1
          remainingEntries.push(entry)
        } else if (!await ensurePlainParentDirs(originalPath)) {
          failedCount += 1
          remainingEntries.push(entry)
        } else {
          await fsp.rename(storedPath, originalPath)
          restoredCount += 1
          restoredBytes += entryBytes || storedStat.size
        }
      }
    } catch (error) {
      // A destination can disappear during the move. Keep that entry for a retry.
      failedCount += 1
      remainingEntries.push(entry)
    }

    completed += 1
    if (completed % 64 === 0 || completed === total) reportProgress()
  })

  if (remainingEntries.length === 0) {
    await fsp.unlink(bundle.manifestPath).catch(() => {})
    await fsp.rmdir(path.join(payloadPath, 'files')).catch(() => {})
    await fsp.rmdir(path.join(payloadPath, 'dirs')).catch(() => {})
    await fsp.rmdir(payloadPath).catch(() => {})
    await fsp.unlink(metadataPath).catch(() => {})
  } else {
    const remainingTotal = remainingEntries.reduce((sum, item) => sum + (item?.kind === 'dir' ? (Number(item.fileCount) || 1) : 1), 0)
    const updated = {
      kind: BUNDLE_KIND,
      version: 1,
      id: bundle.id,
      category: bundle.category,
      ruleIds: bundle.ruleIds,
      drive: bundle.drive,
      createdAt: bundle.createdAt,
      count: remainingTotal,
      bytes: remainingEntries.reduce((sum, item) => sum + (Number(item?.bytes) || 0), 0),
      entries: remainingEntries
    }
    const tempManifest = `${bundle.manifestPath}.${randomUUID()}.tmp`
    await fsp.writeFile(tempManifest, JSON.stringify(updated), { flag: 'wx', mode: 0o600 })
    await fsp.rename(tempManifest, bundle.manifestPath).catch(async () => {
      await fsp.copyFile(tempManifest, bundle.manifestPath)
      await fsp.unlink(tempManifest).catch(() => {})
    })
  }

  const remainingFileCount = remainingEntries.reduce((sum, item) => sum + (item?.kind === 'dir' ? (Number(item.fileCount) || 1) : 1), 0)
  return {
    id: record.id,
    category: bundle.category,
    count: restoredCount,
    bytes: restoredBytes,
    conflicts: conflictCount,
    failed: failedCount,
    missing: missingCount,
    remaining: remainingFileCount,
    status: remainingEntries.length === 0 && !missingCount ? 'restored' : restoredCount > 0 ? 'partial' : conflictCount > 0 ? 'conflict' : missingCount && !remainingEntries.length ? 'missing-payload' : 'error'
  }
}

module.exports = {
  BUNDLE_KIND,
  BUNDLE_MANIFEST,
  DEFAULT_BUNDLE_THRESHOLD,
  sanitizeBundleLabel,
  recycleQueuedFiles,
  readRecycleBundleManifest,
  ensurePlainParentDirs,
  restoreRecycleBundle
}
