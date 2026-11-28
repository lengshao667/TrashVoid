const crypto = require('node:crypto')
const fs = require('node:fs')
const fsp = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { execFile } = require('node:child_process')
const { promisify } = require('node:util')
const { describeSoftwarePurpose } = require('./software-purpose')
const { safeMetadataPath } = require('./identity-metadata')
const { assertLocalStoragePath } = require('./file-storage-state')

const execFileAsync = promisify(execFile)
const MAX_PORTABLE_EXECUTABLES = 300
const MAX_DOWNLOAD_DEPTH = 2
const MAX_APP_MEASURE_MS = 800
const SKIPPED_DIRECTORY_NAMES = new Set([
  'node_modules',
  'resources',
  'locales',
  'cache',
  'temp',
  'tmp',
  'packages'
])

function toGb(bytes) {
  return Number((bytes / 1024 ** 3).toFixed(2))
}

function softwareId(source, targetPath) {
  return `software-${source}-${crypto.createHash('sha256').update(targetPath).digest('hex').slice(0, 20)}`
}

function normalizeTarget(targetPath) {
  return path.win32.normalize(targetPath).toLowerCase()
}

function softwareDirectoryForShortcut(targetPath) {
  const normalized = path.normalize(String(targetPath || ''))
  if (!path.isAbsolute(normalized) || path.extname(normalized).toLowerCase() !== '.exe') return ''
  let directory = path.dirname(normalized)
  const isShared = target => target === path.parse(target).root ||
    /^[a-z]:[\\/]users[\\/][^\\/]+$/i.test(target) ||
    /^(users|download|downloads|desktop|documents|pictures|videos|music|apps|tools|games|program files(?: \(x86\))?|windows|system32|syswow64)$/i.test(path.basename(target))
  if (/^(bin|program|apps)$/i.test(path.basename(directory)) && !isShared(path.dirname(directory))) directory = path.dirname(directory)
  return isShared(directory) ? '' : directory
}

async function measureSoftwareDirectory(root, { deadline = Infinity, signal } = {}) {
  const shared = require('./unified-runtime').unifiedRuntime()
  if (shared && shared.roots().some(scope => require('./unified-index-store').inside(root, scope))) {
    if (signal?.aborted) throw Error('扫描已停止。')
    return shared.read(shared.rootFor(root), reader => reader.measure(root))
  }
  const stack = [root]
  let bytes = 0
  let fileCount = 0
  let unreadableCount = 0
  let truncated = false
  await assertLocalStoragePath(root)

  if ((await fsp.lstat(root)).isSymbolicLink()) throw new Error('不统计链接目录')

  while (stack.length > 0) {
    if (signal?.aborted || Date.now() >= deadline) { truncated = true; break }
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
      if (signal?.aborted || Date.now() >= deadline) { truncated = true; break }
      if (entry.isSymbolicLink()) continue
      const entryPath = path.join(directory, entry.name)
      try {
        if (entry.isDirectory()) stack.push(entryPath)
        else if (entry.isFile()) {
          bytes += (await fsp.stat(entryPath)).size
          fileCount += 1
        }
      } catch {
        unreadableCount += 1
      }

      if (fileCount > 0 && fileCount % 500 === 0) {
        await new Promise((resolve) => setImmediate(resolve))
      }
    }
  }

  return { bytes, fileCount, partial: truncated || unreadableCount > 0, unreadableCount }
}

function isLikelySoftwareExecutableName(filename) {
  const name = path.basename(filename, path.extname(filename)).toLowerCase()
  if (!name || path.extname(filename).toLowerCase() !== '.exe') return false
  return !/(^|[\s._-])(setup|install(?:er)?|uninstall|unins\d*|update(?:r)?|upgrade|patch|repair|redist|bootstrap|elevate|helper|service|daemon|crash(?:pad)?|report(?:er)?|runtime|driver|host)([\s._-]|$)/i.test(name)
    && !/(安装包|安装程序|卸载|更新程序|升级程序|补丁)/u.test(name)
}

async function readWindowsSubsystem(filePath) {
  let handle
  try {
    if (!await safeMetadataPath(filePath)) return null
    handle = await fsp.open(filePath, 'r')
    const dosHeader = Buffer.alloc(64)
    const dosRead = await handle.read(dosHeader, 0, dosHeader.length, 0)
    if (dosRead.bytesRead < dosHeader.length || dosHeader.toString('ascii', 0, 2) !== 'MZ') return null

    const peOffset = dosHeader.readUInt32LE(0x3c)
    const peHeader = Buffer.alloc(96)
    const peRead = await handle.read(peHeader, 0, peHeader.length, peOffset)
    if (peRead.bytesRead < peHeader.length || peHeader.toString('ascii', 0, 4) !== 'PE\0\0') return null
    return peHeader.readUInt16LE(24 + 68)
  } catch {
    return null
  } finally {
    await handle?.close().catch(() => {})
  }
}

async function readWindowsArchitecture(filePath) {
  let handle
  try {
    if (!await safeMetadataPath(filePath)) return ''
    handle = await fsp.open(filePath, 'r')
    const dosHeader = Buffer.alloc(64)
    const dosRead = await handle.read(dosHeader, 0, dosHeader.length, 0)
    if (dosRead.bytesRead < dosHeader.length || dosHeader.toString('ascii', 0, 2) !== 'MZ') return ''

    const peOffset = dosHeader.readUInt32LE(0x3c)
    const peHeader = Buffer.alloc(6)
    const peRead = await handle.read(peHeader, 0, peHeader.length, peOffset)
    if (peRead.bytesRead < peHeader.length || peHeader.toString('ascii', 0, 4) !== 'PE\0\0') return ''
    const machine = peHeader.readUInt16LE(4)
    if (machine === 0x014c) return '32 位'
    if (machine === 0x8664) return '64 位'
    if (machine === 0xaa64) return 'ARM64'
    if (machine === 0x01c0 || machine === 0x01c4) return 'ARM'
    if (machine === 0x0200) return 'Itanium'
    return ''
  } catch {
    return ''
  } finally {
    await handle?.close().catch(() => {})
  }
}

function encodePowerShell(script) {
  return Buffer.from(script, 'utf16le').toString('base64')
}

async function listShortcutEntries() {
  if (process.platform !== 'win32') return []
  const systemRoot = process.env.SystemRoot || 'C:\\Windows'
  const powershellPath = path.join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
  const script = `
    $ErrorActionPreference = 'SilentlyContinue'
    [Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
    $OutputEncoding = [Console]::OutputEncoding
    $shortcutLocations = @(
      [PSCustomObject]@{ path = [Environment]::GetFolderPath('Desktop'); source = 'desktop-shortcut'; recurse = $false },
      [PSCustomObject]@{ path = [Environment]::GetFolderPath('CommonDesktopDirectory'); source = 'desktop-shortcut'; recurse = $false },
      [PSCustomObject]@{ path = Join-Path $env:APPDATA 'Microsoft\Windows\Start Menu\Programs'; source = 'start-menu'; recurse = $true },
      [PSCustomObject]@{ path = Join-Path $env:ProgramData 'Microsoft\Windows\Start Menu\Programs'; source = 'start-menu'; recurse = $true }
    ) | Where-Object { $_.path -and (Test-Path -LiteralPath $_.path) }
    $shell = New-Object -ComObject WScript.Shell
    $items = foreach ($location in $shortcutLocations) {
      $files = if ($location.recurse) { Get-ChildItem -LiteralPath $location.path -File -Recurse } else { Get-ChildItem -LiteralPath $location.path -File }
      $files | Where-Object { $_.Extension -in '.lnk', '.url' } | ForEach-Object {
        if ($_.Extension -eq '.lnk') {
          $shortcut = $shell.CreateShortcut($_.FullName)
          $expandedTarget = [Environment]::ExpandEnvironmentVariables($shortcut.TargetPath)
          $versionInfo = if ($expandedTarget -and (Test-Path -LiteralPath $expandedTarget -PathType Leaf)) {
            [Diagnostics.FileVersionInfo]::GetVersionInfo($expandedTarget)
          } else { $null }
          [PSCustomObject]@{
            name = $_.BaseName
            shortcutPath = $_.FullName
            targetPath = $expandedTarget
            launchTarget = $shortcut.TargetPath
            arguments = $shortcut.Arguments
            workingDirectory = $shortcut.WorkingDirectory
            source = $location.source
            kind = 'lnk'
            productName = if ($versionInfo) { $versionInfo.ProductName } else { '' }
            productVersion = if ($versionInfo) { $versionInfo.ProductVersion } else { '' }
            fileDescription = if ($versionInfo) { $versionInfo.FileDescription } else { '' }
            publisher = if ($versionInfo) { $versionInfo.CompanyName } else { '' }
          }
        } else {
          $urlLine = Get-Content -LiteralPath $_.FullName | Where-Object { $_ -like 'URL=*' } | Select-Object -First 1
          [PSCustomObject]@{
            name = $_.BaseName
            shortcutPath = $_.FullName
            targetPath = ''
            launchTarget = if ($urlLine) { $urlLine.Substring(4) } else { '' }
            arguments = ''
            workingDirectory = ''
            source = $location.source
            kind = 'url'
            productName = ''
            productVersion = ''
            fileDescription = ''
            publisher = ''
          }
        }
      }
    }
    @($items) | ConvertTo-Json -Compress -Depth 3
  `

  try {
    const { stdout } = await execFileAsync(powershellPath, [
      '-NoLogo',
      '-NoProfile',
      '-NonInteractive',
      '-ExecutionPolicy',
      'Bypass',
      '-EncodedCommand',
      encodePowerShell(script)
    ], {
      windowsHide: true,
      timeout: 15000,
      maxBuffer: 2 * 1024 * 1024,
      env: { ...process.env, PSModulePath: path.join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'Modules') }
    })
    const parsed = JSON.parse(stdout || '[]')
    return Array.isArray(parsed) ? parsed : [parsed]
  } catch {
    return []
  }
}

const LAUNCHER_GAME_HINTS = new Map([
  ['hkrpg_cn', { folder: 'Star Rail Game', executable: 'StarRail.exe' }],
  ['nap_cn', { folder: 'ZenlessZoneZero Game', executable: 'ZenlessZoneZero.exe' }],
  ['hk4e_cn', { folder: 'Genshin Impact Game', executable: 'YuanShen.exe' }]
])

function launcherGameLocation(shortcut, targetPath) {
  const gameId = String(shortcut.arguments || '').match(/(?:^|\s)--game=([^\s"']+)/i)?.[1]?.toLowerCase()
  const hint = LAUNCHER_GAME_HINTS.get(gameId)
  if (!hint || !targetPath) return null
  const launcherDirectory = path.dirname(targetPath)
  const candidates = [
    path.join(launcherDirectory, 'games', hint.folder),
    path.join(path.parse(targetPath).root, hint.folder)
  ]
  const root = candidates.find((candidate) => fs.existsSync(candidate))
  if (!root) return null
  const executablePath = path.join(root, hint.executable)
  return { root, executablePath: fs.existsSync(executablePath) ? executablePath : targetPath, gameId }
}

function startMenuEntryAllowed(shortcut, targetPath) {
  if (shortcut.source !== 'start-menu') return true
  const name = String(shortcut.name || '')
  if (!isLikelySoftwareExecutableName(targetPath)) return false
  if (/[/\\]windows[/\\]/i.test(targetPath)) return false
  return !/(?:^|\s)(?:help|manual|documentation|release notes|command(?:\s+line)?|prompt|uninstall|repair|update)(?:\s|$)|帮助|文档|手册|发行说明|命令行|提示符|卸载|修复|检查更新|配置\s*java/i.test(name)
}

async function buildShortcutSoftware(drive, measureDirectories = true) {
  const shortcuts = await listShortcutEntries()
  const software = []
  const directoryMeasurements = new Map()
  const measuredItems = []

  for (const shortcut of shortcuts) {
    const targetPath = String(shortcut.targetPath || '')
    if (drive && String(targetPath || shortcut.shortcutPath || '').slice(0, 2).toUpperCase() !== String(drive).slice(0, 2).toUpperCase()) continue
    const launchTarget = String(shortcut.launchTarget || '')
    const launchArguments = String(shortcut.arguments || '').trim()
    const isExecutableShortcut = path.extname(targetPath).toLowerCase() === '.exe'
    const targetExists = isExecutableShortcut && fs.existsSync(targetPath)
    const isApplicationUrl = shortcut.kind === 'url' && launchTarget && !/^https?:/i.test(launchTarget)
    const isShellApplicationShortcut = shortcut.kind === 'lnk' && !targetPath && !launchTarget
    if (!isExecutableShortcut && !isApplicationUrl && !isShellApplicationShortcut) continue
    if (!startMenuEntryAllowed(shortcut, targetPath)) continue
    if (shortcut.source === 'start-menu' && await readWindowsSubsystem(targetPath) !== 2) continue

    let bytes = null
    let sizePath = ''
  let sizeFileCount = null
  let sizePartial = false
  let sizeScope = ''
    let measurementKey = ''
    const launcherGame = targetExists ? launcherGameLocation(shortcut, targetPath) : null
    const effectiveExecutablePath = launcherGame?.executablePath || targetPath
    if (targetExists) sizePath = launcherGame?.root || softwareDirectoryForShortcut(targetPath)
    if (targetExists && measureDirectories && shortcut.source !== 'start-menu' && sizePath) {
      try {
        sizePath = launcherGame?.root || softwareDirectoryForShortcut(targetPath)
        measurementKey = normalizeTarget(sizePath)
        if (!directoryMeasurements.has(measurementKey)) {
          directoryMeasurements.set(measurementKey, measureSoftwareDirectory(sizePath, {
            deadline: Date.now() + MAX_APP_MEASURE_MS
          }).catch(() => null))
        }
      } catch {
        continue
      }
    } else if (targetExists) {
      try {
        sizePath = launcherGame?.root || softwareDirectoryForShortcut(targetPath)
        bytes = (await fsp.stat(effectiveExecutablePath)).size
        sizeFileCount = 1
        sizeScope = shortcut.source === 'start-menu' ? 'executable-only' : (sizePath ? 'executable' : 'executable-only')
      } catch {
        continue
      }
    }

    const location = targetExists ? effectiveExecutablePath : String(shortcut.shortcutPath || '')
    const displayName = String(shortcut.name || path.basename(targetPath, '.exe')).replace(/\.exe$/i, '')
    const productName = String(shortcut.productName || '')
    const version = String(shortcut.productVersion || '')
    const fileDescription = String(shortcut.fileDescription || '')
    const publisher = String(shortcut.publisher || '')
    const architectureLabel = targetExists ? await readWindowsArchitecture(targetPath) : ''
    const purpose = describeSoftwarePurpose({
      name: displayName,
      productName,
      fileDescription,
      publisher,
      executablePath: effectiveExecutablePath,
      location
    })
    const entry = {
      id: softwareId(shortcut.source || 'desktop-shortcut', isExecutableShortcut ? `${targetPath}|${launchArguments}` : (launchTarget || shortcut.shortcutPath)),
      name: displayName,
      path: location,
      location,
      executablePath: isExecutableShortcut ? effectiveExecutablePath : '',
      launcherPath: launcherGame ? targetPath : '',
      launchArguments,
      shortcutPath: String(shortcut.shortcutPath || ''),
      launchTarget,
      bytes,
      sizeGb: bytes == null ? null : toGb(bytes),
      sizePath,
      sizeFileCount,
      sizePartial,
      sizeScope: targetExists ? (sizeScope || 'shortcut-directory') : 'unknown',
      source: shortcut.source || 'desktop-shortcut',
      sourceLabel: shortcut.source === 'start-menu' ? '开始菜单' : '桌面快捷方式',
      type: 'app',
      itemKind: targetExists ? 'file' : 'shortcut',
      risk: 'caution',
      productName,
      version,
      fileDescription,
      publisher,
      architectureLabel,
      softwareTypeLabel: shortcut.source === 'start-menu' ? '开始菜单候选' : '桌面程序候选',
      identitySourceLabel: shortcut.source === 'start-menu' ? '开始菜单快捷方式' : '桌面快捷方式',
      ...purpose,
      what: purpose.purposeSummary,
      result: '需要移除时先在应用管理中核对卸载入口，不要直接删除程序目录。',
      plainSummary: purpose.purposeSummary,
      uninstallAvailable: true
    }
    software.push(entry)
    if (measurementKey) measuredItems.push({ entry, key: measurementKey })
  }

  if (measuredItems.length) {
    const resolvedMeasurements = new Map(await Promise.all([...directoryMeasurements].map(async ([key, measurement]) => [key, await measurement])))
    for (const { entry, key } of measuredItems) {
      const measurement = resolvedMeasurements.get(key)
      if (!measurement) { entry.sizePartial = true; continue }
      entry.bytes = measurement.bytes
      entry.sizeGb = toGb(measurement.bytes)
      entry.sizeFileCount = measurement.fileCount
      entry.sizePartial = measurement.partial
    }
  }

  return software
}

function findDownloadRoots() {
  const roots = new Set()
  const homeDownloads = path.join(os.homedir(), 'Downloads')
  if (fs.existsSync(homeDownloads)) roots.add(path.normalize(homeDownloads))

  if (process.platform === 'win32') {
    for (const letter of 'CDEFGHIJKLMNOPQRSTUVWXYZ') {
      for (const name of ['Download', 'Downloads']) {
        const candidate = `${letter}:\\${name}`
        try {
          if (fs.statSync(candidate).isDirectory()) roots.add(path.normalize(candidate))
        } catch {
          // Missing, disconnected and protected drives are ignored.
        }
      }
    }
  }

  return [...roots]
}

async function listPortableExecutablePaths(drive) {
  const shared = require('./unified-runtime').unifiedRuntime()
  if (shared && shared.roots().length) {
    const found = []
    for (const root of shared.roots()) {
      if (drive && root.slice(0, 2).toUpperCase() !== String(drive).slice(0, 2).toUpperCase()) continue
      for await (const row of shared.files(root)) {
        if (!isLikelySoftwareExecutableName(row.name)) continue
        if (/\\(?:windows|program files(?: \(x86\))?|programdata|appdata|node_modules|resources|locales|packages|\.git|\.venv|site-packages)(?:\\|$)/i.test(row.path)) continue
        found.push(row.path)
      }
    }
    return found
  }
  const executablePaths = []

  for (const root of findDownloadRoots()) {
    if (drive && root.slice(0, 2).toUpperCase() !== String(drive).slice(0, 2).toUpperCase()) continue
    const queue = [{ directory: root, depth: 0 }]
    let queueIndex = 0
    while (queueIndex < queue.length && executablePaths.length < MAX_PORTABLE_EXECUTABLES) {
      const { directory, depth } = queue[queueIndex]
      queueIndex += 1
      let entries
      try {
        entries = await fsp.readdir(directory, { withFileTypes: true })
      } catch {
        continue
      }

      for (const entry of entries) {
        if (executablePaths.length >= MAX_PORTABLE_EXECUTABLES) break
        const entryPath = path.join(directory, entry.name)
        if (entry.isDirectory()) {
          if (depth < MAX_DOWNLOAD_DEPTH && !SKIPPED_DIRECTORY_NAMES.has(entry.name.toLowerCase())) {
            queue.push({ directory: entryPath, depth: depth + 1 })
          }
          continue
        }
        if (entry.isFile() && isLikelySoftwareExecutableName(entry.name)) executablePaths.push(entryPath)
      }
    }
  }

  return executablePaths
}

async function buildPortableSoftware(drive) {
  const executablePaths = await listPortableExecutablePaths(drive)
  const software = []

  for (const executablePath of executablePaths) {
    if (await readWindowsSubsystem(executablePath) !== 2) continue
    let bytes
    try {
      bytes = (await fsp.stat(executablePath)).size
    } catch {
      continue
    }
    const name = path.basename(executablePath, path.extname(executablePath))
    const purpose = describeSoftwarePurpose({ name, executablePath, location: executablePath })
    software.push({
      id: softwareId('portable', executablePath),
      name,
      path: executablePath,
      location: executablePath,
      executablePath,
      shortcutPath: '',
      bytes,
      sizeGb: toGb(bytes),
      source: 'downloaded-portable',
      sourceLabel: '下载的便携程序',
      identitySourceLabel: '下载目录中的程序文件',
      softwareTypeLabel: '便携程序候选',
      architectureLabel: await readWindowsArchitecture(executablePath),
      type: 'app',
      itemKind: 'file',
      risk: 'caution',
      ...purpose,
      what: purpose.purposeSummary,
      result: '确认不再使用时可以移除程序文件；如果它带有独立文件夹，删除前先查看同目录数据。',
      plainSummary: purpose.purposeSummary,
      uninstallAvailable: false
    })
  }

  return software
}

function mergeSoftwareEntries(desktopSoftware, portableSoftware) {
  const merged = new Map()
  for (const software of [...desktopSoftware, ...portableSoftware]) {
    const target = software.executablePath || software.launchTarget || software.path
    const launchIdentity = ['desktop-shortcut', 'start-menu'].includes(software.source) && software.launchArguments
      ? `|${String(software.launchArguments).trim().toLowerCase()}`
      : ''
    const key = /^[a-z]+:/i.test(target) && !path.win32.isAbsolute(target)
      ? `${target.toLowerCase()}${launchIdentity}`
      : `${normalizeTarget(target)}${launchIdentity}`
    if (!merged.has(key)) merged.set(key, software)
  }
  return [...merged.values()].sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'))
}

// Several shortcuts can point at one measured folder (a launcher owns the games).
// Charging that folder to each of them would count the same gigabytes twice.
function attributeSharedSizes(software) {
  const byPath = new Map()
  for (const item of software) {
    if (!item.sizePath || item.bytes == null || item.sizeScope === 'executable-only') continue
    const key = normalizeTarget(item.sizePath)
    if (!byPath.has(key)) byPath.set(key, [])
    byPath.get(key).push(item)
  }
  for (const group of byPath.values()) {
    if (group.length < 2) continue
    group.sort((a, b) => (b.bytes || 0) - (a.bytes || 0))
    group[0].sharedDirectory = true
    group[0].sharedCount = group.length
    for (const item of group.slice(1)) {
      item.sharedBytes = item.bytes
      item.bytes = null
      item.sizeGb = null
      item.sizeScope = 'shared-directory'
      item.sharedWith = group[0].name
    }
  }
  return software
}

async function listUserSoftware({ drive, measureDirectories = true } = {}) {
  const [shortcutSoftware, portableSoftware] = await Promise.all([
    buildShortcutSoftware(drive, measureDirectories), buildPortableSoftware(drive)
  ])
  const software = attributeSharedSizes(mergeSoftwareEntries(shortcutSoftware, portableSoftware))
  if (!drive) return software
  const normalizedDrive = String(drive).slice(0, 2).toUpperCase()
  return software.filter((item) => String(item.executablePath || item.shortcutPath || '').slice(0, 2).toUpperCase() === normalizedDrive)
}

module.exports = {
  attributeSharedSizes,
  listUserSoftware,
  isLikelySoftwareExecutableName,
  readWindowsSubsystem,
  readWindowsArchitecture,
  mergeSoftwareEntries,
  softwareDirectoryForShortcut,
  measureSoftwareDirectory
}
