const fs = require('node:fs')
const fsp = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { buildCleanupGroups, classifyPath, isSameOrInside } = require('./cleanup-rules')
const { explainFile, buildPlainSummary } = require('./file-explainer')
const { listUserSoftware } = require('./software-catalog')
const { buildCleanupRuleCandidates } = require('./cleanup-rule-engine')
const { fileIdentity, statTimeMs, isIgnored, prepareIgnoredExclusions } = require('./file-operation-guard')
const { localReviewReason, isUserTempRule, tempCleanupRisk, isProtectedTempBinary } = require('./cleanup-semantic-guard')
const { assertLocalStoragePath, inspectStoragePaths } = require('./file-storage-state')

const DRIVE_LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'
const MAX_ENTRIES_PER_ROOT = 50000
const MAX_MEASURE_MS_PER_ROOT = 5000
const MEASURE_CONCURRENCY = 4
// Bound the returned manifest, not traversal: large caches must still be counted.
const MAX_CLEANUP_RESULT_ENTRIES = 50000
const MAX_DATA_ROOT_CANDIDATES = 24
const CAUTION_EXPLANATION_KINDS = new Set([
  'account-data', 'game-save', 'software-config', 'software-plugin', 'development-dependency',
  'database', 'program-resource', 'virtual-disk', 'design-project',
  'partial-download',
  'installer',
  'backup-file',
  'archive',
  'disk-image',
  'document',
  'media-file',
  'executable',
  'unknown'
])

function toGb(bytes) {
  return Number((bytes / 1024 ** 3).toFixed(2))
}

function reportProgress(onProgress, progress) {
  try {
    onProgress?.(progress)
  } catch {
    // Renderer progress feedback must not interrupt a scan.
  }
}

function matchesFilePattern(filename, pattern) {
  const escaped = pattern.replace(/[.+^${}()|[\]\\]/g, '\\$&')
  const expression = `^${escaped.replace(/\*/g, '.*').replace(/\?/g, '.')}$`
  return new RegExp(expression, 'i').test(filename)
}

function ruleAllowsFile(measurement, filename, relativePath = filename) {
  if (!require('./cache-file-layout').cacheFileLayoutAllows(measurement.ruleFileLayout, relativePath)) return false
  if (measurement.cleanupOperation !== 'delete-matches') return true
  const segments = String(relativePath).split(/[\\/]/)
  if (measurement.ruleRecursive) {
    if (segments.length !== 2 || !measurement.profilePattern || !new RegExp(measurement.profilePattern, 'i').test(segments[0])) return false
  } else if (segments.length !== 1) return false
  const included = measurement.includePatterns?.some((pattern) => matchesFilePattern(filename, pattern))
  const excluded = measurement.excludePatterns?.some((pattern) => matchesFilePattern(filename, pattern))
  return included === true && excluded !== true
}

function adjustRiskForExplanation(risk, explanation) {
  if (risk === 'forbidden') return risk
  return explanation.source === 'context-rule' || CAUTION_EXPLANATION_KINDS.has(explanation.kind) ? 'caution' : risk
}

function determineBaseRisk(measurement, targetPath, risks) {
  if (measurement.ruleRisk) return measurement.ruleRisk
  return isTrustedCleanupCandidate(measurement, targetPath, risks)
    ? 'safe'
    : classifyPath(targetPath, risks)
}

function normalizeDriveLetter(value) {
  const match = String(value).match(/^([A-Za-z]):?$/)
  if (!match) throw new Error('Invalid drive letter')
  return `${match[1].toUpperCase()}:`
}

function driveRoot(letter) {
  return `${normalizeDriveLetter(letter)}\\`
}

function readDriveStats(letter) {
  return formatDriveStats(letter, fs.statfsSync(driveRoot(letter)))
}

function formatDriveStats(letter, stats) {
  const normalizedLetter = normalizeDriveLetter(letter)
  const totalBytes = Number(stats.blocks) * Number(stats.bsize)
  const freeBytes = Number(stats.bavail) * Number(stats.bsize)

  return {
    letter: normalizedLetter,
    label: normalizedLetter === 'C:' ? '系统盘' : '本地磁盘',
    totalBytes,
    freeBytes,
    usedBytes: Math.max(0, totalBytes - freeBytes),
    totalGb: toGb(totalBytes),
    freeGb: toGb(freeBytes),
    usedGb: toGb(Math.max(0, totalBytes - freeBytes))
  }
}

async function readDriveStatsAsync(letter) {
  let timer
  try {
    const stats = await Promise.race([fsp.statfs(driveRoot(letter)), new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error('磁盘暂时没有响应，请稍后重试。')), 5000)
    })])
    return formatDriveStats(letter, stats)
  } finally { clearTimeout(timer) }
}
async function listDrivesAsync() {
  if (process.platform !== 'win32') return []
  const results = await Promise.allSettled(DRIVE_LETTERS.split('').map(readDriveStatsAsync))
  return results.filter(result => result.status === 'fulfilled').map(result => result.value)
}

function listDrives() {
  if (process.platform !== 'win32') return []

  return DRIVE_LETTERS.split('').flatMap((letter) => {
    try {
      return [readDriveStats(letter)]
    } catch {
      return []
    }
  })
}

async function measureDirectory(root, state) {
  const stack = [root]
  const deadline = Date.now() + (Number(state.maxMs) || MAX_MEASURE_MS_PER_ROOT)
  const maxEntries = Number(state.maxEntries) || MAX_ENTRIES_PER_ROOT
  let bytes = 0
  let fileCount = 0
  let folderCount = 0
  let unreadableCount = 0
  let truncated = false

  while (stack.length > 0 && fileCount < maxEntries && Date.now() < deadline) {
    if (state.signal?.aborted) throw new Error('Scan cancelled')

    const directory = stack.pop()
    let entries

    try {
      await assertLocalStoragePath(directory)
      entries = await fsp.readdir(directory, { withFileTypes: true })
    } catch {
      unreadableCount += 1
      continue
    }

    for (const entry of entries) {
      if (fileCount >= maxEntries || Date.now() >= deadline) {
        truncated = true
        break
      }
      // App-side scaffolding (release checks, benchmark folders) lives under the
      // temp root too; counting it makes the same page report a bigger number
      // after every build, which looks like the cache is growing on its own.
      if (state.skipNames && entry.isDirectory() && state.skipNames.test(entry.name)) continue
      const entryPath = path.join(directory, entry.name)

      try {
        if (entry.isDirectory()) {
          folderCount += 1
          stack.push(entryPath)
        } else if (entry.isFile()) {
          const stat = await fsp.stat(entryPath)
          bytes += stat.size
          fileCount += 1
        }
      } catch {
        unreadableCount += 1
      }

      state.visited += 1
      if (state.visited % 250 === 0) await new Promise((resolve) => setImmediate(resolve))
    }
  }

  if (stack.length > 0 || fileCount >= maxEntries || Date.now() >= deadline) {
    truncated = true
  }

  return {
    bytes,
    fileCount,
    folderCount,
    unreadableCount,
    partial: truncated || unreadableCount > 0
  }
}

async function measureCandidates(candidates, signal, onProgress, indexedFs = null, limits = null) {
  const seen = new Set()
  const state = { signal, visited: 0, ...(limits || {}) }
  const jobs = []
  for (let index = 0; index < candidates.length; index += 1) {
    const candidate = candidates[index]
    const normalizedRoot = path.win32.normalize(candidate.root).toLowerCase()
    if (signal?.aborted) throw new Error('Scan cancelled')
    if (seen.has(normalizedRoot)) continue
    seen.add(normalizedRoot)
    try { await fsp.access(candidate.root); jobs.push({ candidate, index }) } catch {}
  }
  const results = new Array(jobs.length)
  let cursor = 0
  async function worker() {
    while (cursor < jobs.length) {
      const job = jobs[cursor++]
      const { candidate, index } = job
      if (signal?.aborted) throw new Error('Scan cancelled')
      try {
        const stat = await (indexedFs || fsp).stat(candidate.root)
        const measured = candidate.measurementOverride || (indexedFs ? await indexedFs.measure(candidate.root) : stat.isDirectory()
          ? await measureDirectory(candidate.root, state)
          : {
              bytes: stat.size,
              fileCount: 1,
              folderCount: 0,
              unreadableCount: 0,
              partial: false
            })
        results[job.index] = {
          ...candidate,
          ...measured,
          sizeGb: toGb(measured.bytes)
        }
      } catch (error) {
        if (signal?.aborted) throw error
        if (indexedFs && error.code !== 'ENOENT') throw error
      } finally {
        reportProgress(onProgress, {
          progress: 5 + Math.round(((index + 1) / Math.max(1, candidates.length)) * 65),
          phase: '正在统计：' + candidate.name,
          visited: state.visited
        })
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(MEASURE_CONCURRENCY, jobs.length) }, worker))
  return results.filter(Boolean)
}

const CLEANUP_CANDIDATE_CONCURRENCY = 6
const CLEANUP_DIR_BATCH = 64
const CLEANUP_FILE_BATCH = 32

async function collectCleanupEntries(measurements, risks, signal, onProgress, options = {}) {
  const io = options.fs || fsp
  const exclusions = prepareIgnoredExclusions(options.exclusions || [])
  const maxEntries = options.maxEntries === Infinity ? Infinity : Math.min(MAX_CLEANUP_RESULT_ENTRIES, options.maxEntries || MAX_CLEANUP_RESULT_ENTRIES)
  const deadline = Number.isFinite(options.deadline) ? options.deadline : Infinity
  const candidates = measurements.filter((measurement) => measurement.cleanupCandidate && measurement.risk !== 'forbidden')
  const perCandidate = new Array(candidates.length)
  let sharedCollected = 0
  let completedCandidates = 0
  let cursor = 0

  async function scanCandidate(index) {
    const measurement = candidates[index]
    const singleFile = measurement.cleanupOperation === 'delete-file'
    const rootIgnored = isIgnored(measurement.root, exclusions)
    const queue = rootIgnored ? [] : [singleFile ? path.dirname(measurement.root) : measurement.root]
    const localEntries = []
    const localTruncations = []
    let queueIndex = 0
    let collectedForRoot = 0
    let scannedFiles = 0, matchedFiles = 0, omittedFiles = 0, unreadableCount = 0, busyCount = 0, tooNewFiles = 0, excludedByPattern = 0
    let eligibleFiles = 0, preservedFiles = 0, ignoredFiles = 0, ignoredLocations = rootIgnored ? 1 : 0
    let matchedBytes = 0, lastProgressAt = 0
    let timedOut = false
    const notify = () => {
      if (Date.now() - lastProgressAt < 150) return
      lastProgressAt = Date.now()
      reportProgress(onProgress, {
        progress: 72 + Math.round(completedCandidates / Math.max(1, candidates.length) * 25),
        phase: '正在整理：' + measurement.name + '，已检查 ' + scannedFiles + ' 个文件',
        cleanupItems: sharedCollected, scannedFiles
      })
    }

    while (queueIndex < queue.length) {
      if (signal?.aborted) throw new Error('Scan cancelled')
      if (Date.now() >= deadline) { timedOut = true; break }
      const batchEnd = Math.min(queue.length, queueIndex + CLEANUP_DIR_BATCH)
      const dirBatch = queue.slice(queueIndex, batchEnd)
      queueIndex = batchEnd
      const storageDecisions = await inspectStoragePaths(dirBatch)
      if (signal?.aborted) throw new Error('Scan cancelled')

      const readableDirs = []
      for (let dIndex = 0; dIndex < dirBatch.length; dIndex += 1) {
        const decision = storageDecisions[dIndex]
        if (!decision?.allowed) {
          if (decision?.code === 'EBUSY') busyCount += 1
          else if (decision?.code !== 'ENOENT') unreadableCount += 1
          continue
        }
        readableDirs.push(dirBatch[dIndex])
      }
      if (!readableDirs.length) continue

      const dirReads = await Promise.all(readableDirs.map(async (directory) => {
        if (singleFile) {
          return { directory, children: [{ name: path.basename(measurement.root), isDirectory: () => false, isFile: () => true }] }
        }
        try {
          return { directory, children: await io.readdir(directory, { withFileTypes: true }) }
        } catch (error) {
          return { directory, error }
        }
      }))
      if (signal?.aborted) throw new Error('Scan cancelled')

      for (const readResult of dirReads) {
        if (signal?.aborted) throw new Error('Scan cancelled')
        if (Date.now() >= deadline) { timedOut = true; break }
        if (readResult.error) {
          if (readResult.error.code === 'EBUSY') busyCount += 1
          else if (readResult.error.code !== 'ENOENT') unreadableCount += 1
          continue
        }
        const { directory, children } = readResult
        const fileCandidates = []
        for (const child of children) {
          const childPath = path.join(directory, child.name)
          if (child.isDirectory()) {
            if (isIgnored(childPath, exclusions)) { ignoredLocations++; continue }
            queue.push(childPath)
            continue
          }
          if (!child.isFile()) continue
          scannedFiles += 1
          if (isIgnored(childPath, exclusions)) { ignoredFiles++; preservedFiles++; continue }
          if (!ruleAllowsFile(measurement, child.name, path.relative(measurement.root, childPath))) { excludedByPattern += 1; continue }
          fileCandidates.push({ child, childPath })
        }
        notify()

        const fileBatchSize = options.fs ? 1 : CLEANUP_FILE_BATCH
        for (let fOffset = 0; fOffset < fileCandidates.length; fOffset += fileBatchSize) {
          if (signal?.aborted) throw new Error('Scan cancelled')
          if (Date.now() >= deadline) { timedOut = true; break }
          const chunk = fileCandidates.slice(fOffset, fOffset + fileBatchSize)
          const nowMs = Date.now()
          const inspected = await Promise.all(chunk.map(async ({ child, childPath }) => {
            if (signal?.aborted) return { skip: true }
            try {
              const stat = await io.lstat(childPath, { bigint: true })
              if (!stat.isFile() || stat.isSymbolicLink()) return { skip: true }
              const bytes = Number(stat.size), mtimeMs = statTimeMs(stat)
              if (!isUserTempRule(measurement) && measurement.ruleMinAgeHours > 0) {
                if (nowMs - mtimeMs < measurement.ruleMinAgeHours * 60 * 60 * 1000) return { tooNew: true }
              }
              const explanation = explainFile({
                name: child.name,
                path: childPath,
                type: measurement.type,
                parentWhat: measurement.what,
                parentResult: measurement.result
              })
              const baseRisk = determineBaseRisk(measurement, childPath, risks)
              const reviewItem = { ruleId: measurement.ruleId, ruleMinAgeHours: measurement.ruleMinAgeHours,
                path: childPath, explanationKind: explanation.kind, risk: adjustRiskForExplanation(baseRisk, explanation), mtimeMs }
              let risk = tempCleanupRisk(reviewItem, nowMs)
              if (isUserTempRule(reviewItem) && risk !== 'forbidden' && await isProtectedTempBinary(reviewItem)) risk = 'forbidden'
              return { child, childPath, stat, bytes, mtimeMs, explanation, reviewItem, risk }
            } catch (error) {
              return { error }
            }
          }))
          if (signal?.aborted) throw new Error('Scan cancelled')

          for (const item of inspected) {
            if (item.skip) continue
            if (item.tooNew) { tooNewFiles += 1; continue }
            if (item.error) {
              if (item.error.code === 'EBUSY') busyCount += 1
              else if (item.error.code !== 'ENOENT') unreadableCount += 1
              continue
            }
            matchedFiles += 1
            matchedBytes += item.bytes
            if (sharedCollected >= maxEntries) {
              omittedFiles += 1
              continue
            }
            if (!['safe', 'caution'].includes(item.risk) || localReviewReason({ ...item.reviewItem, risk: item.risk })) preservedFiles++
            else eligibleFiles++
            const relativePath = path.relative(measurement.root, item.childPath)
            localEntries.push({
              id: `${measurement.id}:${relativePath}`,
              category: 'cleanup',
              name: item.child.name,
              root: item.childPath,
              type: measurement.type,
              itemKind: 'file',
              bytes: item.bytes, mtimeMs: item.mtimeMs, fileIdentity: fileIdentity(item.stat),
              sizeGb: toGb(item.bytes),
              fileCount: 1,
              folderCount: 0,
              partial: false,
              what: item.explanation.what,
              result: item.explanation.result,
              plainSummary: buildPlainSummary(item.explanation, item.risk),
              explanationKind: item.explanation.kind,
              explanationSource: item.explanation.source,
              explanationConfidence: item.explanation.confidence,
              explanationEvidence: item.explanation.evidence,
              ruleId: measurement.ruleId,
              ruleRoot: measurement.ruleId ? measurement.root : undefined,
              ruleRevision: measurement.ruleRevision,
              ruleReviewedAt: measurement.ruleReviewedAt,
              ruleDeclaredRisk: measurement.ruleDeclaredRisk,
              ruleCompatibilityStatus: measurement.ruleCompatibilityStatus,
              ruleDetectedVersion: measurement.ruleDetectedVersion,
              ruleLabel: measurement.ruleLabel,
              ruleSource: measurement.ruleSource,
              ruleSourceUrl: measurement.ruleSourceUrl,
              ruleLicense: measurement.ruleLicense,
              ruleTestedPlatform: measurement.ruleTestedPlatform,
              ruleTestedProduct: measurement.ruleTestedProduct,
              ruleVersionRange: measurement.ruleVersionRange,
              ruleTestMethod: measurement.ruleTestMethod,
              ruleMinAgeHours: isUserTempRule(measurement) && item.risk === 'caution' ? 0 : measurement.ruleMinAgeHours,
              ruleRecentReview: measurement.ruleRecentReview,
              ruleCategory: measurement.ruleCategory,
              cleanupOperation: measurement.cleanupOperation,
              ruleFileLayout: measurement.ruleFileLayout,
              ruleRecursive: measurement.ruleRecursive,
              profilePattern: measurement.profilePattern,
              includePatterns: measurement.includePatterns,
              excludePatterns: measurement.excludePatterns,
              requiresSoftwareClosed: measurement.requiresSoftwareClosed,
              softwareRunning: measurement.softwareRunning,
              processNames: measurement.processNames,
              requiresServicesStopped: measurement.requiresServicesStopped,
              servicesRunning: measurement.servicesRunning,
              serviceNames: measurement.serviceNames,
              risk: item.risk
            })
            sharedCollected += 1
            collectedForRoot += 1
          }
        }
      }
    }

    if (signal?.aborted) throw new Error('Scan cancelled')
    const stopReason = timedOut ? 'time-limit' : omittedFiles ? 'result-limit' : unreadableCount ? 'unreadable' : null
    const statRow = { ruleId: measurement.ruleId || null, ruleLabel: measurement.ruleLabel || measurement.name, root: measurement.root,
      scannedFiles, matchedFiles, matchedBytes, listedFiles: collectedForRoot, omittedFiles, unreadableCount, busyCount,
      tooNewFiles, excludedByPattern, eligibleFiles, preservedFiles, ignoredFiles, ignoredLocations, softwareRunning: measurement.softwareRunning === true,
      servicesRunning: measurement.servicesRunning === true, ruleCompatibilityStatus: measurement.ruleCompatibilityStatus,
      ruleResult: measurement.result || null, rulePlainSummary: measurement.plainSummary || null,
      ruleRisk: measurement.ruleRisk || measurement.risk || null, ruleMinAgeHours: measurement.ruleMinAgeHours ?? null }
    if (stopReason) {
      for (let entryIndex = 0; entryIndex < localEntries.length; entryIndex += 1) {
        localEntries[entryIndex].scanPartial = true
        localEntries[entryIndex].scanPartialReason = stopReason
      }
      localTruncations.push({
        id: measurement.id,
        ruleId: measurement.ruleId || null,
        ruleLabel: measurement.ruleLabel || measurement.name,
        ruleRoot: measurement.root,
        risk: measurement.risk,
        reason: stopReason,
        collected: collectedForRoot,
        matched: matchedFiles,
        omitted: omittedFiles,
        unreadableCount,
        busyCount,
        maxEntries
      })
    }

    if (busyCount > 0) {
      localTruncations.push({
        id: measurement.id,
        ruleId: measurement.ruleId || null,
        ruleLabel: measurement.ruleLabel || measurement.name,
        ruleRoot: measurement.root,
        risk: measurement.risk,
        reason: 'busy',
        busyCount,
        collected: collectedForRoot,
        matched: matchedFiles
      })
    }

    completedCandidates += 1
    reportProgress(onProgress, {
      progress: 72 + Math.round((completedCandidates / Math.max(1, candidates.length)) * 25),
      phase: `正在整理清理清单：${measurement.name}`,
      cleanupItems: sharedCollected
    })
    perCandidate[index] = { entries: localEntries, truncations: localTruncations, statRow }
  }

  async function worker() {
    while (cursor < candidates.length) {
      if (signal?.aborted) throw new Error('Scan cancelled')
      const index = cursor++
      await scanCandidate(index)
    }
  }

  const concurrency = Math.min(CLEANUP_CANDIDATE_CONCURRENCY, Math.max(1, candidates.length))
  await Promise.all(Array.from({ length: concurrency }, worker))

  const entries = []
  const truncations = []
  const statistics = []
  for (const part of perCandidate) {
    if (!part) continue
    entries.push(...part.entries)
    truncations.push(...part.truncations)
    statistics.push(part.statRow)
  }
  return { entries, truncations, statistics }
}

function isTrustedCleanupCandidate(measurement, targetPath, risks) {
  if (!measurement.cleanupCandidate) return false
  if (measurement.safeCleanup === true) return true
  if (!risks.safeRoots.some((root) => isSameOrInside(targetPath, root))) return false

  const insideProtectedRoot = risks.protectedRoots.some((root) => isSameOrInside(targetPath, root))
  return !insideProtectedRoot || measurement.id === 'junk-windows-temp'
}

async function loadRuleCandidatesFailClosed(driveLetter, ruleBuilder = buildCleanupRuleCandidates, signal) {
  try {
    const build = await ruleBuilder({ drive: driveLetter, signal })
    if (signal?.aborted) throw Object.assign(Error('扫描已停止。'), { code: 'ABORT_ERR' })
    return {
      candidates: Array.isArray(build?.candidates) ? build.candidates : [],
      audit: build?.audit || null,
      error: null
    }
  } catch (error) {
    if (signal?.aborted || error?.code === 'ABORT_ERR') throw error
    return {
      candidates: [],
      audit: null,
      error: String(error?.message || 'Cleanup rules could not be loaded')
    }
  }
}

async function addDataDriveCandidates(candidates, driveLetter) {
  if (normalizeDriveLetter(driveLetter) === 'C:') return

  const root = driveRoot(driveLetter)
  let entries
  try {
    entries = await fsp.readdir(root, { withFileTypes: true })
  } catch {
    return
  }

  const protectedNames = new Set([
    '$recycle.bin',
    'system volume information',
    'windows',
    'program files',
    'program files (x86)',
    'programdata'
  ])
  const existing = new Set(candidates.map((candidate) => path.win32.normalize(candidate.root).toLowerCase()))
  const sortedEntries = entries
    .filter((entry) => !entry.name.startsWith('$') && !protectedNames.has(entry.name.toLowerCase()))
    .sort((a, b) => a.name.localeCompare(b.name))
    .slice(0, MAX_DATA_ROOT_CANDIDATES)

  for (const entry of sortedEntries) {
    const entryPath = path.join(root, entry.name)
    const normalizedPath = path.win32.normalize(entryPath).toLowerCase()
    if (existing.has(normalizedPath)) continue
    existing.add(normalizedPath)

    candidates.push({
      id: `data-${entry.name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`,
      category: 'files',
      name: entry.name,
      root: path.normalize(entryPath),
      type: 'folder',
      what: '数据盘中的普通目录。仅凭文件夹名称不把它认定为软件。',
      result: '这里只统计占用，不提供直接删除入口。',
      cleanupCandidate: false
    })
  }
}

function buildUserFolderCandidate(home, name) {
  const isDownloads = name === 'Downloads'
  return {
    id: `files-${name.toLowerCase()}`,
    category: 'files',
    name,
    root: path.join(home, name),
    type: name === 'Videos' || name === 'Pictures' ? 'media' : 'folder',
    what: isDownloads ? '浏览器和软件默认保存下载内容的个人文件夹。' : '当前用户常用文件夹中的实际内容。',
    result: isDownloads ? '这里只显示占用和位置，不会加入清理清单；请打开文件夹后自行确认。' : '删除前请先确认是否仍然需要。',
    plainSummary: isDownloads ? '这是下载文件夹，只提醒你查看占用，不会自动勾选或清理里面的文件。' : undefined,
    cleanupCandidate: false
  }
}

async function createCandidates(driveLetter, signal) {
  const root = driveRoot(driveLetter)
  const home = os.homedir()
  const sameDrive = home.slice(0, 2).toUpperCase() === normalizeDriveLetter(driveLetter)
  const candidates = []
  let cleanupRuleAudit = null
  let cleanupRuleError = null

  function add(candidate) {
    candidates.push({ ...candidate, root: path.normalize(candidate.root) })
  }

  add({
    id: 'system-windows', category: 'system', name: 'Windows', root: path.join(root, 'Windows'),
    type: 'folder', what: '系统运行需要的核心目录。', result: '系统目录只读，不能直接删除。'
  })

  const [software, ruleBuild] = await Promise.all([
    require('./unified-runtime').unifiedRuntime() ? Promise.resolve([]) : listUserSoftware({ drive: driveLetter }), loadRuleCandidatesFailClosed(driveLetter, buildCleanupRuleCandidates, signal)
  ])
  if (signal?.aborted) throw Object.assign(Error('扫描已停止。'), { code: 'ABORT_ERR' })
  for (const item of software) {
    add({
      id: item.id,
      category: 'apps',
      name: item.name,
      root: item.path,
      type: 'app',
      itemKind: item.itemKind,
      what: item.what,
      result: item.result,
      plainSummary: item.plainSummary,
      purposeCategory: item.purposeCategory,
      purposeLabel: item.purposeLabel,
      purposeSummary: item.purposeSummary,
      purposeConfidence: item.purposeConfidence,
      softwareSource: item.source,
      softwareSourceLabel: item.sourceLabel,
      shortcutPath: item.shortcutPath,
      sizePath: item.sizePath,
      sizeScope: item.sizeScope,
      sizeUnknown: item.bytes == null,
      measurementOverride: {
        bytes: Number.isFinite(item.bytes) ? item.bytes : 0,
        fileCount: Number.isInteger(item.sizeFileCount)
          ? item.sizeFileCount
          : (item.bytes == null ? 0 : 1),
        folderCount: 0,
        unreadableCount: 0,
        partial: item.sizePartial === true
      },
      cleanupCandidate: false
    })
  }

  cleanupRuleAudit = ruleBuild.audit
  cleanupRuleError = ruleBuild.error
  for (const candidate of ruleBuild.candidates) add(candidate)

  if (sameDrive) {
    for (const name of ['Desktop', 'Documents', 'Downloads', 'Pictures', 'Videos']) {
      add(buildUserFolderCandidate(home, name))
    }
  }

  await addDataDriveCandidates(candidates, driveLetter)
  return { candidates, cleanupRuleAudit, cleanupRuleError }
}

function getRiskRoots(driveLetter) {
  const root = driveRoot(driveLetter)
  const home = os.homedir()
  const safeRoots = [path.join(root, 'Windows', 'Temp')]
  if (home.slice(0, 2).toUpperCase() === normalizeDriveLetter(driveLetter)) {
    if (process.env.TEMP) safeRoots.push(process.env.TEMP)
    if (process.env.LOCALAPPDATA) safeRoots.push(path.join(process.env.LOCALAPPDATA, 'Temp'))
  }

  return {
    protectedRoots: [
      path.join(root, 'Windows'),
      path.join(root, 'Program Files'),
      path.join(root, 'Program Files (x86)'),
      path.join(root, 'ProgramData'),
      path.join(root, 'pagefile.sys'),
      path.join(root, 'hiberfil.sys')
    ],
    safeRoots
  }
}

function makeCategory(key, name, tone, note, measurements) {
  const categoryMeasurements = measurements.filter((measurement) => measurement.category === key)
  const measuredItems = key === 'apps' ? uniqueSoftwareOccupancy(categoryMeasurements) : categoryMeasurements
  const bytes = measuredItems.reduce((sum, item) => sum + item.bytes, 0)
  const count = key === 'apps'
    ? categoryMeasurements.length
    : categoryMeasurements.reduce((sum, item) => sum + item.fileCount, 0)

  return {
    key,
    name,
    bytes,
    sizeGb: toGb(bytes),
    count,
    tone,
    note,
    partial: measuredItems.some(item => item.partial || item.sizeScope === 'executable-only'),
    files: categoryMeasurements.map((item) => ({
      id: item.id,
      name: item.name,
      path: item.root,
      sizeGb: item.sizeGb,
      bytes: item.bytes,
      modified: item.partial ? '已完成部分统计' : '刚刚扫描',
      type: item.type,
      what: item.what,
      result: item.result,
      plainSummary: item.plainSummary,
      explanationKind: item.explanationKind,
      purposeLabel: item.purposeLabel,
      purposeSummary: item.purposeSummary,
      explanationSource: item.explanationSource,
      explanationConfidence: item.explanationConfidence,
      explanationEvidence: item.explanationEvidence,
      ruleId: item.ruleId,
      ruleLabel: item.ruleLabel,
      ruleDeclaredRisk: item.ruleDeclaredRisk,
      ruleCompatibilityStatus: item.ruleCompatibilityStatus,
      ruleDetectedVersion: item.ruleDetectedVersion,
      ruleSource: item.ruleSource,
      ruleSourceUrl: item.ruleSourceUrl,
      ruleLicense: item.ruleLicense,
      ruleTestedPlatform: item.ruleTestedPlatform,
      ruleTestedProduct: item.ruleTestedProduct,
      ruleVersionRange: item.ruleVersionRange,
      ruleTestMethod: item.ruleTestMethod,
      ruleMinAgeHours: item.ruleMinAgeHours,
      ruleRecentReview: item.ruleRecentReview,
      ruleCategory: item.ruleCategory,
      cleanupOperation: item.cleanupOperation,
      ruleFileLayout: item.ruleFileLayout,
      ruleRecursive: item.ruleRecursive,
      profilePattern: item.profilePattern,
      includePatterns: item.includePatterns,
      excludePatterns: item.excludePatterns,
      requiresSoftwareClosed: item.requiresSoftwareClosed,
      softwareRunning: item.softwareRunning,
      processNames: item.processNames,
      requiresServicesStopped: item.requiresServicesStopped,
      servicesRunning: item.servicesRunning,
      serviceNames: item.serviceNames,
      risk: item.risk,
      softwareSource: item.softwareSource,
      softwareSourceLabel: item.softwareSourceLabel,
      shortcutPath: item.shortcutPath,
      sizePath: item.sizePath,
      sizeScope: item.sizeScope,
      sizePartial: item.partial === true,
      sizeUnknown: item.sizeUnknown === true
    }))
  }
}

function uniqueSoftwareOccupancy(software) {
  const unique = []
  const ordered = software.map(item => ({ ...item, root: item.sizePath || item.root }))
    .sort((a, b) => a.root.length - b.root.length)
  for (const item of ordered) {
    const covering = unique.find(outer => isSameOrInside(item.root, outer.root))
    if (covering) {
      // Partial parent measurements are lower bounds, never add a child a second time.
      covering.bytes = Math.max(covering.bytes, item.bytes)
      covering.fileCount = Math.max(covering.fileCount || 0, item.fileCount || 0)
      covering.partial ||= item.partial
    } else unique.push({ ...item })
  }
  return unique
}

function removeSoftwareOverlap(measurements) {
  const software = uniqueSoftwareOccupancy(measurements.filter((measurement) => measurement.category === 'apps'))
  return measurements.map((measurement) => {
    if (measurement.category === 'apps') return measurement
    const overlappingSoftware = software.filter((item) => isSameOrInside(item.root, measurement.root))
    if (overlappingSoftware.length === 0) return measurement
    const overlappingBytes = overlappingSoftware.reduce((sum, item) => sum + item.bytes, 0)
    const overlappingFiles = overlappingSoftware.reduce((sum, item) => sum + item.fileCount, 0)
    const bytes = Math.max(0, measurement.bytes - overlappingBytes)
    return {
      ...measurement,
      bytes,
      sizeGb: toGb(bytes),
      fileCount: Math.max(0, measurement.fileCount - overlappingFiles)
    }
  })
}

async function scanDrive(letter, { signal, onProgress, exclusions = [] } = {}) {
  const { waitForTask } = require('./unified-runtime')
  reportProgress(onProgress, { progress: 2, phase: '正在读取磁盘信息' })
  const drive = await waitForTask(() => readDriveStatsAsync(letter), signal)
  reportProgress(onProgress, { progress: 3, phase: '正在识别已安装应用' })
  const shared = require('./unified-runtime').unifiedRuntime()
  const ruleBuild = shared?.scopeManaged ? await waitForTask(() => loadRuleCandidatesFailClosed(drive.letter, buildCleanupRuleCandidates, signal), signal) : null
  const candidateBuild = ruleBuild ? { candidates: ruleBuild.candidates, cleanupRuleAudit: ruleBuild.audit, cleanupRuleError: ruleBuild.error } : await waitForTask(() => createCandidates(drive.letter, signal), signal)
  const candidates = candidateBuild.candidates
  reportProgress(onProgress, { progress: 5, phase: '正在准备安全扫描范围' })
  async function analyze(scanSignal = signal) {
  const indexedFs = shared ? await shared.filesystem(`${drive.letter}\\`, { signal: scanSignal }) : null
  try {
  const measurements = await measureCandidates(candidates, scanSignal, onProgress, indexedFs)
  const risks = getRiskRoots(drive.letter)
  reportProgress(onProgress, { progress: 72, phase: '正在判断文件风险等级' })
  const classified = measurements.map((measurement) => {
    const explanation = measurement.softwareSource
      ? {
          what: measurement.what,
          result: measurement.result,
          kind: 'software',
          source: 'software-definition',
          confidence: 1,
          evidence: [measurement.softwareSourceLabel]
        }
      : explainFile({
          name: measurement.name,
          path: measurement.root,
          type: measurement.type,
          parentWhat: measurement.what,
          parentResult: measurement.result
        })
    const baseRisk = determineBaseRisk(measurement, measurement.root, risks)
    const risk = adjustRiskForExplanation(baseRisk, explanation)

    return {
      ...measurement,
      what: explanation.what,
      result: explanation.result,
      plainSummary: measurement.plainSummary || buildPlainSummary(explanation, risk),
      explanationKind: explanation.kind,
      explanationSource: explanation.source,
      explanationConfidence: explanation.confidence,
      explanationEvidence: explanation.evidence,
      risk
    }
  })
  const nonOverlappingClassified = removeSoftwareOverlap(classified)
  const indexedPlan = indexedFs ? await require('./indexed-cleanup').buildIndexedCleanup(nonOverlappingClassified, indexedFs, scanSignal, exclusions, onProgress) : null
  const cleanupCollection = indexedPlan || await collectCleanupEntries(nonOverlappingClassified, risks, scanSignal, onProgress, { exclusions })
  reportProgress(onProgress, { progress: 98, phase: '正在生成扫描结果' })

  const result = {
    drive,
    partial: Boolean(indexedFs?.snapshot?.state?.partial) || nonOverlappingClassified.some((measurement) => measurement.partial || measurement.sizeScope === 'executable-only') || cleanupCollection.truncations.length > 0,
    cleanupRuleAudit: candidateBuild.cleanupRuleAudit,
    cleanupRuleError: candidateBuild.cleanupRuleError,
    cleanupScanTruncations: cleanupCollection.truncations,
    cleanupScanStats: cleanupCollection.statistics,
    cleanupReadStatus: indexedFs?.snapshot?.state ? {
      root: indexedFs.snapshot.state.root, enumerationComplete: indexedFs.snapshot.state.enumerationComplete === true,
      unreadable: indexedFs.snapshot.state.unreadable, permissions: indexedFs.snapshot.state.permissions
    } : null,
    indexedCleanup: indexedPlan ? { filename: indexedPlan.filename, rules: indexedPlan.rules, summary: indexedPlan.summary } : null,
    categories: [
      makeCategory('system', '系统', 'danger', '系统目录只展示，不提供删除入口。', nonOverlappingClassified),
      makeCategory('apps', '软件', 'caution', '桌面快捷方式对应的软件，以及下载后需手动打开的图形界面程序。', nonOverlappingClassified),
      makeCategory('files', '文件夹', 'info', '下载、文档、图片、视频等用户文件夹的实际占用。', nonOverlappingClassified),
      makeCategory('junk', '临时文件', 'safe', '经过安全规则确认的缓存与临时目录占用。', nonOverlappingClassified)
    ],
    cleanupGroups: indexedPlan ? ['safe', 'caution'].map(key => {
      const rules = indexedPlan.summary.groups.filter(group => group.risk === key)
      return { key, items: [],
        totalItems: rules.reduce((n, group) => n + group.count, 0),
        totalBytes: rules.reduce((n, group) => n + group.bytes, 0),
        // The home preview needs names and sizes, not an empty item list: the
        // indexed plan only carries per-rule totals, not the files themselves.
        rules: rules.map(group => ({ name: group.label || '缓存', path: group.root || '', count: group.count, bytes: group.bytes })).sort((a, b) => b.bytes - a.bytes) }
    }) : buildCleanupGroups([
      ...cleanupCollection.entries.filter(item => ['safe', 'caution'].includes(item.risk) && !localReviewReason({ ...item, path: item.root })),
      ...nonOverlappingClassified.filter((measurement) => measurement.risk === 'forbidden')
    ])
  }
  reportProgress(onProgress, { progress: 100, phase: '扫描完成' })
  return result
  } finally { indexedFs?.close() }
  }
  return shared?.scopeManaged ? shared.run({ label: '日常清理', root: `${drive.letter}\\`, scopes: candidates.map(candidate => candidate.root), signal, onProgress }, (_snapshot, taskSignal) => analyze(taskSignal)) : analyze()
}

module.exports = {
  listDrives,
  listDrivesAsync,
  readDriveStatsAsync,
  scanDrive,
  normalizeDriveLetter,
  measureCandidates,
  makeCategory,
  removeSoftwareOverlap,
  matchesFilePattern,
  ruleAllowsFile,
  adjustRiskForExplanation,
  determineBaseRisk,
  collectCleanupEntries,
  loadRuleCandidatesFailClosed,
  buildUserFolderCandidate
}
