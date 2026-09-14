const crypto = require('node:crypto')
const fs = require('node:fs')
const fsp = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { execFile } = require('node:child_process')
const { promisify } = require('node:util')
const { describeSoftwarePurpose } = require('./software-purpose')

const execFileAsync = promisify(execFile)
const MAX_PORTABLE_EXECUTABLES = 300
const MAX_DOWNLOAD_DEPTH = 2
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
  const stack = [root]
  let bytes = 0
  let fileCount = 0
  let unreadableCount = 0
  let truncated = false

  if ((await fsp.lstat(root)).isSymbolicLink()) throw new Error('不统计链接目录')

  while (stack.length > 0) {
    if (signal?.aborted || Date.now() >= deadline) { truncated = true; break }
    const directory = stack.pop()
    let entries
    try {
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

function encodePowerShell(script) {
  return Buffer.from(script, 'utf16le').toString('base64')
}

async function listDesktopShortcutEntries() {
  if (process.platform !== 'win32') return []
  const powershellPath = process.env.SystemRoot
    ? path.join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
    : 'powershell.exe'
  const script = `
    $ErrorActionPreference = 'SilentlyContinue'
    [Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
    $OutputEncoding = [Console]::OutputEncoding
    $desktopPaths = @(
      [Environment]::GetFolderPath('Desktop'),
      [Environment]::GetFolderPath('CommonDesktopDirectory')
    ) | Where-Object { $_ -and (Test-Path -LiteralPath $_) } | Select-Object -Unique
    $shell = New-Object -ComObject WScript.Shell
    $items = foreach ($desktopPath in $desktopPaths) {
      Get-ChildItem -LiteralPath $desktopPath -File | Where-Object { $_.Extension -in '.lnk', '.url' } | ForEach-Object {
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
            kind = 'lnk'
            productName = if ($versionInfo) { $versionInfo.ProductName } else { '' }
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
            kind = 'url'
            productName = ''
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
    ], { windowsHide: true, timeout: 15000, maxBuffer: 2 * 1024 * 1024 })
    const parsed = JSON.parse(stdout || '[]')
    return Array.isArray(parsed) ? parsed : [parsed]
  } catch {
    return []
  }
}

async function buildDesktopSoftware(drive, measureDirectories = true) {
  const shortcuts = await listDesktopShortcutEntries()
  const software = []
  const directoryMeasurements = new Map()

  for (const shortcut of shortcuts) {
    const targetPath = String(shortcut.targetPath || '')
    if (drive && String(targetPath || shortcut.shortcutPath || '').slice(0, 2).toUpperCase() !== String(drive).slice(0, 2).toUpperCase()) continue
    const launchTarget = String(shortcut.launchTarget || '')
    const isExecutableShortcut = path.extname(targetPath).toLowerCase() === '.exe'
    const targetExists = isExecutableShortcut && fs.existsSync(targetPath)
    const isApplicationUrl = shortcut.kind === 'url' && launchTarget && !/^https?:/i.test(launchTarget)
    const isShellApplicationShortcut = shortcut.kind === 'lnk' && !targetPath && !launchTarget
    if (!isExecutableShortcut && !isApplicationUrl && !isShellApplicationShortcut) continue

    let bytes = null
    let sizePath = ''
    let sizeFileCount = null
    let sizePartial = false
    let sizeScope = ''
    if (targetExists) sizePath = softwareDirectoryForShortcut(targetPath)
    if (targetExists && measureDirectories && sizePath) {
      try {
        sizePath = softwareDirectoryForShortcut(targetPath)
        const measurementKey = normalizeTarget(sizePath)
        if (!directoryMeasurements.has(measurementKey)) {
          directoryMeasurements.set(measurementKey, await measureSoftwareDirectory(sizePath))
        }
        const measurement = directoryMeasurements.get(measurementKey)
        bytes = measurement.bytes
        sizeFileCount = measurement.fileCount
        sizePartial = measurement.partial
      } catch {
        continue
      }
    } else if (targetExists) {
      try {
        sizePath = softwareDirectoryForShortcut(targetPath)
        bytes = (await fsp.stat(targetPath)).size
        sizeFileCount = 1
        sizeScope = sizePath ? 'executable' : 'executable-only'
      } catch {
        continue
      }
    }

    const location = targetExists ? targetPath : String(shortcut.shortcutPath || '')
    const displayName = String(shortcut.name || path.basename(targetPath, '.exe')).replace(/\.exe$/i, '')
    const productName = String(shortcut.productName || '')
    const fileDescription = String(shortcut.fileDescription || '')
    const publisher = String(shortcut.publisher || '')
    const purpose = describeSoftwarePurpose({
      name: displayName,
      productName,
      fileDescription,
      publisher,
      executablePath: targetPath,
      location
    })
    software.push({
      id: softwareId('desktop', isExecutableShortcut ? targetPath : (launchTarget || shortcut.shortcutPath)),
      name: displayName,
      path: location,
      location,
      executablePath: isExecutableShortcut ? targetPath : '',
      shortcutPath: String(shortcut.shortcutPath || ''),
      launchTarget,
      bytes,
      sizeGb: bytes == null ? null : toGb(bytes),
      sizePath,
      sizeFileCount,
      sizePartial,
      sizeScope: targetExists ? (sizeScope || 'shortcut-directory') : 'unknown',
      source: 'desktop-shortcut',
      sourceLabel: '桌面快捷方式',
      type: 'app',
      itemKind: targetExists ? 'file' : 'shortcut',
      risk: 'caution',
      productName,
      fileDescription,
      publisher,
      ...purpose,
      what: purpose.purposeSummary,
      result: '需要移除时优先使用系统卸载设置，不要直接删除程序目录。',
      plainSummary: purpose.purposeSummary,
      uninstallAvailable: true
    })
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
    const key = /^[a-z]+:/i.test(target) && !path.win32.isAbsolute(target)
      ? target.toLowerCase()
      : normalizeTarget(target)
    if (!merged.has(key)) merged.set(key, software)
  }
  return [...merged.values()].sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'))
}

async function listUserSoftware({ drive, measureDirectories = true } = {}) {
  const [desktopSoftware, portableSoftware] = await Promise.all([
    buildDesktopSoftware(drive, measureDirectories), buildPortableSoftware(drive)
  ])
  const software = mergeSoftwareEntries(desktopSoftware, portableSoftware)
  if (!drive) return software
  const normalizedDrive = String(drive).slice(0, 2).toUpperCase()
  return software.filter((item) => String(item.executablePath || item.shortcutPath || '').slice(0, 2).toUpperCase() === normalizedDrive)
}

module.exports = {
  listUserSoftware,
  isLikelySoftwareExecutableName,
  readWindowsSubsystem,
  mergeSoftwareEntries,
  softwareDirectoryForShortcut,
  measureSoftwareDirectory
}
