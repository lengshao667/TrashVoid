const crypto = require('node:crypto')
const { execFile } = require('node:child_process')
const fs = require('node:fs')
const fsp = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { fileIdentity, hashFileSnapshot, statTimeMs } = require('./file-operation-guard')
const { assertLocalStoragePath } = require('./file-storage-state')
const { listUserSoftware } = require('./software-catalog')
const { describeSoftwarePurpose } = require('./software-purpose')
const { mergeInstalledSoftware } = require('./application-identity')
const { explainFile, buildPlainSummary } = require('./file-explainer')

const MAX_ROOTS = 24
const MAX_FILES = 120000
const MAX_HASH_FILES = 4000
const MAX_FULL_SCAN_MS = 60000
const RECYCLE_RETENTION_DAYS = new Set([7, 30, 60])
const RECYCLE_METADATA_MAX_BYTES = 64 * 1024
const { parseRecycleMetadataBuffer, readRecycleMetadata } = require('./recycle-metadata')
const { safeMetadataPath } = require('./identity-metadata')
const execFileAsync = (...args) => new Promise((resolve, reject) => execFile(...args, (error, stdout) => error ? reject(error) : resolve(stdout)))
let cachedWindowsUserSid = null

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
  const text = String(value || '').trim().replace(/%([^%]+)%/g, (original, key) =>
    Object.entries(process.env).find(([name]) => name.toLowerCase() === key.toLowerCase())?.[1] || original)
  const quoted = text.match(/"([^"\r\n]+\.exe)"/i)
  if (quoted) return quoted[1]
  const plain = text.match(/([A-Za-z]:\\[^\r\n]+?\.exe)(?:,-?\d+)?(?:\s|$)/i)
  return plain?.[1] || ''
}

function iconPathFromRegistryValue(value) {
  const text = String(value || '').trim().replace(/%([^%]+)%/g, (original, key) =>
    Object.entries(process.env).find(([name]) => name.toLowerCase() === key.toLowerCase())?.[1] || original)
  const extensions = '(?:exe|dll|ico|png|jpe?g|bmp)'
  const quoted = text.match(new RegExp('"([^"\\r\\n]+?\\.' + extensions + ')(?:,\\s*-?\\d+)?"', 'i'))
  if (quoted) return quoted[1]
  const plain = text.match(new RegExp('([A-Za-z]:\\\\[^\\r\\n"]+?\\.' + extensions + ')(?:,\\s*-?\\d+)?(?=\\s|$)', 'i'))
  return plain?.[1] || ''
}

function locationFromRegistryRecord(record) {
  const explicit = String(record.installlocation || '').trim().replace(/^"|"$/g, '')
  if (explicit) return explicit
  const executable = executablePathFromRegistryValue(record.displayicon)
  return executable && !/^(?:msiexec|unins\d*|uninstall|setup|update)\.exe$/i.test(path.win32.basename(executable))
    ? path.win32.dirname(executable) : ''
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

async function collectFiles(roots, { maxFiles = MAX_FILES, maxDurationMs = MAX_FULL_SCAN_MS, signal } = {}) {
  const { unifiedRuntime, indexedFiles, volumeRoot } = require('./unified-runtime')
  const shared = unifiedRuntime()
  if (shared) {
    const files = [], states = new Map()
    for (const root of roots) { const snapshot = await shared.ensure(volumeRoot(root)); states.set(volumeRoot(root), snapshot.state) }
    for await (const row of indexedFiles(roots, { signal })) { files.push({ path: row.path, size: row.bytes, modifiedAt: row.mtimeMs, links: row.links, fileIdentity: row.fileIdentity }); states.set(volumeRoot(row.path), row.scanState) }
    const unreadable = [...states.values()].reduce((sum, state) => sum + state.unreadable, 0)
    return { files, scannedFiles: [...states.values()].reduce((sum, state) => sum + state.files, 0), unreadable,
      linksSkipped: [...states.values()].reduce((sum, state) => sum + state.linksSkipped, 0), maxFiles: null, maxDurationMs: null,
      source: 'unified', partial: Boolean(signal?.aborted || [...states.values()].some(state => state.partial)) }
  }
  const queue = [...roots]
  let queueIndex = 0
  const files = []
  let unreadable = 0, linksSkipped = 0
  const deadline = Date.now() + maxDurationMs

  while (queueIndex < queue.length && files.length < maxFiles && Date.now() < deadline && !signal?.aborted) {
    const current = queue[queueIndex]
    queueIndex += 1
    let entries
    try {
      await assertLocalStoragePath(current)
      entries = await fsp.readdir(current, { withFileTypes: true })
    } catch {
      unreadable++
      continue
    }

    for (const entry of entries) {
      if (files.length >= maxFiles || Date.now() >= deadline || signal?.aborted) break
      const entryPath = path.join(current, entry.name)
      try {
        if (entry.isSymbolicLink()) { linksSkipped++; continue }
        if (entry.isDirectory()) queue.push(entryPath)
        else if (entry.isFile()) {
          const stat = await fsp.stat(entryPath, { bigint: true })
          files.push({ path: entryPath, size: Number(stat.size), modifiedAt: statTimeMs(stat), links: Number(stat.nlink), fileIdentity: fileIdentity(stat) })
        }
      } catch {
        unreadable++
        // Files can disappear or be protected during analysis.
      }
    }
    if (files.length % 250 === 0) await new Promise((resolve) => setImmediate(resolve))
  }

  return {
    files,
    scannedFiles: files.length,
    unreadable, linksSkipped, maxFiles, maxDurationMs,
    partial: Boolean(unreadable || signal?.aborted || queueIndex < queue.length || files.length >= maxFiles || Date.now() >= deadline)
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

async function findLargeFiles(drive, options = {}) {
  const { unifiedRuntime, volumeRoot } = require('./unified-runtime')
  const shared = unifiedRuntime(), roots = options.roots || getFullDriveRoots(drive)
  if (shared && roots.length === 1) {
    const snapshot = await require('./unified-runtime').waitForIndex(shared, volumeRoot(roots[0]), options.signal)
    const release = shared.retain(snapshot)
    let session
    try { session = require('./file-read-session').createFileReadSession({ indexFilename: snapshot.filename }, { signal: options.signal }) }
    catch (error) { release(); throw error }
    let disposal
    const dispose = () => disposal ||= session.dispose().finally(release)
    const loadPage = async (offset = 0, limit = 50) => {
        const page = await session.request('page', { target: roots[0], offset, limit })
        return { ...page, items: page.items.map(file => ({ id: 'large-' + snapshot.generation + '-' + file.id,
          name: file.name, path: file.path, bytes: file.bytes, mtimeMs: file.mtimeMs, fileIdentity: file.fileIdentity,
          sizeGb: toGb(file.bytes), ...(options.lazyRecognition ? {} : explainAdvancedFile(file.path)) })) }
    }
    let first
    try { first = await loadPage() } catch (error) { await dispose(); throw error }
    return { ...first, loadPage, dispose, paged: true, scannedFiles: snapshot.state.files, partial: snapshot.state.partial,
      unreadable: snapshot.state.unreadable, source: 'unified', scopeLabel: shared.scopeManaged ? roots[0] : '所选磁盘完整文件清单', resultLimited: false,
      sourceNote: shared.scopeManaged ? `本次只检查 ${roots[0]}，全部结果可分页查看。` : '使用本盘统一完整扫描，全部结果可分页查看，不再次遍历磁盘。', scannedAt: snapshot.state.scannedAt }
  }
  const result = await collectFiles(roots, options)
  return {
    items: result.files
      .sort((a, b) => b.size - a.size)
      .slice(0, result.source === 'unified' ? undefined : 50)
      .map((file, index) => {
        const explanation = options.lazyRecognition ? {} : explainAdvancedFile(file.path)
        return {
          id: `large-${index}`,
          name: path.basename(file.path),
          path: file.path,
          bytes: file.size,
          mtimeMs: file.modifiedAt,
          fileIdentity: file.fileIdentity,
          sizeGb: toGb(file.size),
          modified: new Date(file.modifiedAt).toLocaleDateString('zh-CN'),
          ...explanation
        }
      }),
    scannedFiles: result.scannedFiles,
    partial: result.partial, unreadable: result.unreadable, source: result.source || 'fresh', scopeLabel: '所选磁盘根目录',
    displayLimit: result.source === 'unified' ? null : 50, resultLimited: result.source !== 'unified' && result.files.length > 50,
    sourceNote: result.source === 'unified' ? '使用本盘统一完整扫描，全部结果可分页查看，不再次遍历磁盘。' : `独立扫描所选磁盘，最多检查 ${result.maxFiles} 个文件、遍历 ${result.maxDurationMs / 1000} 秒，展示容量最大的 50 项。`
  }
}

async function findDuplicates(drive, { signal, roots, context, onProgress } = {}) {
  const shared = require('./unified-runtime').unifiedRuntime()
  if (shared) return require('./indexed-duplicates').findIndexedDuplicates(roots || getFullDriveRoots(drive), { signal, context, onProgress })
  const result = await collectFiles(roots || (shared ? getFullDriveRoots(drive) : await getUserAnalysisRoots(drive)), {
    maxFiles: MAX_HASH_FILES,
    maxDurationMs: 30000, signal
  })
  const files = result.files
  const bySize = new Map()
  const seenPaths = new Set(), seenFiles = new Set()
  let sharedFilesSkipped = 0
  for (const file of files) {
    if (file.size === 0) continue
    const location = path.resolve(file.path).toLowerCase()
    if (seenPaths.has(location)) continue
    seenPaths.add(location)
    if (file.links > 1) { sharedFilesSkipped++; continue }
    const identity = file.fileIdentity.ino !== '0' ? `${file.fileIdentity.dev}:${file.fileIdentity.ino}` : location
    if (seenFiles.has(identity)) continue
    seenFiles.add(identity)
    const sameSize = bySize.get(file.size) || []
    sameSize.push(file)
    bySize.set(file.size, sameSize)
  }

  const groups = []
  let hashFailures = 0
  for (const sameSize of bySize.values()) {
    if (signal?.aborted) break
    if (sameSize.length < 2) continue
    const byHash = new Map()
    for (const file of sameSize) {
      if (signal?.aborted) break
      try {
        const { hash, links } = await hashFileSnapshot({ path: file.path, bytes: file.size, mtimeMs: file.modifiedAt, fileIdentity: file.fileIdentity }, [], { signal })
        if (links > 1) { sharedFilesSkipped++; continue }
        const sameHash = byHash.get(hash) || []
        sameHash.push(file)
        byHash.set(hash, sameHash)
      } catch {
        // Ignore files that cannot be read.
        hashFailures++
      }
    }
    for (const [hash, duplicateFiles] of byHash) {
      if (duplicateFiles.length < 2) continue
      const copies = duplicateFiles.map((file, index) => ({
        id: `copy-${groups.length}-${index}`,
        name: path.basename(file.path),
        path: file.path,
        bytes: file.size,
        mtimeMs: file.modifiedAt,
        fileIdentity: file.fileIdentity,
        sizeGb: toGb(file.size),
        modified: new Date(file.modifiedAt).toLocaleDateString('zh-CN'),
        ...explainAdvancedFile(file.path)
      }))
      groups.push({
        id: `duplicate-${groups.length}`,
        hash,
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
      .slice(0, shared ? undefined : 50),
    scannedFiles: result.scannedFiles,
    partial: Boolean(result.partial || hashFailures || signal?.aborted), hashFailures, unreadable: result.unreadable, sharedFilesSkipped,
    scopeLabel: shared ? '所选磁盘完整文件清单' : '用户资料与选定目录，非全盘', displayLimit: shared ? null : 50, resultLimited: !shared && groups.length > 50,
    sourceNote: shared ? '使用本盘统一完整清单，按需核对全部候选内容。共享同一实体的硬链接不计作可释放副本，移入回收站仍占空间。' : `在用户资料与选定目录中最多收集 ${MAX_HASH_FILES} 个文件，再逐份核对内容；展示最多 50 组。这里不是完整磁盘查重。${sharedFilesSkipped ? `已跳过 ${sharedFilesSkipped} 个共享同一份数据的文件位置，不计为可清理副本。` : ''}副本大小不是实际释放空间，移入回收站后仍占空间。`
  }
}

async function getReportData(drive, completed) {
  return require('./completed-report').completedReport(normalizeDrive(drive), completed)
}

function encodePowerShell(script) {
  return Buffer.from(script, 'utf16le').toString('base64')
}

async function runPowerShellJson(script) {
  const systemRoot = process.env.SystemRoot || 'C:\\Windows'
  const powershellPath = path.join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
  const output = await execFileAsync(powershellPath, [
    '-NoLogo',
    '-NoProfile',
    '-NonInteractive',
    '-ExecutionPolicy',
    'Bypass',
    '-EncodedCommand',
    encodePowerShell(script)
  ], {
    windowsHide: true,
    timeout: 30000,
    env: { ...process.env, PSModulePath: path.join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'Modules') }
  })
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

async function getCurrentUserSid() {
  if (cachedWindowsUserSid) return cachedWindowsUserSid
  if (process.platform !== 'win32') return null
  try {
    const whoamiPath = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'whoami.exe')
    const output = await execFileAsync(whoamiPath, ['/user', '/fo', 'csv', '/nh'], {
      encoding: 'utf8',
      windowsHide: true,
      timeout: 5000
    })
    const match = String(output || '').match(/\b(S-1-\d+(?:-\d+)+)\b/)
    if (match?.[1]) {
      cachedWindowsUserSid = match[1]
      return cachedWindowsUserSid
    }
  } catch {
    // Fall back to PowerShell lookup below.
  }
  return null
}

async function listCurrentUserRecycleRoots() {
  if (process.platform !== 'win32') return []
  const sid = await getCurrentUserSid()
  if (sid) {
    // Probe drive letters directly in parallel (~5ms) instead of spawning PowerShell/CIM (~2s).
    const letters = Array.from({ length: 24 }, (_, i) => String.fromCharCode(67 + i)) // C..Z
    const verified = []
    await Promise.all(letters.map(async letter => {
      const candidate = path.win32.join(`${letter}:\\`, '$Recycle.Bin', sid)
      try {
        const stat = await fsp.lstat(candidate)
        if (stat.isDirectory() && !stat.isSymbolicLink()) verified.push(path.resolve(candidate))
      } catch {
        // Drive absent or has no recycle bin directory for this user.
      }
    }))
    if (verified.length > 0) return verified.sort((a, b) => a.localeCompare(b))
  }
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

async function readFastRecycleMetadata(metadataPath) {
  let handle
  try {
    handle = await fsp.open(metadataPath, 'r')
    const stat = await handle.stat()
    if (!stat.isFile() || stat.size < 24 || stat.size > RECYCLE_METADATA_MAX_BYTES) return null
    const buffer = Buffer.allocUnsafe(stat.size)
    const { bytesRead } = await handle.read(buffer, 0, stat.size, 0)
    if (bytesRead !== stat.size) return null
    return parseRecycleMetadataBuffer(buffer)
  } catch {
    return null
  } finally {
    await handle?.close().catch(() => {})
  }
}

async function runWithConcurrency(items, limit, worker) {
  let cursor = 0
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (cursor < items.length) {
      const index = cursor++
      await worker(items[index], index)
    }
  })
  await Promise.all(workers)
}

async function measureRecyclePayload(payloadPath, state) {
  const firstStat = await fsp.lstat(payloadPath)
  if (!firstStat.isDirectory()) return { bytes: firstStat.size, partial: false }

  const queue = [payloadPath]
  let bytes = 0
  let partial = false
  while (queue.length > 0) {
    if (state.visited >= state.maxVisited || Date.now() >= state.deadline) return { bytes, partial: true }
    const directory = queue.pop()
    let entries
    try {
      entries = await fsp.readdir(directory, { withFileTypes: true })
    } catch {
      return { bytes, partial: true }
    }
    const filesToStat = []
    for (const entry of entries) {
      state.visited += 1
      if (state.visited >= state.maxVisited || Date.now() >= state.deadline) return { bytes, partial: true }
      if (entry.isSymbolicLink()) continue
      const entryPath = path.join(directory, entry.name)
      if (entry.isDirectory()) queue.push(entryPath)
      else if (entry.isFile()) filesToStat.push(entryPath)
    }
    if (filesToStat.length > 0) {
      await runWithConcurrency(filesToStat, 16, async entryPath => {
        if (Date.now() >= state.deadline) { partial = true; return }
        try {
          bytes += (await fsp.stat(entryPath)).size
        } catch {
          partial = true
        }
      })
      if (partial) return { bytes, partial: true }
    }
  }
  return { bytes, partial: false }
}

async function scanRecycleBinRoots(roots, { retentionDays = 30, nowMs = Date.now() } = {}) {
  const { readRecycleBundleManifest } = require('./recycle-bundle')
  const days = normalizeRecycleRetentionDays(retentionDays)
  const cutoffMs = nowMs - days * 24 * 60 * 60 * 1000
  const items = []
  const bundles = []
  const ordinary = []
  let orphanMetadataCount = 0
  let invalidMetadataCount = 0
  let scanPartial = false
  let processedMetadata = 0

  const directoryTasks = []

  for (const recycleRoot of roots) {
    const resolvedRoot = path.resolve(recycleRoot)
    const rootSafe = await safeMetadataPath(resolvedRoot).catch(() => false)
    if (!rootSafe) {
      scanPartial = true
      continue
    }

    let entries
    try {
      entries = await fsp.readdir(resolvedRoot, { withFileTypes: true })
    } catch {
      scanPartial = true
      continue
    }

    // Index all $R* payloads from the single directory listing so orphan $I*
    // entries are detected in O(1) memory with zero wasted lstat syscalls.
    const payloadEntries = new Map()
    const metadataEntries = []
    for (const entry of entries) {
      if (/^\$R.+/i.test(entry.name)) {
        payloadEntries.set(entry.name.toLowerCase(), entry)
      } else if (/^\$I.+/i.test(entry.name) && entry.isFile() && !entry.isSymbolicLink()) {
        metadataEntries.push(entry)
      }
    }

    const pairedEntries = []
    for (const entry of metadataEntries) {
      processedMetadata += 1
      if (processedMetadata > 100000) {
        scanPartial = true
        break
      }
      const payloadKey = `$r${entry.name.slice(2).toLowerCase()}`
      const payloadEntry = payloadEntries.get(payloadKey)
      if (!payloadEntry) {
        orphanMetadataCount += 1
        continue
      }
      pairedEntries.push({ entry, payloadEntry })
    }

    await runWithConcurrency(pairedEntries, 32, async ({ entry, payloadEntry }) => {
      const metadataPath = path.join(resolvedRoot, entry.name)
      const payloadPath = path.join(resolvedRoot, payloadEntry.name)
      const metadata = await readFastRecycleMetadata(metadataPath)
      if (!metadata) {
        invalidMetadataCount += 1
        return
      }

      const isSymlink = payloadEntry.isSymbolicLink()
      if (payloadEntry.isDirectory() && !isSymlink) {
        const bundleSummary = await readRecycleBundleManifest(payloadPath, { summaryOnly: true })
        const record = {
          id: crypto.createHash('sha256').update(`${recycleRoot}\0${entry.name}\0${metadata.deletedAtMs}`).digest('hex').slice(0, 24),
          recycleRoot: resolvedRoot,
          metadataPath,
          payloadPath,
          metadataName: entry.name,
          bytes: bundleSummary ? Math.max(metadata.bytes, bundleSummary.bytes) : metadata.bytes,
          deletedAtMs: metadata.deletedAtMs,
          topLevelSymbolicLink: false
        }
        items.push(record)
        if (bundleSummary) {
          bundles.push({
            id: record.id,
            bundleId: bundleSummary.id,
            category: bundleSummary.category,
            fileCount: bundleSummary.count,
            bytes: record.bytes,
            drive: bundleSummary.drive,
            createdAt: bundleSummary.createdAt,
            deletedAtMs: metadata.deletedAtMs,
            recycleRoot: resolvedRoot,
            metadataPath,
            payloadPath
          })
        } else {
          directoryTasks.push({ record, metadataBytes: metadata.bytes })
        }
        return
      }

      let payloadSize = 0
      try {
        const payloadStat = await fsp.lstat(payloadPath)
        if (!payloadStat.isSymbolicLink() && !payloadStat.isDirectory()) payloadSize = payloadStat.size
      } catch {
        orphanMetadataCount += 1
        return
      }

      const record = {
        id: crypto.createHash('sha256').update(`${recycleRoot}\0${entry.name}\0${metadata.deletedAtMs}`).digest('hex').slice(0, 24),
        recycleRoot: resolvedRoot,
        metadataPath,
        payloadPath,
        metadataName: entry.name,
        bytes: Math.max(metadata.bytes, payloadSize),
        deletedAtMs: metadata.deletedAtMs,
        topLevelSymbolicLink: isSymlink
      }
      items.push(record)
      if (payloadEntry.isFile() && !isSymlink && isSafeRecycleOriginalPath(metadata.originalPath, resolvedRoot)) {
        ordinary.push({ ...record, originalPath: metadata.originalPath })
      }
    })

    if (processedMetadata > 100000) break
  }

  // Phase 2: measure directory payloads with their own fresh time/file budget
  // (instead of inheriting an expired deadline from metadata scanning).
  if (directoryTasks.length > 0) {
    const measureState = { visited: 0, maxVisited: 250000, deadline: Date.now() + 15000 }
    await runWithConcurrency(directoryTasks, 6, async ({ record, metadataBytes }) => {
      try {
        const measurement = await measureRecyclePayload(record.payloadPath, measureState)
        if (measurement.partial) scanPartial = true
        record.bytes = Math.max(metadataBytes, measurement.bytes)
      } catch {
        scanPartial = true
      }
    })
  }

  bundles.sort((a, b) => (b.deletedAtMs || 0) - (a.deletedAtMs || 0))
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
    bundles,
    ordinary: ordinary.sort((a, b) => b.deletedAtMs - a.deletedAtMs).slice(0, 50),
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
      bundles: [],
      items: []
    }
  }
  return scanRecycleBinRoots(await listCurrentUserRecycleRoots(), { retentionDays })
}

async function getRecycleBinInfo(retentionDays = 30) {
  const { items, ordinary, cutoffMs, ...info } = await getRecycleBinSnapshot(retentionDays)
  return info
}

function normalizeRecyclePath(targetPath) {
  return path.resolve(targetPath).replace(/[\\/]$/, '').toLowerCase()
}

async function verifyNoRecycleLinks(payloadPath) {
  const queue = [payloadPath]
  const deadline = Date.now() + 20000
  let visited = 0
  while (queue.length > 0) {
    if (visited >= 250000 || Date.now() >= deadline) return false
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

async function listPairedRecycleEntries(roots, { excludeMetadataPaths = new Set() } = {}) {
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
      if (excludeMetadataPaths.has(normalizeRecyclePath(metadataPath))) continue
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
  const metadataPaths = []
  for (const root of allowedRoots) {
    await assertLocalStoragePath(root)
    for (const entry of await fsp.readdir(root, { withFileTypes: true })) {
      // A conservative name-only baseline also excludes old invalid/unpaired
      // entries; parsing every old record is unnecessary and can take minutes.
      if (entry.isFile() && /^\$I.+/i.test(entry.name)) metadataPaths.push(normalizeRecyclePath(path.join(root, entry.name)))
    }
  }
  return { roots: allowedRoots, metadataPaths }
}

async function findNewRecycleItems(originalPaths, beforeState, { deletedAfterMs = 0, nowMs = Date.now() } = {}) {
  if (!beforeState?.roots?.length || !Array.isArray(originalPaths)) return []
  const before = new Set(beforeState.metadataPaths || [])
  const wanted = new Set(originalPaths.filter(value => typeof value === 'string' && path.isAbsolute(value)).map(normalizeRecyclePath))
  const matches = new Map()
  for (const item of await listPairedRecycleEntries(beforeState.roots, { excludeMetadataPaths: before })) {
    const original = normalizeRecyclePath(item.originalPath)
    if (before.has(normalizeRecyclePath(item.metadataPath)) || !wanted.has(original)) continue
    if (item.deletedAtMs < deletedAfterMs - 5000 || item.deletedAtMs > nowMs + 5000) continue
    if (!isSafeRecycleOriginalPath(item.originalPath, item.recycleRoot)) continue
    const previous = matches.get(original)
    if (!previous || previous.deletedAtMs < item.deletedAtMs) matches.set(original, item)
  }
  return [...matches.values()]
}

async function restoreRecycleBinItems(items, { allowedRoots } = {}) {
  const { readRecycleBundleManifest, restoreRecycleBundle, ensurePlainParentDirs } = require('./recycle-bundle')
  const rawRoots = allowedRoots || await listCurrentUserRecycleRoots()
  const roots = rawRoots.map(normalizeRecyclePath)
  const results = []
  let count = 0
  let bytes = 0
  for (const item of Array.isArray(items) ? items : []) {
    let status = 'error', remaining = 0
    try {
      const recycleRoot = normalizeRecyclePath(item.recycleRoot)
      const metadataPath = path.resolve(item.metadataPath)
      const payloadPath = path.resolve(item.payloadPath)
      const metadataName = path.basename(metadataPath)
      const expectedPayloadName = `$R${metadataName.slice(2)}`
      const immediateChildren = normalizeRecyclePath(path.dirname(metadataPath)) === recycleRoot
        && normalizeRecyclePath(path.dirname(payloadPath)) === recycleRoot
      if (!roots.includes(recycleRoot) || !immediateChildren || !/^\$I.+/i.test(metadataName)
        || path.basename(payloadPath).toLowerCase() !== expectedPayloadName.toLowerCase() || !isSafeRecycleOriginalPath(item.originalPath, item.recycleRoot)
        || !await safeMetadataPath(item.recycleRoot)) {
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
        } else if (payloadStat.isDirectory() && await readRecycleBundleManifest(payloadPath, { summaryOnly: true })) {
          const unpacked = await restoreRecycleBundle(item, { allowedRoots: rawRoots })
          status = unpacked.status
          remaining = unpacked.remaining
          count += unpacked.count
          bytes += unpacked.bytes
        } else if (await fsp.lstat(item.originalPath).then(() => true, error => error.code === 'ENOENT' ? false : Promise.reject(error))) {
          status = 'conflict'
        } else if (!await verifyNoRecycleLinks(payloadPath)) {
          status = 'unsafe-path'
        } else if (!await ensurePlainParentDirs(item.originalPath)) {
          status = 'destination-unavailable'
        } else if (await fsp.lstat(item.originalPath).then(() => true, error => error.code === 'ENOENT' ? false : Promise.reject(error))) {
          status = 'conflict'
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
    results.push({ id: item.id, originalPath: item.originalPath, status, remaining, bytes: ['restored', 'partial'].includes(status) ? item.bytes : 0 })
  }
  const failed = results.filter(item => !['restored', 'partial'].includes(item.status)).length
  return { count, bytes, failed, results, status: failed ? 'partial' : 'done' }
}

async function restoreRecycleBundleEntry(record, { allowedRoots, onProgress } = {}) {
  const { restoreRecycleBundle } = require('./recycle-bundle')
  const roots = allowedRoots || await listCurrentUserRecycleRoots()
  return restoreRecycleBundle(record, { allowedRoots: roots, onProgress })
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

function parseRegisteredApps(output) {
  const records = []
  let current = null
  const finish = () => {
    if (!current?.displayname) return
    const registryKey = current.key
    const estimatedSizeKb = parseRegistryNumber(current.estimatedsize)
    const iconPath = iconPathFromRegistryValue(current.displayicon)
    const executable = executablePathFromRegistryValue(current.displayicon)
    records.push({
      id: `app-registry-${crypto.createHash('sha256').update(registryKey.toLowerCase()).digest('hex').slice(0, 20)}`,
      name: current.displayname,
      version: current.displayversion || '', publisher: current.publisher || '', installed: current.installdate || '',
      location: locationFromRegistryRecord(current), iconPath,
      executablePath: /^(?:msiexec|unins\d*|uninstall|setup|update)\.exe$/i.test(path.win32.basename(executable)) ? '' : executable,
      estimatedBytes: estimatedSizeKb > 0 ? estimatedSizeKb * 1024 : null,
      systemComponent: parseRegistryNumber(current.systemcomponent) === 1,
      uninstallCommand: current.uninstallstring || '',
      windowsInstaller: parseRegistryNumber(current.windowsinstaller) === 1,
      noRemove: parseRegistryNumber(current.noremove) === 1,
      uninstallAvailable: Boolean(current.uninstallstring) && parseRegistryNumber(current.noremove) !== 1,
      registryKey, registryView: /WOW6432Node/i.test(registryKey) ? '32 位注册视图' : 'Windows 安装登记',
      architectureLabel: ''
    })
  }
  for (const line of decodeWindowsRegistryOutput(output).split(/\r?\n/)) {
    if (/^HKEY[^\r\n]+$/i.test(line.trim())) {
      finish()
      current = { key: line.trim() }
      continue
    }
    const value = line.match(/^\s+(DisplayName|DisplayVersion|InstallDate|InstallLocation|UninstallString|QuietUninstallString|DisplayIcon|Publisher|EstimatedSize|SystemComponent|WindowsInstaller|NoRemove)\s+REG_\w+\s+(.*)$/i)
    if (current && value) current[value[1].toLowerCase()] = value[2].trim()
  }
  finish()
  return records.filter(record => !record.systemComponent)
}

async function listRegisteredApps() {
  if (process.platform !== 'win32') return []
  const registryRoots = [
    'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall',
    'HKCU\\Software\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall',
    'HKLM\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall',
    'HKLM\\Software\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall'
  ]
  const regPath = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'reg.exe')
  const results = await Promise.allSettled(registryRoots.map(root => execFileAsync(regPath, ['query', root, '/s'], {
    encoding: 'buffer', windowsHide: true, timeout: 12000, maxBuffer: 8 * 1024 * 1024
  })))
  if (results.every(result => result.status === 'rejected')) throw new Error('无法读取 Windows 应用安装登记，请刷新重试。')
  return results.flatMap(result => result.status === 'fulfilled' ? parseRegisteredApps(result.value) : [])
    .sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'))
}

async function listWindowsAppxApps() {
  if (process.platform !== 'win32') return []
  const systemRoot = process.env.SystemRoot || 'C:\\Windows'
  const powershellPath = path.join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
  const script = String.raw`
    $ErrorActionPreference = 'Stop'
    [Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
    $OutputEncoding = [Console]::OutputEncoding
    $startApps = @(Get-StartApps -ErrorAction SilentlyContinue)
    $apps = @(Get-AppxPackage -ErrorAction Stop | Where-Object { -not $_.IsFramework -and -not $_.IsResourcePackage } | ForEach-Object {
      $package = $_
      $family = [string]$package.PackageFamilyName
      $start = $startApps | Where-Object { ([string]$_.AppID).StartsWith(($family + '!'), [System.StringComparison]::OrdinalIgnoreCase) } | Select-Object -First 1
      $appxIconPath = ''
      try {
        $packagePath = [IO.Path]::GetFullPath([string]$package.InstallLocation)
        if ($packagePath -and (Test-Path -LiteralPath $packagePath -PathType Container)) {
          $manifest = Get-AppxPackageManifest -Package $package -ErrorAction Stop
          $applicationId = if ($start -and $start.AppID -match '!([^!]+)$') { $Matches[1] } else { '' }
          $application = @($manifest.Package.Applications.Application | Where-Object { !$applicationId -or [string]$_.Id -eq $applicationId } | Select-Object -First 1)[0]
          if (!$application) { $application = @($manifest.Package.Applications.Application | Select-Object -First 1)[0] }
          $visual = $application.VisualElements
          $logos = @($visual.Square44x44Logo, $visual.Square150x150Logo, $visual.Wide310x150Logo) | Where-Object { $_ }
          foreach ($logo in $logos) {
            $candidate = [IO.Path]::GetFullPath((Join-Path $packagePath ([string]$logo)))
            if ($candidate.StartsWith(($packagePath.TrimEnd('\') + '\'), [System.StringComparison]::OrdinalIgnoreCase)) {
              if (Test-Path -LiteralPath $candidate -PathType Leaf) { $appxIconPath = $candidate; break }
              $logoDirectory = [IO.Path]::GetDirectoryName($candidate)
              if (Test-Path -LiteralPath $logoDirectory -PathType Container) {
                $logoBase = [IO.Path]::GetFileNameWithoutExtension($candidate) + '.'
                $logoExtension = [IO.Path]::GetExtension($candidate)
                $variants = @(Get-ChildItem -LiteralPath $logoDirectory -File -ErrorAction Stop |
                  Where-Object { $_.Name.StartsWith($logoBase, [StringComparison]::OrdinalIgnoreCase) -and $_.Extension -ieq $logoExtension } |
                  Sort-Object @{Expression={ if ($_.Name -match '(?i)targetsize-(?:48|64|96)(?:[^0-9]|$)') { 0 } elseif ($_.Name -match '(?i)scale-200(?:[^0-9]|$)') { 1 } else { 2 } }}, Name |
                  Select-Object -First 1)
                if ($variants.Count) { $appxIconPath = [string]$variants[0].FullName; break }
              }
            }
          }
          if (!$appxIconPath) {
            $assetsPath = Join-Path $packagePath 'Assets'
            if (Test-Path -LiteralPath $assetsPath -PathType Container) {
              $candidates = @(Get-ChildItem -LiteralPath $assetsPath -File -ErrorAction Stop |
                Where-Object { $_.Extension -match '^\.(?:png|ico|jpe?g|bmp)$' -and $_.BaseName -match '(?i)(logo|store|icon)' } |
                Select-Object -First 256)
              $selected = $candidates | Sort-Object @{Expression={ if ($_.BaseName -match '(?i)^(StoreLogo|Square44x44Logo)(?:[._-]|$)') { 0 } elseif ($_.BaseName -match '(?i)(Square44|StoreLogo|Logo)') { 1 } else { 2 } }}, Name | Select-Object -First 1
              if ($selected) { $appxIconPath = [string]$selected.FullName }
            }
          }
        }
      } catch { $appxIconPath = '' }
      [PSCustomObject]@{
        name = if ($start -and $start.Name) { [string]$start.Name } else { [string]$package.Name }
        packageName = [string]$package.Name
        packageFullName = [string]$package.PackageFullName
        packageFamilyName = $family
        appUserModelId = if ($start) { [string]$start.AppID } else { '' }
        iconPath = $appxIconPath
        publisher = [string]$package.Publisher
        version = [string]$package.Version
        location = [string]$package.InstallLocation
        architecture = [string]$package.Architecture
        nonRemovable = [bool]$package.NonRemovable
        hasStartEntry = [bool]$start
      }
    })
    @($apps) | ConvertTo-Json -Compress -Depth 4
  `
  try {
    const output = await execFileAsync(powershellPath, [
      '-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
      '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')
    ], {
      encoding: 'utf8',
      windowsHide: true,
      timeout: 20000,
      maxBuffer: 2 * 1024 * 1024,
      env: { ...process.env, PSModulePath: path.join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'Modules') }
    })
    const parsed = JSON.parse(output || '[]')
    const packages = Array.isArray(parsed) ? parsed : parsed ? [parsed] : []
    return packages.filter(item => item.hasStartEntry || !item.nonRemovable).map((item) => {
      const architecture = String(item.architecture || '').toLowerCase()
      const architectureLabel = architecture === 'x86' ? '32 位'
        : architecture === 'x64' ? '64 位'
          : architecture === 'arm64' ? 'ARM64'
            : architecture === 'arm' ? 'ARM' : architecture === 'neutral' ? '通用' : ''
      const packageKey = String(item.packageFullName || item.packageFamilyName || item.packageName || item.name)
      const publisherSubject = String(item.publisher || '')
      const publisherName = publisherSubject.match(/(?:^|,\s*)CN=(?:"([^"]+)"|([^,]+))/i)
      const publisher = (publisherName?.[1] || publisherName?.[2] || publisherSubject).trim()
      const purpose = describeSoftwarePurpose({
        name: item.name,
        productName: item.packageName,
        publisher,
        identityVerified: true
      })
      return {
        id: `app-appx-${crypto.createHash('sha256').update(packageKey.toLowerCase()).digest('hex').slice(0, 20)}`,
        name: String(item.name || item.packageName || 'Windows 应用'),
        path: String(item.location || ''),
        location: String(item.location || ''),
        executablePath: '',
        iconPath: String(item.iconPath || ''),
        shortcutPath: '',
        bytes: null,
        sizeGb: null,
        sizePartial: false,
        sizeScope: 'unknown',
        source: 'appx',
        sourceLabel: 'Windows 应用包',
        identitySourceLabel: 'Windows 应用包清单',
        identityVerified: true,
        softwareTypeLabel: 'Windows 应用',
        architectureLabel,
        packageName: String(item.packageName || ''),
        packageFullName: String(item.packageFullName || ''),
        packageFamilyName: String(item.packageFamilyName || ''),
        appUserModelId: String(item.appUserModelId || ''),
        type: 'app',
        itemKind: 'appx',
        risk: 'caution',
        ...purpose,
        what: purpose.purposeSummary,
        plainSummary: purpose.purposeSummary,
        uninstallAvailable: item.nonRemovable !== true,
        nonRemovable: item.nonRemovable === true,
        version: String(item.version || ''),
        publisher,
        publisherIdentity: publisherSubject,
        installed: ''
      }
    })
  } catch {
    throw new Error('Windows 应用包清单未能读取，当前先显示已读取的桌面应用。')
  }
}

async function listInstalledApps({ measureDirectories = false } = {}) {
  const [userSoftware, registeredApps, appxApps] = await Promise.all([
    listUserSoftware({ measureDirectories }),
    listRegisteredApps(),
    listWindowsAppxApps().catch(() => [])
  ])
  return mergeInstalledSoftware(userSoftware, registeredApps, appxApps)
}

async function findLeftovers(options = {}) {
  const { findHistoricalLeftovers } = require('./historical-leftovers')
  return (await findHistoricalLeftovers({ ...options, registered: options.registered || await listRegisteredApps() })).items
}

module.exports = {
  parseRegisteredApps,
  listRegisteredApps,
  listWindowsAppxApps,
  findLargeFiles,
  findDuplicates,
  getReportData,
  listInstalledApps,
  listRegisteredApps,
  mergeInstalledSoftware,
  decodeWindowsRegistryOutput,
  executablePathFromRegistryValue,
  iconPathFromRegistryValue,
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
  restoreRecycleBundleEntry,
  normalizeRecycleRetentionDays,
  isRecycleManifestValid,
  explainAdvancedFile,
  explainProcess,
  isStrongLeftoverMatch
}
