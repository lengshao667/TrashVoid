const path = require('node:path').win32
const { execFile } = require('node:child_process')
const { promisify } = require('node:util')
const execFileAsync = promisify(execFile)
const MAX_ROOTS = 256
let roots = [], refreshedAt = 0, pending

const normalize = value => typeof value === 'string' && /^[a-z]:[\\/]/i.test(value)
  ? path.normalize(value).replace(/\\+$/, '').toLowerCase() : ''
const inside = (target, root) => target === root || target.startsWith(root + '\\')

function setStorageRoots(values) {
  const next = new Map()
  for (const row of Array.isArray(values) ? values : []) {
    const root = normalize(row?.path)
    if (!root || row?.kind !== 'network' && root.length <= 2 || !['cloud', 'network'].includes(row.kind)) continue
    if (next.size >= MAX_ROOTS) break
    next.set(root, { path: root, kind: row.kind })
  }
  roots = [...next.values()].sort((a, b) => b.path.length - a.path.length)
  return storageRoots()
}
function storageRoots() { return roots.map(row => ({ ...row })) }

function storageContext(target) {
  const normalized = normalize(target)
  const root = roots.find(row => inside(normalized, row.path))
  if (root?.kind === 'network' || /^\\\\/.test(String(target || ''))) return {
    kind: 'remote-data', what: '网络位置中的文件或资料，不是普通本机文件',
    result: '删除会影响网络位置中的原文件。请在对应服务或文件管理器中确认，不在这里清理。',
    preserve: true, confidence: 0.99, contextEvidence: 'Windows 登记的网络盘或网络路径'
  }
  if (root) return { kind: 'cloud-data', what: 'Windows 登记的同步盘中的文件或资料',
    result: '删除可能同步到云端及其他设备。只想释放本机空间时，请使用同步软件的“释放空间”功能。',
    preserve: true, confidence: 0.99, contextEvidence: 'Windows 登记的实际同步目录' }
  // Names are a warning, not proof of an active sync relationship. No guessed provider
  // is called Windows/system content, and lookalike substrings never match.
  if (/\\(?:onedrive(?: - [^\\]+)?|dropbox|google drive|googledrive|icloud(?: drive|drive)?|my drive|我的云端硬盘)(?:\\|$)/i.test(normalized)) {
    return { kind: 'cloud-data', what: '按目录名称看，这可能是同步盘中的文件或资料，尚未确认是否正在同步',
      result: '先在对应网盘确认同步状态；删除可能影响云端及其他设备，不在这里直接清理。',
      preserve: true, confidence: 0.75, contextEvidence: '已知同步目录名称，仅为保守保护线索' }
  }
  return null
}

const ROOT_SCRIPT = String.raw`
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
$tvStorageRoots = [Collections.Generic.List[object]]::new()
$tvSid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
foreach ($tvRegistryBase in @('HKCU:\Software\Microsoft\Windows\CurrentVersion\Explorer\SyncRootManager','HKLM:\Software\Microsoft\Windows\CurrentVersion\Explorer\SyncRootManager')) {
  if (!(Test-Path -LiteralPath $tvRegistryBase)) { continue }
  foreach ($tvProvider in Get-ChildItem -LiteralPath $tvRegistryBase -ErrorAction Stop) {
    $tvUsers = Join-Path $tvProvider.PSPath 'UserSyncRoots'
    if (!(Test-Path -LiteralPath $tvUsers)) { continue }
    $tvKey = Get-Item -LiteralPath $tvUsers -ErrorAction Stop
    try {
      foreach ($tvName in $tvKey.GetValueNames()) {
        if ($tvName -ne $tvSid) { continue }
        $tvRoot = [string]$tvKey.GetValue($tvName)
        if ($tvRoot) { $tvStorageRoots.Add([pscustomobject]@{ path=$tvRoot; kind='cloud' }) }
      }
    } finally { $tvKey.Close() }
  }
}
foreach ($tvEnvironmentName in @('OneDrive','OneDriveConsumer','OneDriveCommercial')) {
  $tvRoot = [Environment]::GetEnvironmentVariable($tvEnvironmentName)
  if ($tvRoot) { $tvStorageRoots.Add([pscustomobject]@{ path=$tvRoot; kind='cloud' }) }
}
$tvAccounts = 'HKCU:\Software\Microsoft\OneDrive\Accounts'
if (Test-Path -LiteralPath $tvAccounts) {
  foreach ($tvAccount in Get-ChildItem -LiteralPath $tvAccounts) {
    $tvRoot = [string](Get-ItemProperty -LiteralPath $tvAccount.PSPath -Name UserFolder -ErrorAction SilentlyContinue).UserFolder
    if ($tvRoot) { $tvStorageRoots.Add([pscustomobject]@{ path=$tvRoot; kind='cloud' }) }
  }
}
$tvNetwork = 'HKCU:\Network'
if (Test-Path -LiteralPath $tvNetwork) {
  foreach ($tvDrive in Get-ChildItem -LiteralPath $tvNetwork) {
    if ($tvDrive.PSChildName -match '^[a-z]$') { $tvStorageRoots.Add([pscustomobject]@{ path=$tvDrive.PSChildName + ':\'; kind='network' }) }
  }
}
@($tvStorageRoots | Select-Object -First 256) | ConvertTo-Json -Compress
`

async function readWindowsStorageRoots() {
  if (process.platform !== 'win32') return []
  const exe = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32/WindowsPowerShell/v1.0/powershell.exe')
  const { stdout } = await execFileAsync(exe, ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(ROOT_SCRIPT, 'utf16le').toString('base64')],
    { windowsHide: true, timeout: 4000, maxBuffer: 256 * 1024 })
  const result = JSON.parse(stdout || '[]')
  return Array.isArray(result) ? result : result ? [result] : []
}
async function refreshStorageRoots({ force = false, reader = readWindowsStorageRoots, now = Date.now } = {}) {
  if (!force && refreshedAt && now() - refreshedAt < 30000) return storageRoots()
  if (pending) return pending
  pending = Promise.resolve().then(reader).then(result => {
    const snapshot = setStorageRoots(result); refreshedAt = now(); return snapshot
  }).finally(() => { pending = null })
  return pending
}

module.exports = { storageContext, storageRoots, setStorageRoots, refreshStorageRoots, readWindowsStorageRoots }
