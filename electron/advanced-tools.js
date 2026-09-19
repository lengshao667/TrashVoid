const crypto = require('node:crypto')
const { execFile } = require('node:child_process')
const fs = require('node:fs')
const fsp = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { listUserSoftware } = require('./software-catalog')
const { describeSoftwarePurpose } = require('./software-purpose')
const { explainFile, buildPlainSummary } = require('./file-explainer')

const MAX_ROOTS = 24
const MAX_FILES = 120000
const MAX_HASH_FILES = 4000
const MAX_FULL_SCAN_MS = 60000
const RECYCLE_RETENTION_DAYS = new Set([7, 30, 60])
const WINDOWS_FILETIME_EPOCH_MS = 11644473600000n
const execFileAsync = (...args) => new Promise((resolve, reject) => execFile(...args, (error, stdout) => error ? reject(error) : resolve(stdout)))

function parseRegistryNumber(value) {
  const text = String(value || '').trim().toLowerCase()
  if (!text) return 0
  return text.startsWith('0x') ? Number.parseInt(text, 16) : Number(text)
}

function decodeWindowsRegistryOutput(output) {
  if (typeof output === 'string') return output
  const utf8 = Buffer.from(output).toString('utf8')
  if (!utf8.includes('\uFFFD')) return utf8
  try {
    return new TextDecoder('gb18030').decode(output)
  } catch {
    return Buffer.from(output).toString('utf8')
  }
}

function executablePathFromRegistryValue(value) {
  const text = String(value || '').trim()
  const quoted = text.match(/"([^"\r\n]+\.exe)"/i)
  if (quoted) return quoted[1]
  const plain = text.match(/([A-Za-z]:\\[^\r\n]+?\.exe)(?:,\d+)?(?:\s|$)/i)
  return plain?.[1] || ''
}

function locationFromRegistryRecord(record) {
  const explicit = String(record.installlocation || '').trim().replace(/^"|"$/g, '')
  if (explicit) return explicit
  const executable = executablePathFromRegistryValue(record.displayicon || record.uninstallstring)
  return executable ? path.dirname(executable) : ''
}

function normalizeProductName(value) {
  return String(value || '')
    .toLowerCase()
    .replace(/\bv?\d+(?:\.\d+)+(?:\.\d+)?\b/g, '')
    .replace(/\b(x64|x86|64-bit|32-bit|64bit|32bit|setup|installer)\b/g, '')
    .replace(/(?:64位|32位|中文版|汉化版)/g, '')
    .replace(/[^a-z0-9\u4e00-\u9fff]+/g, '')
}

function isStrongLeftoverMatch(app, entryName, existsSync = fs.existsSync) {
  if (app.systemComponent || app.uninstallAvailable) return false
  if (app.location && existsSync(app.location)) return false
  const appName = normalizeProductName(app.name)
  const directoryName = normalizeProductName(entryName)
  return appName.length >= 5 && appName === directoryName
}

function normalizeDrive(value) {
  const match = String(value).match(/^([A-Za-z]):?$/)
  if (!match) throw new Error('Invalid drive letter')
  return `${match[1].toUpperCase()}:`
}

function getFullDriveRoots(drive) {
  return [`${normalizeDrive(drive)}\\`]
}

async function getUserAnalysisRoots(drive) {
  const normalizedDrive = normalizeDrive(drive)
  const root = `${normalizedDrive}\\`
  const home = os.homedir()
  const roots = []

  if (home.slice(0, 2).toUpperCase() === normalizedDrive) {
    roots.push(...['Desktop', 'Documents', 'Downloads', 'Pictures', 'Videos'].map((name) => path.join(home, name)))
  }

  if (normalizedDrive !== 'C:') {
    try {
      const entries = await fsp.readdir(root, { withFileTypes: true })
      roots.push(...entries
        .filter((entry) => entry.isDirectory() && !entry.name.startsWith('$'))
        .sort((a, b) => a.name.localeCompare(b.name))
        .slice(0, MAX_ROOTS)
        .map((entry) => path.join(root, entry.name)))
    } catch {
      // The drive may become unavailable while the user is working.
    }
  }

  return [...new Set(roots.map((item) => path.normalize(item)))].filter((item) => {
    try {
      return require('node:fs').existsSync(item)
    } catch {
      return false
    }
  })
}

async function collectFiles(roots, { maxFiles = MAX_FILES, maxDurationMs = MAX_FULL_SCAN_MS } = {}) {
  const queue = [...roots]
  let queueIndex = 0
  const files = []
  const deadline = Date.now() + maxDurationMs

  while (queueIndex < queue.length && files.length < maxFiles && Date.now() < deadline) {
    const current = queue[queueIndex]
    queueIndex += 1
    let entries
    try {
      entries = await fsp.readdir(current, { withFileTypes: true })
    } catch {
      continue
    }

    for (const entry of entries) {
      if (files.length >= maxFiles || Date.now() >= deadline) break
      const entryPath = path.join(current, entry.name)
      try {
        if (entry.isDirectory()) queue.push(entryPath)
        else if (entry.isFile()) {
          const stat = await fsp.stat(entryPath)
          files.push({ path: entryPath, size: stat.size, modifiedAt: stat.mtimeMs })
        }
      } catch {
        // Files can disappear or be protected during analysis.
      }
    }
    if (files.length % 250 === 0) await new Promise((resolve) => setImmediate(resolve))
  }

  return {
    files,
    scannedFiles: files.length,
    partial: queueIndex < queue.length || files.length >= maxFiles || Date.now() >= deadline
  }
}

function toGb(bytes) {
  return Number((bytes / 1024 ** 3).toFixed(2))
}

function isSameOrInside(targetPath, rootPath) {
  if (!targetPath || !rootPath) return false
  const target = path.win32.normalize(targetPath).replace(/[\\/]$/, '').toLowerCase()
  const root = path.win32.normalize(rootPath).replace(/[\\/]$/, '').toLowerCase()
  return target === root || target.startsWith(`${root}\\`)
}

function riskForPath(targetPath) {
  const protectedRoots = [
    process.env.SystemRoot,
    process.env.ProgramFiles,
    process.env['ProgramFiles(x86)'],
    process.env.PROGRAMDATA
  ].filter(Boolean)
  const safeRoots = [
    process.env.TEMP,
    process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'Temp')
  ].filter(Boolean)

  if (protectedRoots.some((root) => isSameOrInside(targetPath, root))) return 'forbidden'
  if (safeRoots.some((root) => isSameOrInside(targetPath, root))) return 'safe'
  return 'caution'
}

function explainAdvancedFile(targetPath) {
  let risk = riskForPath(targetPath)
  const explanation = explainFile({
    name: path.basename(targetPath),
    path: targetPath,
    type: 'file'
  })
  if (risk === 'safe' && explanation.source === 'context-rule') risk = 'caution'
  if (explanation.preserve) risk = 'forbidden'
  return {
    risk,
    what: explanation.what,
    result: explanation.result,
    plainSummary: buildPlainSummary(explanation, risk),
    explanationKind: explanation.kind,
    explanationSource: explanation.source,
    explanationConfidence: explanation.confidence,
    explanationEvidence: explanation.evidence
  }
}

async function findLargeFiles(drive) {
  const result = await collectFiles(getFullDriveRoots(drive))
  return {
    items: result.files
      .sort((a, b) => b.size - a.size)
      .slice(0, 50)
      .map((file, index) => {
        const explanation = explainAdvancedFile(file.path)
        return {
          id: `large-${index}`,
          name: path.basename(file.path),
          path: file.path,
          bytes: file.size,
          sizeGb: toGb(file.size),
          modified: new Date(file.modifiedAt).toLocaleDateString('zh-CN'),
          ...explanation
        }
      }),
    scannedFiles: result.scannedFiles,
    partial: result.partial
  }
}

async function hashFile(filePath) {
  const hash = crypto.createHash('sha256')
  const stream = fs.createReadStream(filePath)
  for await (const chunk of stream) hash.update(chunk)
  return hash.digest('hex')
}

async function findDuplicates(drive) {
  const result = await collectFiles(await getUserAnalysisRoots(drive), {
    maxFiles: MAX_HASH_FILES,
    maxDurationMs: 30000
  })
  const files = result.files
  const bySize = new Map()
  for (const file of files) {
    if (file.size === 0) continue
    const sameSize = bySize.get(file.size) || []
    sameSize.push(file)
    bySize.set(file.size, sameSize)
  }

  const groups = []
  for (const sameSize of bySize.values()) {
    if (sameSize.length < 2) continue
    const byHash = new Map()
    for (const file of sameSize) {
      try {
        const hash = await hashFile(file.path)
        const sameHash = byHash.get(hash) || []
        sameHash.push(file)
        byHash.set(hash, sameHash)
      } catch {
        // Ignore files that cannot be read.
      }
    }
    for (const duplicateFiles of byHash.values()) {
      if (duplicateFiles.length < 2) continue
      const copies = duplicateFiles.map((file, index) => ({
        id: `copy-${groups.length}-${index}`,
        name: path.basename(file.path),
        path: file.path,
        bytes: file.size,
        sizeGb: toGb(file.size),
        modified: new Date(file.modifiedAt).toLocaleDateString('zh-CN'),
        ...explainAdvancedFile(file.path)
      }))
      groups.push({
        id: `duplicate-${groups.length}`,
        name: path.basename(duplicateFiles[0].path),
        bytes: duplicateFiles[0].size,
        sizeGb: toGb(duplicateFiles[0].size),
        count: duplicateFiles.length,
        reclaimableBytes: duplicateFiles[0].size * (duplicateFiles.length - 1),
        reclaimableGb: toGb(duplicateFiles[0].size * (duplicateFiles.length - 1)),
        files: duplicateFiles.map((file) => file.path),
        copies,
        plainSummary: '这些文件内容完全相同，先选择要保留的一份，再把其余副本移入回收站。'
      })
    }
  }

  return {
    groups: groups
      .sort((a, b) => b.reclaimableBytes - a.reclaimableBytes || b.bytes - a.bytes)
      .slice(0, 50),
    scannedFiles: result.scannedFiles,
    partial: result.partial
  }
}

async function getReportData(drive) {
  const [largeFileResult, duplicateResult] = await Promise.all([
    findLargeFiles(drive),
    findDuplicates(drive)
  ])
  return {
    drive: normalizeDrive(drive),
    generatedAt: new Date().toISOString(),
    largeFiles: largeFileResult.items,
    duplicates: duplicateResult.groups,
    analysis: {
      largeFilesScanned: largeFileResult.scannedFiles,
      largeFilesPartial: largeFileResult.partial,
      duplicatesScanned: duplicateResult.scannedFiles,
      duplicatesPartial: duplicateResult.partial
    }
  }
}

function encodePowerShell(script) {
  return Buffer.from(script, 'utf16le').toString('base64')
}

async function runPowerShellJson(script) {
  const powershellPath = process.env.SystemRoot
    ? path.join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
    : 'powershell.exe'
  const output = await execFileAsync(powershellPath, [
    '-NoLogo',
    '-NoProfile',
    '-NonInteractive',
    '-ExecutionPolicy',
    'Bypass',
    '-EncodedCommand',
    encodePowerShell(script)
  ], { windowsHide: true, timeout: 30000 })
  return JSON.parse(String(output).trim())
}

function normalizeRecycleRetentionDays(value) {
  const days = Number(value)
  if (!Number.isInteger(days) || !RECYCLE_RETENTION_DAYS.has(days)) {
    throw new Error('Recycle Bin retention must be 7, 30 or 60 days')
  }
  return days
}

function isRecycleManifestValid(manifest, nowMs = Date.now()) {
  if (!manifest || !Number.isFinite(manifest.expiresAt) || manifest.expiresAt < nowMs) return false
  if (!Array.isArray(manifest.items)) return false
  try {
    normalizeRecycleRetentionDays(manifest.retentionDays)
    return true
  } catch {
    return false
  }
}

function parseRecycleMetadataBuffer(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 24) return null
  const version = buffer.readBigInt64LE(0)
  const originalBytes = buffer.readBigInt64LE(8)
  const deletedFileTime = buffer.readBigInt64LE(16)
  if (![1n, 2n].includes(version) || originalBytes < 0n || originalBytes > BigInt(Number.MAX_SAFE_INTEGER)) return null
  if (deletedFileTime <= WINDOWS_FILETIME_EPOCH_MS * 10000n) return null

  const deletedAtMs = Number((deletedFileTime / 10000n) - WINDOWS_FILETIME_EPOCH_MS)
  if (!Number.isSafeInteger(deletedAtMs) || deletedAtMs <= 0 || deletedAtMs > Date.now() + 24 * 60 * 60 * 1000) return null
  let originalPath = ''
  if (version === 1n && buffer.length > 24) {
    originalPath = buffer.subarray(24, Math.min(buffer.length, 24 + 520)).toString('utf16le').split('\0')[0]
  } else if (version === 2n && buffer.length >= 28) {
    const characterCount = buffer.readUInt32LE(24)
    const end = 28 + characterCount * 2
    if (characterCount < 1 || characterCount > 32768 || end > buffer.length) return null
    originalPath = buffer.subarray(28, end).toString('utf16le').replace(/\0+$/g, '')
  }
  return { bytes: Number(originalBytes), deletedAtMs, originalPath }
}

async function readRecycleMetadata(metadataPath) {
  const stat = await fsp.stat(metadataPath)
  if (!stat.isFile() || stat.size < 24 || stat.size > 64 * 1024) return null
  return parseRecycleMetadataBuffer(await fsp.readFile(metadataPath))
}

async function listCurrentUserRecycleRoots() {
  if (process.platform !== 'win32') return []
  const result = await runPowerShellJson(`
    $sid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
    $roots = @(Get-CimInstance Win32_LogicalDisk -Filter "DriveType=3" | ForEach-Object {
      $bin = [IO.Path]::Combine($_.DeviceID + '\\', '$Recycle.Bin', $sid)
      if (Test-Path -LiteralPath $bin) { $bin }
    })
    [PSCustomObject]@{ roots = $roots } | ConvertTo-Json -Compress
  `)
  const roots = Array.isArray(result.roots) ? result.roots : (result.roots ? [result.roots] : [])
  return roots.map((root) => path.resolve(String(root)))
}

async function measureRecyclePayload(payloadPath, state) {
  const firstStat = await fsp.lstat(payloadPath)
  if (!firstStat.isDirectory()) return { bytes: firstStat.size, partial: false }

  const queue = [payloadPath]
  let bytes = 0
  while (queue.length > 0) {
    if (state.visited >= 50000 || Date.now() >= state.deadline) return { bytes, partial: true }
    const directory = queue.pop()
    let entries
    try {
      entries = await fsp.readdir(directory, { withFileTypes: true })
    } catch {
      return { bytes, partial: true }
    }
    for (const entry of entries) {
      state.visited += 1
      if (state.visited >= 50000 || Date.now() >= state.deadline) return { bytes, partial: true }
      const entryPath = path.join(directory, entry.name)
      if (entry.isSymbolicLink()) continue
      if (entry.isDirectory()) queue.push(entryPath)
      else if (entry.isFile()) {
        try {
          bytes += (await fsp.stat(entryPath)).size
        } catch {
          return { bytes, partial: true }
        }
      }
    }
  }
  return { bytes, partial: false }
}

async function scanRecycleBinRoots(roots, { retentionDays = 30, nowMs = Date.now() } = {}) {
  const days = normalizeRecycleRetentionDays(retentionDays)
  const cutoffMs = nowMs - days * 24 * 60 * 60 * 1000
  const items = []
  let orphanMetadataCount = 0
  let invalidMetadataCount = 0
  let scanPartial = false
  let processedMetadata = 0
  const measureState = { visited: 0, deadline: Date.now() + 5000 }

  for (const recycleRoot of roots) {
    let entries
    try {
      entries = await fsp.readdir(recycleRoot, { withFileTypes: true })
    } catch {
      scanPartial = true
      continue
    }

    for (const entry of entries) {
      if (!entry.isFile() || !/^\$I.+/i.test(entry.name)) continue
      processedMetadata += 1
      if (processedMetadata > 100000) {
        scanPartial = true
        break
      }

      const metadataPath = path.join(recycleRoot, entry.name)
      const payloadPath = path.join(recycleRoot, `$R${entry.name.slice(2)}`)
      let payloadStat
      try {
        payloadStat = await fsp.lstat(payloadPath)
      } catch {
        orphanMetadataCount += 1
        continue
      }

      let metadata
      try {
        metadata = await readRecycleMetadata(metadataPath)
      } catch {
        metadata = null
      }
      if (!metadata) {
        invalidMetadataCount += 1
        continue
      }

      let measurement = { bytes: metadata.bytes, partial: false }
      try {
        measurement = await measureRecyclePayload(payloadPath, measureState)
      } catch {
        measurement.partial = true
      }
      scanPartial ||= measurement.partial
      const bytes = Math.max(metadata.bytes, measurement.bytes)
      items.push({
        id: crypto.createHash('sha256').update(`${recycleRoot}\0${entry.name}\0${metadata.deletedAtMs}`).digest('hex').slice(0, 24),
        recycleRoot: path.resolve(recycleRoot),
        metadataPath,
        payloadPath,
        metadataName: entry.name,
        bytes,
        deletedAtMs: metadata.deletedAtMs,
        topLevelSymbolicLink: payloadStat.isSymbolicLink()
      })
    }
    if (processedMetadata > 100000) break
  }

  const eligibleItems = items.filter((item) => item.deletedAtMs <= cutoffMs)
  const bytes = items.reduce((sum, item) => sum + item.bytes, 0)
  const eligibleBytes = eligibleItems.reduce((sum, item) => sum + item.bytes, 0)
  return {
    retentionDays: days,
    scannedAt: new Date(nowMs).toISOString(),
    cutoffMs,
    count: items.length,
    bytes,
    sizeGb: toGb(bytes),
    eligibleCount: eligibleItems.length,
    eligibleBytes,
    eligibleSizeGb: toGb(eligibleBytes),
    orphanMetadataCount,
    invalidMetadataCount,
    scanPartial,
    items: eligibleItems
  }
}

async function getRecycleBinSnapshot(retentionDays = 30) {
  if (process.platform !== 'win32') {
    return {
      retentionDays: normalizeRecycleRetentionDays(retentionDays),
      count: 0,
      bytes: 0,
      sizeGb: 0,
      eligibleCount: 0,
      eligibleBytes: 0,
      eligibleSizeGb: 0,
      orphanMetadataCount: 0,
      invalidMetadataCount: 0,
      scanPartial: false,
      items: []
    }
  }
  return scanRecycleBinRoots(await listCurrentUserRecycleRoots(), { retentionDays })
}

async function getRecycleBinInfo(retentionDays = 30) {
  const { items, cutoffMs, ...info } = await getRecycleBinSnapshot(retentionDays)
  return info
}

function normalizeRecyclePath(targetPath) {
  return path.resolve(targetPath).replace(/[\\/]$/, '').toLowerCase()
}

async function verifyNoRecycleLinks(payloadPath) {
  const queue = [payloadPath]
  const deadline = Date.now() + 5000
  let visited = 0
  while (queue.length > 0) {
    if (visited >= 100000 || Date.now() >= deadline) return false
    const current = queue.pop()
    const stat = await fsp.lstat(current)
    if (stat.isSymbolicLink()) return false
    if (!stat.isDirectory()) continue
    const entries = await fsp.readdir(current, { withFileTypes: true })
    for (const entry of entries) {
      visited += 1
      if (entry.isSymbolicLink()) return false
      if (entry.isDirectory()) queue.push(path.join(current, entry.name))
    }
  }
  return true
}

function isSafeRecycleOriginalPath(originalPath, recycleRoot) {
  if (typeof originalPath !== 'string' || !path.isAbsolute(originalPath) || /^\\\\/.test(originalPath)) return false
  const originalRoot = path.parse(originalPath).root.toLowerCase()
  const recycleDrive = path.parse(recycleRoot).root.toLowerCase()
  if (!originalRoot || originalRoot !== recycleDrive) return false
  const original = normalizeRecyclePath(originalPath)
  const recycle = normalizeRecyclePath(recycleRoot)
  return original !== recycle && !original.startsWith(`${recycle}\\`)
}

async function listPairedRecycleEntries(roots) {
  const items = []
  for (const recycleRoot of roots) {
    let entries
    try {
      entries = await fsp.readdir(recycleRoot, { withFileTypes: true })
    } catch {
      continue
    }
    for (const entry of entries) {
      if (!entry.isFile() || !/^\$I.+/i.test(entry.name)) continue
      const metadataPath = path.join(recycleRoot, entry.name)
      const payloadPath = path.join(recycleRoot, `$R${entry.name.slice(2)}`)
      try {
        const [metadata, payloadStat] = await Promise.all([
          readRecycleMetadata(metadataPath),
          fsp.lstat(payloadPath)
        ])
        if (!metadata?.originalPath || payloadStat.isSymbolicLink()) continue
        items.push({
          id: crypto.createHash('sha256').update(`${recycleRoot}\0${entry.name}\0${metadata.deletedAtMs}`).digest('hex').slice(0, 24),
          recycleRoot: path.resolve(recycleRoot),
          metadataPath,
          payloadPath,
          metadataName: entry.name,
          originalPath: path.resolve(metadata.originalPath),
          bytes: metadata.bytes,
          deletedAtMs: metadata.deletedAtMs
        })
      } catch {
        // The Recycle Bin can change while it is being inspected.
      }
    }
  }
  return items
}

async function captureRecycleBinState(roots) {
  const allowedRoots = roots || await listCurrentUserRecycleRoots()
  const entries = await listPairedRecycleEntries(allowedRoots)
  return {
    roots: allowedRoots,
    metadataPaths: entries.map(item => normalizeRecyclePath(item.metadataPath))
  }
}

async function findNewRecycleItems(originalPaths, beforeState, { deletedAfterMs = 0, nowMs = Date.now() } = {}) {
  if (!beforeState?.roots?.length || !Array.isArray(originalPaths)) return []
  const before = new Set(beforeState.metadataPaths || [])
  const wanted = new Set(originalPaths.filter(value => typeof value === 'string' && path.isAbsolute(value)).map(normalizeRecyclePath))
  const matches = new Map()
  for (const item of await listPairedRecycleEntries(beforeState.roots)) {
    const original = normalizeRecyclePath(item.originalPath)
    if (before.has(normalizeRecyclePath(item.metadataPath)) || !wanted.has(original)) continue
    if (item.deletedAtMs < deletedAfterMs - 5000 || item.deletedAtMs > nowMs + 5000) continue
    if (!isSafeRecycleOriginalPath(item.originalPath, item.recycleRoot)) continue
    const previous = matches.get(original)
    if (!previous || previous.deletedAtMs < item.deletedAtMs) matches.set(original, item)
  }
  return [...matches.values()]
}

async function verifyRestoreParent(originalPath) {
  let current = path.dirname(originalPath)
  while (true) {
    const stat = await fsp.lstat(current)
    if (!stat.isDirectory() || stat.isSymbolicLink()) return false
    const parent = path.dirname(current)
    if (parent === current) return true
    current = parent
  }
}

async function restoreRecycleBinItems(items, { allowedRoots } = {}) {
  const roots = (allowedRoots || await listCurrentUserRecycleRoots()).map(normalizeRecyclePath)
  const results = []
  let count = 0
  let bytes = 0
  for (const item of Array.isArray(items) ? items : []) {
    let status = 'error'
    try {
      const recycleRoot = normalizeRecyclePath(item.recycleRoot)
      const metadataPath = path.resolve(item.metadataPath)
      const payloadPath = path.resolve(item.payloadPath)
      const metadataName = path.basename(metadataPath)
      const expectedPayloadName = `$R${metadataName.slice(2)}`
      const immediateChildren = normalizeRecyclePath(path.dirname(metadataPath)) === recycleRoot
        && normalizeRecyclePath(path.dirname(payloadPath)) === recycleRoot
      if (!roots.includes(recycleRoot) || !immediateChildren || !/^\$I.+/i.test(metadataName)
        || path.basename(payloadPath) !== expectedPayloadName || !isSafeRecycleOriginalPath(item.originalPath, item.recycleRoot)) {
        status = 'unsafe-path'
      } else {
        const [metadataStat, payloadStat, metadata] = await Promise.all([
          fsp.lstat(metadataPath),
          fsp.lstat(payloadPath),
          readRecycleMetadata(metadataPath)
        ])
        const unchanged = metadata
          && normalizeRecyclePath(metadata.originalPath) === normalizeRecyclePath(item.originalPath)
          && metadata.deletedAtMs === item.deletedAtMs
        if (!metadataStat.isFile() || metadataStat.isSymbolicLink() || payloadStat.isSymbolicLink() || !unchanged) {
          status = 'changed'
        } else if (await fsp.lstat(item.originalPath).then(() => true, error => error.code === 'ENOENT' ? false : Promise.reject(error))) {
          status = 'conflict'
        } else if (!await verifyRestoreParent(item.originalPath) || !await verifyNoRecycleLinks(payloadPath)) {
          status = 'unsafe-path'
        } else {
          await fsp.rename(payloadPath, item.originalPath)
          try {
            await fsp.unlink(metadataPath)
            status = 'restored'
          } catch {
            status = 'partial'
          }
          count += 1
          bytes += Number(item.bytes) || 0
        }
      }
    } catch (error) {
      status = error?.code === 'ENOENT' ? 'missing' : 'error'
    }
    results.push({ id: item.id, originalPath: item.originalPath, status, bytes: ['restored', 'partial'].includes(status) ? item.bytes : 0 })
  }
  const failed = results.filter(item => !['restored', 'partial'].includes(item.status)).length
  return { count, bytes, failed, results, status: failed ? 'partial' : 'done' }
}

async function deleteRecycleBinItems(items, {
  retentionDays = 30,
  allowedRoots,
  nowMs = Date.now(),
  onProgress
} = {}) {
  const days = normalizeRecycleRetentionDays(retentionDays)
  const roots = (allowedRoots || await listCurrentUserRecycleRoots()).map(normalizeRecyclePath)
  const cutoffMs = nowMs - days * 24 * 60 * 60 * 1000
  const results = []
  let count = 0
  let bytes = 0

  for (let index = 0; index < items.length; index += 1) {
    const item = items[index]
    let status = 'error'
    try {
      const recycleRoot = normalizeRecyclePath(item.recycleRoot)
      const metadataPath = path.resolve(item.metadataPath)
      const payloadPath = path.resolve(item.payloadPath)
      const metadataName = path.basename(metadataPath)
      const pairedPayloadName = `$R${metadataName.slice(2)}`
      const exactRoot = roots.includes(recycleRoot)
      const immediateChildren = normalizeRecyclePath(path.dirname(metadataPath)) === recycleRoot
        && normalizeRecyclePath(path.dirname(payloadPath)) === recycleRoot
      if (!exactRoot || !immediateChildren || !/^\$I.+/i.test(metadataName) || path.basename(payloadPath) !== pairedPayloadName) {
        status = 'unsafe-path'
      } else {
        const metadataStat = await fsp.lstat(metadataPath)
        const currentMetadata = await readRecycleMetadata(metadataPath)
        const stillOldEnough = currentMetadata && currentMetadata.deletedAtMs <= cutoffMs
        const sameMetadata = currentMetadata && currentMetadata.deletedAtMs === item.deletedAtMs
        if (!metadataStat.isFile() || metadataStat.isSymbolicLink() || !stillOldEnough || !sameMetadata) {
          status = stillOldEnough ? 'changed' : 'too-new'
        } else if (!await verifyNoRecycleLinks(payloadPath)) {
          status = 'unsafe-path'
        } else {
          const payloadStat = await fsp.lstat(payloadPath)
          if (payloadStat.isDirectory()) await fsp.rm(payloadPath, { recursive: true, force: false })
          else await fsp.unlink(payloadPath)
          try {
            await fsp.unlink(metadataPath)
            status = 'deleted'
          } catch {
            status = 'partial'
          }
          count += 1
          bytes += Number(item.bytes) || 0
        }
      }
    } catch (error) {
      status = error?.code === 'ENOENT' ? 'missing' : 'error'
    }
    results.push({ id: item.id, status, bytes: status === 'deleted' || status === 'partial' ? item.bytes : 0 })
    try {
      onProgress?.({ completed: index + 1, total: items.length, status })
    } catch {
      // Progress feedback must not interrupt deletion.
    }
  }

  const failed = results.filter((item) => !['deleted', 'partial'].includes(item.status)).length
  return { count, bytes, failed, results, status: failed > 0 ? 'partial' : 'done' }
}

function parseCsvLine(line) {
  const values = []
  let current = ''
  let quoted = false
  for (let index = 0; index < line.length; index += 1) {
    const character = line[index]
    if (character === '"') {
      if (quoted && line[index + 1] === '"') {
        current += '"'
        index += 1
      } else {
        quoted = !quoted
      }
    } else if (character === ',' && !quoted) {
      values.push(current)
      current = ''
    } else {
      current += character
    }
  }
  values.push(current)
  return values
}

async function listMemoryProcesses() {
  if (process.platform !== 'win32') return { totalGb: 0, usedGb: 0, freeGb: 0, processes: [] }
  let processes
  try {
    const result = await runPowerShellJson(`
      $items = @(Get-CimInstance Win32_Process -ErrorAction SilentlyContinue | ForEach-Object {
        [PSCustomObject]@{
          name = $_.Name
          pid = $_.ProcessId
          executablePath = $_.ExecutablePath
          workingSetBytes = $_.WorkingSetSize
        }
      })
      ConvertTo-Json -InputObject $items -Compress
    `)
    const rows = Array.isArray(result) ? result : (result ? [result] : [])
    processes = rows.map((item) => ({
      name: String(item.name || '未知进程'),
      pid: Number(item.pid) || 0,
      executablePath: String(item.executablePath || ''),
      memoryMb: Number(((Number(item.workingSetBytes) || 0) / 1024 ** 2).toFixed(1))
    }))
  } catch {
    const output = await execFileAsync('tasklist.exe', ['/FO', 'CSV', '/NH'], { windowsHide: true, timeout: 15000 })
    processes = String(output)
      .split(/\r?\n/)
      .filter(Boolean)
      .map((line) => parseCsvLine(line))
      .filter((columns) => columns.length >= 5)
      .map((columns) => {
        const memoryKb = Number(String(columns[4]).replace(/[^0-9]/g, '')) || 0
        return {
          name: columns[0],
          pid: Number(columns[1]) || 0,
          executablePath: '',
          memoryMb: Number((memoryKb / 1024).toFixed(1))
        }
      })
  }
  processes = processes
    .map((process) => ({
      ...process,
      plainSummary: explainProcess(process.name, process.executablePath)
    }))
    .sort((a, b) => b.memoryMb - a.memoryMb)
    .slice(0, 30)
  const totalBytes = os.totalmem()
  const freeBytes = os.freemem()
  return {
    totalGb: toGb(totalBytes),
    usedGb: toGb(Math.max(0, totalBytes - freeBytes)),
    freeGb: toGb(freeBytes),
    processes
  }
}

function explainProcess(name, executablePath) {
  const lowerName = String(name || '').toLowerCase()
  if (lowerName === 'memory compression') {
    return '这是 Windows 的内存压缩功能，用来减少磁盘换页，不建议结束。'
  }
  if (['system', 'registry', 'secure system'].includes(lowerName) || /^(svchost|dwm|csrss|lsass|services)\.exe$/.test(lowerName)) {
    return '这是 Windows 系统进程，不建议结束，否则可能影响电脑正常运行。'
  }
  if (lowerName === 'explorer.exe') {
    return '这是 Windows 桌面和文件管理器进程，结束后任务栏和桌面会暂时消失。'
  }
  if (lowerName === 'msmpeng.exe') {
    return '这是 Windows 安全中心的防护进程，不建议为了释放内存而结束。'
  }
  if (/^(chrome|msedge|firefox)\.exe$/.test(lowerName)) {
    return '这是浏览器进程，关闭不用的标签页通常比直接结束整个进程更稳妥。'
  }
  if (executablePath) {
    return '这是当前正在运行的软件进程，可通过程序位置确认所属软件；不建议只因占用较高就强制结束。'
  }
  return '这是当前正在运行的进程，系统未提供程序位置，不建议在不了解用途时强制结束。'
}

async function listRegisteredApps() {
  if (process.platform !== 'win32') return []
  const registryRoots = [
    'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall',
    'HKCU\\Software\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall',
    'HKLM\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall',
    'HKLM\\Software\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall'
  ]
  const apps = new Map()

  for (const registryRoot of registryRoots) {
    let output
    try {
      output = decodeWindowsRegistryOutput(await execFileAsync('reg.exe', ['query', registryRoot, '/s'], { encoding: 'buffer' }))
    } catch {
      continue
    }

    let current = null
    for (const line of output.split(/\r?\n/)) {
      const keyMatch = line.match(/^HKEY[^\s]+/i)
      if (keyMatch) {
        current = { key: keyMatch[0] }
        continue
      }
      const valueMatch = line.match(/^\s{4}(DisplayName|DisplayVersion|InstallDate|InstallLocation|UninstallString|DisplayIcon|Publisher|EstimatedSize|SystemComponent)\s+REG_\w+\s+(.*)$/i)
      if (!current || !valueMatch) continue
      current[valueMatch[1].toLowerCase()] = valueMatch[2].trim()
      if (current.displayname) {
        const estimatedSizeKb = parseRegistryNumber(current.estimatedsize)
        apps.set(current.displayname.toLowerCase(), {
          id: `app-${Buffer.from(current.displayname).toString('base64url').slice(0, 24)}`,
          name: current.displayname,
          version: current.displayversion || '',
          publisher: current.publisher || '',
          installed: current.installdate || '',
          location: locationFromRegistryRecord(current),
          iconPath: executablePathFromRegistryValue(current.displayicon),
          estimatedBytes: estimatedSizeKb > 0 ? estimatedSizeKb * 1024 : null,
          sizeGb: estimatedSizeKb > 0 ? Number((estimatedSizeKb / 1024 / 1024).toFixed(2)) : null,
          systemComponent: parseRegistryNumber(current.systemcomponent) === 1,
          uninstallAvailable: Boolean(current.uninstallstring)
        })
      }
    }
  }

  return [...apps.values()]
    .filter((app) => !app.systemComponent)
    .sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'))
    .slice(0, 500)
}

function mergeInstalledSoftware(userSoftware, registeredApps) {
  const startMenuFallbacks = userSoftware.filter((item) => item.source === 'start-menu')
  const portableFallbacks = userSoftware.filter((item) => item.source === 'downloaded-portable')
  const result = userSoftware.filter((item) => !['start-menu', 'downloaded-portable'].includes(item.source)).map((item) => ({
    ...item,
    ...describeSoftwarePurpose(item)
  }))
  const knownTargets = []
  const knownNames = new Set(result.map((item) => normalizeProductName(item.name)).filter((name) => name.length >= 3))
  const rememberTarget = (item) => {
    const target = String(item.executablePath || item.sizePath || item.location || '').toLowerCase().replace(/[\\/]$/, '')
    if (target) knownTargets.push(target)
  }
  const targetAlreadyListed = (target) => {
    const normalized = String(target || '').toLowerCase().replace(/[\\/]$/, '')
    return Boolean(normalized && knownTargets.some((known) =>
      known === normalized || known.startsWith(`${normalized}\\`) || normalized.startsWith(`${known}\\`)))
  }
  result.forEach(rememberTarget)

  for (const app of registeredApps) {
    const productName = normalizeProductName(app.name)
    const location = String(app.location || '')
    const alreadyListed = targetAlreadyListed(location)
    if (alreadyListed || (productName.length >= 3 && knownNames.has(productName))) continue

    const bytes = Number.isFinite(app.estimatedBytes) ? app.estimatedBytes : null
    const purpose = describeSoftwarePurpose({
      name: app.name,
      publisher: app.publisher,
      location
    })
    const entry = {
      id: app.id,
      name: app.name,
      path: location,
      location,
      executablePath: '',
      iconPath: app.iconPath || '',
      shortcutPath: '',
      bytes,
      sizeGb: bytes == null ? null : toGb(bytes),
      sizePartial: false,
      sizeScope: bytes == null ? 'unknown' : 'registry-estimate',
      source: 'installed-registry',
      sourceLabel: '系统安装记录',
      type: 'app',
      itemKind: 'file',
      risk: 'caution',
      ...purpose,
      what: purpose.purposeSummary,
      result: '需要移除时请使用系统卸载入口，不要直接删除安装目录。',
      plainSummary: purpose.purposeSummary,
      uninstallAvailable: app.uninstallAvailable,
      version: app.version,
      publisher: app.publisher,
      installed: app.installed
    }
    result.push(entry)
    rememberTarget(entry)
    if (productName.length >= 3) knownNames.add(productName)
  }

  for (const fallbacks of [portableFallbacks, startMenuFallbacks]) {
    for (const item of fallbacks) {
      const productName = normalizeProductName(item.name)
      const target = item.executablePath || item.location
      if (targetAlreadyListed(target) || (productName.length >= 3 && knownNames.has(productName))) continue
      const entry = { ...item, ...describeSoftwarePurpose(item) }
      result.push(entry)
      rememberTarget(entry)
      if (productName.length >= 3) knownNames.add(productName)
    }
  }

  return result.sort((a, b) => {
    const sizeA = a.bytes != null ? Number(a.bytes) : (Number(a.sizeMb) || 0) * 1024 ** 2
    const sizeB = b.bytes != null ? Number(b.bytes) : (Number(b.sizeMb) || 0) * 1024 ** 2
    return sizeB - sizeA || String(a.name || '').localeCompare(String(b.name || ''), 'zh-CN')
  })
}

async function listInstalledApps({ measureDirectories = true } = {}) {
  const [userSoftware, registeredApps] = await Promise.all([
    listUserSoftware({ measureDirectories }),
    listRegisteredApps()
  ])
  return mergeInstalledSoftware(userSoftware, registeredApps)
}

async function findLeftovers() {
  const apps = await listRegisteredApps()
  const roots = [process.env.APPDATA, process.env.LOCALAPPDATA, process.env.PROGRAMDATA].filter(Boolean)
  const leftovers = []

  async function measureDirectory(root) {
    const stack = [root]
    let bytes = 0
    let visited = 0
    while (stack.length > 0 && visited < 5000) {
      const current = stack.pop()
      let children
      try {
        children = await fsp.readdir(current, { withFileTypes: true })
      } catch {
        continue
      }
      for (const child of children) {
        if (visited >= 5000) break
        const childPath = path.join(current, child.name)
        try {
          if (child.isDirectory()) stack.push(childPath)
          else if (child.isFile()) bytes += (await fsp.stat(childPath)).size
        } catch {
          // The directory can change while it is being measured.
        }
        visited += 1
      }
    }
    return bytes
  }

  for (const root of roots) {
    let entries
    try {
      entries = await fsp.readdir(root, { withFileTypes: true })
    } catch {
      continue
    }
    for (const entry of entries) {
      if (!entry.isDirectory()) continue
      const related = apps.find((app) => isStrongLeftoverMatch(app, entry.name))
      if (!related) continue
      const bytes = await measureDirectory(path.join(root, entry.name))
      const leftoverPath = path.join(root, entry.name)
      leftovers.push({
        id: `leftover-${crypto.createHash('sha256').update(leftoverPath).digest('hex').slice(0, 24)}`,
        name: `${related.name}：${entry.name}`,
        path: leftoverPath,
        sizeMb: Number((bytes / 1024 ** 2).toFixed(1)),
        risk: 'caution',
        what: `与“${related.name}”同名的软件数据目录。`,
        result: '删除前请确认软件已经卸载，并且目录中没有账号、存档或配置。',
        plainSummary: `这是与“${related.name}”同名的软件数据目录，只有确认软件已经卸载且数据不再需要时才建议删除。`,
        explanationSource: 'directory-rule',
        explanationConfidence: 0.78,
        explanationEvidence: ['目录名与软件登记名称完全匹配', '安装位置不存在', '没有可用的卸载命令']
      })
    }
  }

  return leftovers.slice(0, 100)
}

module.exports = {
  findLargeFiles,
  findDuplicates,
  getReportData,
  listInstalledApps,
  listRegisteredApps,
  mergeInstalledSoftware,
  decodeWindowsRegistryOutput,
  executablePathFromRegistryValue,
  locationFromRegistryRecord,
  findLeftovers,
  getRecycleBinInfo,
  getRecycleBinSnapshot,
  deleteRecycleBinItems,
  scanRecycleBinRoots,
  parseRecycleMetadataBuffer,
  captureRecycleBinState,
  findNewRecycleItems,
  restoreRecycleBinItems,
  normalizeRecycleRetentionDays,
  isRecycleManifestValid,
  listMemoryProcesses,
  explainAdvancedFile,
  explainProcess,
  isStrongLeftoverMatch
}
