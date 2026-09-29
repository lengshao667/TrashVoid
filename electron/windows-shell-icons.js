const fs = require('node:fs/promises')
const path = require('node:path')
const { execFile } = require('node:child_process')
const { promisify } = require('node:util')

const execFileAsync = promisify(execFile)
const script = String.raw`
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
$source = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($env:TV_SHELL_ICON_SOURCE))
Add-Type -TypeDefinition $source -ReferencedAssemblies 'System.Drawing' -ErrorAction Stop
$parsedRequests = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($env:TV_SHELL_ICON_REQUESTS)) | ConvertFrom-Json
$requests = @($parsedRequests)
$folder = (New-Object -ComObject Shell.Application).Namespace('shell:AppsFolder')
if (!$folder) { throw 'Windows AppsFolder unavailable' }
$entries = @($folder.Items() | ForEach-Object {
  $id = [string]$_.ExtendedProperty('System.AppUserModel.ID')
  if (!$id) { $id = [string]$_.Path }
  [PSCustomObject]@{ id = $id; target = [string]$_.ExtendedProperty('System.Link.TargetParsingPath'); packaged = $id.Contains('!') }
})
$ids = @{}
foreach ($entry in $entries) { if ($entry.id) { $ids[$entry.id] = $true } }
$selectedCount = 0
$imageCount = 0
$msiCount = 0
$msiPaths = foreach ($request in $requests) {
  if ($request.source -ne 'installed-registry' -or !$request.msiProductCode) { continue }
  $productIcon = [ShellIconProbe]::ReadMsiIconPath([string]$request.msiProductCode)
  if ($productIcon -match '^[a-z]:\\') {
    $msiCount++
    [PSCustomObject]@{ id = [string]$request.id; path = $productIcon }
  }
}
$results = foreach ($request in $requests) {
  $selected = ''
  if ($request.source -eq 'appx') {
    if ($request.appUserModelId -and $ids.ContainsKey([string]$request.appUserModelId)) { $selected = [string]$request.appUserModelId }
    elseif ($request.packageFamilyName) {
      $prefix = [string]$request.packageFamilyName + '!'
      $matches = @($entries | Where-Object { $_.packaged -and $_.id.StartsWith($prefix, [StringComparison]::OrdinalIgnoreCase) })
      if ($matches.Count -eq 1) { $selected = [string]$matches[0].id }
    }
  } elseif ($request.source -eq 'installed-registry') {
    $location = [string]$request.location
    $executable = [string]$request.executablePath
    $root = ''
    if ($location -match '^[a-z]:\\') {
      try {
        $root = [IO.Path]::GetFullPath($location).TrimEnd('\')
        if ($root -match '^[a-z]:\\(?:Windows|WindowsApps|ProgramData|Users|Program Files(?: \(x86\))?)$') { $root = '' }
      } catch { $root = '' }
    }
    $matches = @($entries | Where-Object {
      if ($_.packaged -or !$_.target -or $_.target -notmatch '^[a-z]:\\') { return $false }
      try {
        $target = [IO.Path]::GetFullPath($_.target)
        if ($executable -and [string]::Equals($target, $executable, [StringComparison]::OrdinalIgnoreCase)) { return $true }
        return $root -and $target.StartsWith(($root + '\'), [StringComparison]::OrdinalIgnoreCase)
      } catch { return $false }
    })
    if ($matches.Count -eq 1) { $selected = [string]$matches[0].id }
  }
  if (!$selected) { continue }
  $selectedCount++
  $bytes = [ShellIconProbe]::ReadIcon($selected)
  if ($bytes -and $bytes.Length -ge 100 -and $bytes.Length -le 262144) {
    $imageCount++
    [PSCustomObject]@{ id = [string]$request.id; image = [Convert]::ToBase64String($bytes) }
  }
}
[PSCustomObject]@{ icons = @($results); msiPaths = @($msiPaths); metrics = @{ requested = @($requests).Count; available = $entries.Count; selected = $selectedCount; images = $imageCount; msiPaths = $msiCount } } | ConvertTo-Json -Compress -Depth 4
`

async function readWindowsShellIcons(items, { onDiagnostic } = {}) {
  const empty = () => ({ icons: new Map(), msiPaths: new Map() })
  if (process.platform !== 'win32' || !Array.isArray(items) || !items.length) return empty()
  const requests = items.slice(0, 80).filter(item => item.id && ['appx', 'installed-registry'].includes(item.source)).map(item => ({
    id: String(item.id), source: item.source, appUserModelId: String(item.appUserModelId || ''),
    packageFamilyName: String(item.packageFamilyName || ''), location: String(item.location || ''),
    executablePath: String(item.executablePath || ''),
    msiProductCode: item.windowsInstaller === true ? String(item.registryKey || '').match(/\{[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}\}/i)?.[0] || '' : ''
  }))
  if (!requests.length) return empty()
  try {
    const systemRoot = process.env.SystemRoot || 'C:\\Windows'
    const executable = path.join(systemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe')
    const source = await fs.readFile(path.join(__dirname, 'shell-app-icon.cs'), 'utf8')
    const { stdout } = await execFileAsync(executable, ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')], {
      encoding: 'utf8', windowsHide: true, timeout: 25000, maxBuffer: 8 * 1024 * 1024,
      env: { ...process.env, PSModulePath: path.join(systemRoot, 'System32/WindowsPowerShell/v1.0/Modules'),
        TV_SHELL_ICON_SOURCE: Buffer.from(source).toString('base64'),
        TV_SHELL_ICON_REQUESTS: Buffer.from(JSON.stringify(requests)).toString('base64') }
    })
    const parsed = JSON.parse(stdout.trim() || '{}')
    onDiagnostic?.(parsed.metrics || null)
    const allowed = new Set(requests.map(item => item.id))
    const icons = new Map()
    for (const row of parsed.icons || []) {
      if (!allowed.has(row?.id) || typeof row?.image !== 'string' || row.image.length > 400000) continue
      const bytes = Buffer.from(row.image, 'base64')
      if (bytes.length >= 100 && bytes.length <= 262144 && bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) {
        icons.set(row.id, 'data:image/png;base64,' + row.image)
      }
    }
    const msiPaths = new Map()
    for (const row of parsed.msiPaths || []) {
      if (allowed.has(row?.id) && typeof row?.path === 'string' && /^[a-z]:\\/i.test(row.path) && row.path.length <= 4096) msiPaths.set(row.id, row.path)
    }
    return { icons, msiPaths }
  } catch (error) {
    onDiagnostic?.({ code: error.code || '', detail: String(error.stderr || error.message || '').slice(0, 900) })
    return empty()
  }
}

module.exports = { readWindowsShellIcons }
