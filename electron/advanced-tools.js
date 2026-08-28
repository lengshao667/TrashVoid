const crypto = require('node:crypto')
const { execFile } = require('node:child_process')
const fs = require('node:fs')
const fsp = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')

const MAX_ROOTS = 24
const MAX_FILES = 120000
const MAX_HASH_FILES = 4000
const MAX_FULL_SCAN_MS = 60000
const execFileAsync = (...args) => new Promise((resolve, reject) => execFile(...args, (error, stdout) => error ? reject(error) : resolve(stdout)))

function parseRegistryNumber(value) {
  const text = String(value || '').trim().toLowerCase()
  if (!text) return 0
  return text.startsWith('0x') ? Number.parseInt(text, 16) : Number(text)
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

async function findLargeFiles(drive) {
  const result = await collectFiles(getFullDriveRoots(drive))
  return {
    items: result.files
      .sort((a, b) => b.size - a.size)
      .slice(0, 50)
      .map((file, index) => ({
        id: `large-${index}`,
        name: path.basename(file.path),
        path: file.path,
        sizeGb: toGb(file.size),
        modified: new Date(file.modifiedAt).toLocaleDateString('zh-CN')
      })),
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
      groups.push({
        id: `duplicate-${groups.length}`,
        name: path.basename(duplicateFiles[0].path),
        sizeGb: toGb(duplicateFiles[0].size),
        count: duplicateFiles.length,
        files: duplicateFiles.map((file) => file.path)
      })
    }
  }

  return {
    groups: groups.slice(0, 50),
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

async function getRecycleBinInfo() {
  if (process.platform !== 'win32') return { count: 0, bytes: 0, sizeGb: 0 }
  const result = await runPowerShellJson(`
    $sid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
    $count = 0
    $bytes = 0
    Get-CimInstance Win32_LogicalDisk -Filter "DriveType=3" | ForEach-Object {
      $bin = [IO.Path]::Combine($_.DeviceID + '\\', '$Recycle.Bin', $sid)
      if (Test-Path -LiteralPath $bin) {
        $count += @(Get-ChildItem -LiteralPath $bin -Force -ErrorAction SilentlyContinue | Where-Object { $_.Name -like '$I*' }).Count
        $sum = Get-ChildItem -LiteralPath $bin -Force -File -Recurse -ErrorAction SilentlyContinue |
          Where-Object { $_.Name -notlike '$I*' } |
          Measure-Object -Property Length -Sum
        if ($sum.Sum) { $bytes += [int64]$sum.Sum }
      }
    }
    [PSCustomObject]@{ count = $count; bytes = $bytes } | ConvertTo-Json -Compress
  `)
  const bytes = Number(result.bytes) || 0
  return {
    count: Number(result.count) || 0,
    bytes,
    sizeGb: toGb(bytes)
  }
}

async function emptyRecycleBin() {
  if (process.platform !== 'win32') return { success: false }
  return runPowerShellJson(`
    $ErrorActionPreference = 'Stop'
    Clear-RecycleBin -Force -ErrorAction SilentlyContinue
    [PSCustomObject]@{ success = $true } | ConvertTo-Json -Compress
  `)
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
  const output = await execFileAsync('tasklist.exe', ['/FO', 'CSV', '/NH'], { windowsHide: true, timeout: 15000 })
  const processes = String(output)
    .split(/\r?\n/)
    .filter(Boolean)
    .map((line) => parseCsvLine(line))
    .filter((columns) => columns.length >= 5)
    .map((columns) => {
      const memoryKb = Number(String(columns[4]).replace(/[^0-9]/g, '')) || 0
      return {
        name: columns[0],
        pid: Number(columns[1]) || 0,
        memoryMb: Number((memoryKb / 1024).toFixed(1))
      }
    })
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

async function listInstalledApps() {
  if (process.platform !== 'win32') return []
  const registryRoots = [
    'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall',
    'HKLM\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall',
    'HKLM\\Software\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall'
  ]
  const apps = new Map()

  for (const registryRoot of registryRoots) {
    let output
    try {
      output = await execFileAsync('reg.exe', ['query', registryRoot, '/s'])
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
      const valueMatch = line.match(/^\s{4}(DisplayName|DisplayVersion|InstallDate|InstallLocation|UninstallString|Publisher|EstimatedSize|SystemComponent)\s+REG_\w+\s+(.*)$/i)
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
          location: current.installlocation || '',
          sizeGb: estimatedSizeKb > 0 ? Number((estimatedSizeKb / 1024 / 1024).toFixed(2)) : null,
          systemComponent: parseRegistryNumber(current.systemcomponent) === 1,
          uninstallAvailable: Boolean(current.uninstallstring)
        })
      }
    }
  }

  return [...apps.values()].sort((a, b) => a.name.localeCompare(b.name)).slice(0, 300)
}

async function findLeftovers() {
  const apps = await listInstalledApps()
  const roots = [process.env.APPDATA, process.env.LOCALAPPDATA, process.env.PROGRAMDATA].filter(Boolean)
  const leftovers = []
  const ignoredTokens = new Set(['microsoft', 'windows', 'software', 'system', 'update', 'common', 'corporation'])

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
      const entryName = entry.name.toLowerCase()
      const related = apps.find((app) => {
        const locationMissing = !app.location || !fs.existsSync(app.location)
        const uninstallIncomplete = !app.uninstallAvailable
        const tokens = app.name.toLowerCase().split(/\s+/).filter((token) => token.length >= 4 && !ignoredTokens.has(token))
        return (locationMissing || uninstallIncomplete) && tokens.some((token) => entryName.includes(token))
      })
      if (!related) continue
      const bytes = await measureDirectory(path.join(root, entry.name))
      const leftoverPath = path.join(root, entry.name)
      leftovers.push({
        id: `leftover-${crypto.createHash('sha256').update(leftoverPath).digest('hex').slice(0, 24)}`,
        name: `${related.name}：${entry.name}`,
        path: leftoverPath,
        sizeMb: Number((bytes / 1024 ** 2).toFixed(1)),
        risk: 'caution',
        what: '可能是软件留下的数据目录，需要人工确认。',
        result: '删除前请确认软件已卸载且目录中没有需要保留的数据。'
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
  findLeftovers,
  getRecycleBinInfo,
  emptyRecycleBin,
  listMemoryProcesses
}
