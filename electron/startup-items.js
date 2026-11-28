const path = require('node:path')
const { execFile } = require('node:child_process')
const { createHash } = require('node:crypto')

const PROTECTED_PATTERNS = [
  /^securityhealth$/i,
  /^windows ?defender/i,
  /^mssec/i,
  /^ctfmon$/i,
  /^rtkaud/i,
  /^realtek/i,
  /^igfx/i,
  /^nvbackend/i,
  /^nvcontainer/i,
  /^amd/i,
  /^synaptics/i,
  /^elan/i,
  /^touchpad/i,
  /^onedrive$/i
]

function isProtectedStartupItem(name, command = '') {
  const n = String(name || '').trim()
  const c = String(command || '').toLowerCase()
  if (PROTECTED_PATTERNS.some(rx => rx.test(n))) return true
  if (/\\windows\\system32\\securityhealthsystray\.exe/i.test(c)) return true
  if (/\\windows defender\\msascuil\.exe/i.test(c)) return true
  return false
}

// Windows Task Manager stores startup enable/disable state in StartupApproved\*
// as a 12-byte REG_BINARY value: even first byte (0x02, 0x06) = enabled, odd (0x03, 0x07) = disabled.
function parseStartupApproved(bytes) {
  if (!Array.isArray(bytes) || !bytes.length) return true
  const first = Number(bytes[0])
  if (!Number.isInteger(first) || first < 0 || first > 255) return true
  return (first & 1) === 0
}

function extractExecutablePath(command, fallbackPath = '') {
  const raw = String(command || '').trim()
  if (!raw) return fallbackPath || ''
  if (raw.startsWith('"')) {
    const end = raw.indexOf('"', 1)
    if (end > 1) return raw.slice(1, end)
  }
  const exeMatch = /^([a-z]:\\[^"]*?\.(?:exe|cmd|bat|vbs|msc|lnk|com))(?:\s|$)/i.exec(raw)
  if (exeMatch) return exeMatch[1]
  const firstToken = raw.split(/\s+/)[0]
  if (/^[a-z]:\\/i.test(firstToken)) return firstToken
  return fallbackPath || ''
}

function makeItemId(scope, sourceKind, name) {
  return 'startup-' + createHash('sha256').update(JSON.stringify([scope, sourceKind, String(name).toLowerCase()])).digest('hex').slice(0, 20)
}

function normalizeStartupRecord(raw) {
  const scope = raw.scope === 'machine' ? 'machine' : 'user'
  const sourceKind = ['run', 'run32', 'folder'].includes(raw.sourceKind) ? raw.sourceKind : 'run'
  const name = String(raw.name || '').trim()
  const command = String(raw.command || '').trim()
  const executablePath = extractExecutablePath(command, String(raw.filePath || '').trim())
  const enabled = raw.approvedBytes ? parseStartupApproved(raw.approvedBytes) : raw.enabled !== false
  const protectedItem = isProtectedStartupItem(name, command)
  const canToggle = scope === 'user' && !protectedItem
  const sourceLabel = sourceKind === 'folder'
    ? (scope === 'machine' ? '公用启动文件夹' : '当前用户启动文件夹')
    : (scope === 'machine' ? '本机所有用户（注册表）' : '当前用户（注册表）')
  const toggleNote = protectedItem
    ? '系统或安全组件，建议保持开启'
    : scope === 'machine'
      ? '系统级启动项，请通过 Windows 启动设置调整'
      : ''
  return {
    id: makeItemId(scope, sourceKind, name),
    name,
    displayName: raw.displayName ? String(raw.displayName).trim() : name.replace(/\.lnk$/i, ''),
    command,
    executablePath,
    publisher: String(raw.publisher || '').trim(),
    scope,
    sourceKind,
    sourceLabel,
    enabled,
    protected: protectedItem,
    canToggle,
    toggleNote
  }
}

const LIST_SCRIPT = String.raw`
$ErrorActionPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
$items = New-Object System.Collections.ArrayList

function Get-ApprovedMap($regPath) {
  $map = @{}
  if (Test-Path $regPath) {
    $props = Get-ItemProperty -Path $regPath
    foreach ($p in $props.PSObject.Properties) {
      if ($p.Name -notlike 'PS*' -and $p.Value -is [byte[]]) {
        $map[$p.Name.ToLowerInvariant()] = [int[]]$p.Value
      }
    }
  }
  return $map
}

function Read-RunKey($runPath, $approvedPath, $scope, $sourceKind) {
  if (-not (Test-Path $runPath)) { return }
  $approved = Get-ApprovedMap $approvedPath
  $props = Get-ItemProperty -Path $runPath
  foreach ($p in $props.PSObject.Properties) {
    if ($p.Name -like 'PS*') { continue }
    $val = [string]$p.Value
    if ([string]::IsNullOrWhiteSpace($val)) { continue }
    $key = $p.Name.ToLowerInvariant()
    $bytes = $null
    if ($approved.ContainsKey($key)) { $bytes = $approved[$key] }
    [void]$items.Add([PSCustomObject]@{
      scope = $scope
      sourceKind = $sourceKind
      name = $p.Name
      command = $val
      filePath = ''
      approvedBytes = $bytes
    })
  }
}

function Read-StartupFolder($dirPath, $approvedPath, $scope) {
  if (-not $dirPath -or -not (Test-Path $dirPath)) { return }
  $approved = Get-ApprovedMap $approvedPath
  $shell = New-Object -ComObject WScript.Shell
  foreach ($f in (Get-ChildItem -Path $dirPath -File)) {
    if ($f.Name -ieq 'desktop.ini') { continue }
    $cmd = $f.FullName
    if ($f.Extension -ieq '.lnk') {
      try {
        $sc = $shell.CreateShortcut($f.FullName)
        if ($sc.TargetPath) { $cmd = $sc.TargetPath }
      } catch {}
    }
    $key = $f.Name.ToLowerInvariant()
    $bytes = $null
    if ($approved.ContainsKey($key)) { $bytes = $approved[$key] }
    [void]$items.Add([PSCustomObject]@{
      scope = $scope
      sourceKind = 'folder'
      name = $f.Name
      command = $cmd
      filePath = $f.FullName
      approvedBytes = $bytes
    })
  }
}

Read-RunKey 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run' 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run' 'user' 'run'
Read-RunKey 'HKLM:\Software\Microsoft\Windows\CurrentVersion\Run' 'HKLM:\Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run' 'machine' 'run'
Read-RunKey 'HKLM:\Software\WOW6432Node\Microsoft\Windows\CurrentVersion\Run' 'HKLM:\Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run32' 'machine' 'run32'
Read-StartupFolder ([Environment]::GetFolderPath('Startup')) 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\StartupFolder' 'user'
Read-StartupFolder ([Environment]::GetFolderPath('CommonStartup')) 'HKLM:\Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\StartupFolder' 'machine'

$json = ConvertTo-Json -InputObject @($items) -Depth 4 -Compress
[Console]::Out.Write($json)
`

function runPowerShell(script, env = {}) {
  const systemRoot = process.env.SystemRoot || 'C:\\Windows'
  const executable = path.join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
  const encoded = Buffer.from(script, 'utf16le').toString('base64')
  return new Promise((resolve, reject) => {
    execFile(executable, ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', encoded],
      { windowsHide: true, timeout: 15000, maxBuffer: 4 * 1024 * 1024, env: { ...process.env, PSModulePath: path.join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'Modules'), ...env } },
      (error, stdout, stderr) => error ? reject(Object.assign(error, { stdout, stderr })) : resolve(String(stdout || '')))
  })
}

function createStartupManager({ runScript = runPowerShell, platform = process.platform } = {}) {
  const known = new Map()

  async function list() {
    if (platform !== 'win32') return { items: [], supported: false }
    const raw = await runScript(LIST_SCRIPT)
    const parsed = raw.trim() ? JSON.parse(raw) : []
    const rows = (Array.isArray(parsed) ? parsed : [parsed]).filter(Boolean).map(normalizeStartupRecord)
    rows.sort((a, b) => Number(b.enabled) - Number(a.enabled) || Number(b.canToggle) - Number(a.canToggle) || a.displayName.localeCompare(b.displayName, 'zh-CN'))
    known.clear()
    for (const item of rows) known.set(item.id, item)
    return { items: rows, supported: true }
  }

  async function toggle(id, enabled) {
    if (platform !== 'win32') throw Error('当前系统暂不支持调整开机启动项。')
    if (typeof enabled !== 'boolean') throw Error('启动项开关参数无效。')
    const item = known.get(String(id || ''))
    if (!item) throw Error('未找到该启动项，请刷新列表后重试。')
    if (item.protected) throw Error('该项属于系统或安全组件，已保护，不允许关闭。')
    if (!item.canToggle || item.scope !== 'user') throw Error('系统级启动项需要管理员权限，请在 Windows 启动设置中调整。')
    const subKey = item.sourceKind === 'folder' ? 'StartupFolder' : 'Run'
    const toggleScript = String.raw`
$ErrorActionPreference = 'Stop'
$regPath = "HKCU:\Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\$env:TV_STARTUP_SUBKEY"
if (-not (Test-Path $regPath)) { New-Item -Path $regPath -Force | Out-Null }
$bytes = New-Object byte[] 12
if ($env:TV_STARTUP_ENABLED -eq '1') {
  $bytes[0] = 2
} else {
  $bytes[0] = 3
  $ft = [BitConverter]::GetBytes([DateTime]::UtcNow.ToFileTimeUtc())
  [Array]::Copy($ft, 0, $bytes, 4, 8)
}
Set-ItemProperty -Path $regPath -Name $env:TV_STARTUP_NAME -Value $bytes -Type Binary
`
    await runScript(toggleScript, {
      TV_STARTUP_SUBKEY: subKey,
      TV_STARTUP_NAME: item.name,
      TV_STARTUP_ENABLED: enabled ? '1' : '0'
    })
    const updated = { ...item, enabled }
    known.set(item.id, updated)
    return updated
  }

  return { list, toggle }
}

module.exports = {
  createStartupManager,
  normalizeStartupRecord,
  parseStartupApproved,
  extractExecutablePath,
  isProtectedStartupItem
}
