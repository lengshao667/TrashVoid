param(
  [Parameter(Mandatory = $true)][string]$InstalledArchive,
  [string]$CandidateArchive,
  [switch]$VerifyOnly
)
$ErrorActionPreference = 'Stop'
if (-not $CandidateArchive) { $CandidateArchive = Join-Path $PSScriptRoot '..\release\win-unpacked\resources\app.asar' }
$installed = [IO.Path]::GetFullPath($InstalledArchive)
$candidate = [IO.Path]::GetFullPath($CandidateArchive)
$appDirectory = Split-Path -Parent (Split-Path -Parent $installed)
$sourceDirectory = Split-Path -Parent (Split-Path -Parent $candidate)
if ((Split-Path -Leaf $installed) -ne 'app.asar' -or (Split-Path -Leaf (Split-Path -Parent $installed)) -ne 'resources') { throw '必须指定安装目录中的 resources\app.asar。' }
if (-not $env:TV_DELIVERY_SESSION) {
  $tvArguments = @((Join-Path $PSScriptRoot 'deliver.cjs'), '--resume', '--install-dir', $appDirectory, '--candidate', $candidate)
  if ($VerifyOnly) { $tvArguments += '--verify-only' }
  & node @tvArguments
  if ($LASTEXITCODE -ne 0) { throw '统一交付检查未通过，未替换程序。' }
  return
}
if ([Console]::ReadLine() -ne $env:TV_DELIVERY_SESSION) { throw '更新握手失败，未替换程序。' }
& node (Join-Path $PSScriptRoot 'check-delivery-active.cjs') $candidate $installed ([string]$PID)
if ($LASTEXITCODE -ne 0) { throw '不是当前已验收的交付任务，未替换程序。' }
$parent = Split-Path -Parent $appDirectory
$leaf = Split-Path -Leaf $appDirectory
$previous = Join-Path $parent ($leaf + '.previous')
$stamp = Get-Date -Format 'yyyyMMdd-HHmmss-fff'
$stage = Join-Path $parent ($leaf + '.stage-' + $stamp)
$retired = Join-Path $parent ($leaf + '.previous-retired-' + $stamp)
$receiptName = '.trashvoid-version-backup.json'
function Assert-PlainPath([string]$target) {
  $cursor = [IO.Path]::GetFullPath($target)
  while ($cursor) {
    if (Test-Path -LiteralPath $cursor) {
      if ((Get-Item -LiteralPath $cursor -Force).Attributes -band [IO.FileAttributes]::ReparsePoint) { throw "路径含链接，停止更新：$cursor" }
    }
    $next = Split-Path -Parent $cursor
    if ($next -eq $cursor) { break }; $cursor = $next
  }
}
function Assert-Child([string]$target) {
  if ((Split-Path -Parent ([IO.Path]::GetFullPath($target))) -ne $parent -or $target -eq $parent) { throw '程序更新目录越界。' }
  Assert-PlainPath $target
}
function Package-Files([string]$directory) {
  Assert-PlainPath $directory
  foreach ($entry in Get-ChildItem -LiteralPath $directory -Recurse -Force) {
    if ($entry.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw "程序包含链接：$($entry.FullName)" }
    if (-not $entry.PSIsContainer) { [pscustomobject]@{ Relative = $entry.FullName.Substring($directory.Length + 1); FullName = $entry.FullName; Length = $entry.Length } }
  }
}
function Is-OldArchive([string]$relative) { return $relative -match '^resources[\\/]app\.asar\.(?:backup|stage|failed)-\d{8}-\d{6}(?:-\d{3})?$' }
function Recycle-Path([string]$target) {
  Assert-PlainPath $target
  Add-Type -AssemblyName Microsoft.VisualBasic
  if (Test-Path -LiteralPath $target -PathType Container) {
    [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteDirectory($target, [Microsoft.VisualBasic.FileIO.UIOption]::OnlyErrorDialogs, [Microsoft.VisualBasic.FileIO.RecycleOption]::SendToRecycleBin, [Microsoft.VisualBasic.FileIO.UICancelOption]::ThrowException)
  } else {
    [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteFile($target, [Microsoft.VisualBasic.FileIO.UIOption]::OnlyErrorDialogs, [Microsoft.VisualBasic.FileIO.RecycleOption]::SendToRecycleBin, [Microsoft.VisualBasic.FileIO.UICancelOption]::ThrowException)
  }
}
if ((Split-Path -Leaf $installed) -ne 'app.asar' -or (Split-Path -Leaf (Split-Path -Parent $installed)) -ne 'resources' -or
    $appDirectory -eq $sourceDirectory -or -not (Test-Path -LiteralPath (Join-Path $appDirectory 'TrashVoid.exe') -PathType Leaf) -or
    -not (Test-Path -LiteralPath (Join-Path $sourceDirectory 'TrashVoid.exe') -PathType Leaf)) { throw '请选择现有 TV 程序和完整候选包。' }
foreach ($target in @($appDirectory, $sourceDirectory, $installed, $candidate)) { Assert-PlainPath $target }
foreach ($target in @($previous, $stage, $retired)) { Assert-Child $target }
if ((Test-Path -LiteralPath $stage) -or (Test-Path -LiteralPath $retired)) { throw '更新暂存目录已存在。' }
if (@(Get-Process -Name TrashVoid -ErrorAction SilentlyContinue).Count) { throw 'TV 正在运行，请退出后更新。' }
& node (Join-Path $PSScriptRoot 'verify-package-content.cjs') $candidate
if ($LASTEXITCODE -ne 0) { throw '候选包与当前源码不一致。' }
$newFiles = @(Package-Files $sourceDirectory)
$oldFiles = @(Package-Files $appDirectory)

# NSIS creates these files in the installed copy, outside the unpacked runtime.
# Carry them forward only when Windows records this exact installation.
$uninstaller = Join-Path $appDirectory 'Uninstall TrashVoid.exe'
$uninstallerIcon = Join-Path $appDirectory 'uninstallerIcon.ico'
$installerFiles = @($oldFiles | Where-Object { $_.Relative -in @('Uninstall TrashVoid.exe', 'uninstallerIcon.ico', 'resources\app-update.yml', 'resources\elevate.exe') })
if ($installerFiles.Count -and (Test-Path -LiteralPath $uninstaller -PathType Leaf) -and
    (Get-Item -LiteralPath $uninstaller).VersionInfo.ProductName -eq 'TrashVoid') {
  $uninstallPattern = '^"' + [regex]::Escape($uninstaller) + '"(?: /(?:allusers|currentuser))?$'
  $registrations = @(
    'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\*'
    'HKLM:\SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall\*'
    'HKCU:\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\*'
  )
  $registration = Get-ItemProperty -Path $registrations -ErrorAction SilentlyContinue |
    Where-Object { $_.DisplayName -match '^TrashVoid(?: \d[\w.+-]*)?$' -and $_.UninstallString -match $uninstallPattern } |
    Select-Object -First 1
  if ($registration) {
    $candidatePaths = @($newFiles | ForEach-Object { $_.Relative })
    foreach ($entry in $installerFiles) {
      if ($entry.Relative -in $candidatePaths) { continue }
      if ($entry.Relative -in @('Uninstall TrashVoid.exe', 'resources\app-update.yml', 'resources\elevate.exe') -or $registration.DisplayIcon -eq $uninstallerIcon) { $newFiles += $entry }
    }
  }
}
$newHashes = @{}
foreach ($entry in $newFiles) { $newHashes[$entry.Relative] = (Get-FileHash -LiteralPath $entry.FullName -Algorithm SHA256).Hash }
foreach ($entry in $oldFiles) {
  if ($newHashes.ContainsKey($entry.Relative) -or (Is-OldArchive $entry.Relative) -or
      $entry.Relative -match '^locales[\\/][a-z]{2,3}(?:-[a-zA-Z]{2,4})?\.pak$' -or
      $entry.Relative -in @('libEGL.dll', 'libGLESv2.dll', 'LICENSE', 'version', 'debug.log')) { continue }
  throw "安装目录含未知文件，已保留且停止更新：$($entry.Relative)"
}
if (Test-Path -LiteralPath $previous) {
  $marker = Join-Path $previous $receiptName
  Assert-PlainPath $marker
  if (-not (Test-Path -LiteralPath $marker -PathType Leaf)) { throw '旧版目录不是受管理的程序备份，未修改。' }
  $record = Get-Content -LiteralPath $marker -Raw | ConvertFrom-Json
  if ($record.OriginalDirectory -ne $appDirectory -or $record.Kind -ne 'TrashVoid-complete-backup') { throw '旧版备份归属无法确认。' }
  $actual = @(Package-Files $previous | Where-Object { $_.Relative -ne $receiptName })
  if ($actual.Count -ne $record.Files.Count) { throw '旧版备份有额外文件，已保留。' }
  foreach ($entry in $actual) {
    $saved = @($record.Files | Where-Object { $_.Relative -eq $entry.Relative })
    if ($saved.Count -ne 1 -or (Get-FileHash -LiteralPath $entry.FullName -Algorithm SHA256).Hash -ne $saved[0].SHA256) { throw '旧版备份已被修改，已保留。' }
  }
}
$oldHash = (Get-FileHash -LiteralPath $installed -Algorithm SHA256).Hash
$oldRuntime = (Get-Item -LiteralPath (Join-Path $appDirectory 'TrashVoid.exe')).VersionInfo.ProductVersion
$newRuntime = (Get-Item -LiteralPath (Join-Path $sourceDirectory 'TrashVoid.exe')).VersionInfo.ProductVersion
$project = Get-Content -LiteralPath (Join-Path $PSScriptRoot '..\package.json') -Raw | ConvertFrom-Json
if ($newRuntime -ne $project.devDependencies.electron) { throw '候选运行组件版本与项目不一致。' }
$runtimeSource = [IO.Path]::GetFullPath((Join-Path (Join-Path $PSScriptRoot '..') (Join-Path $project.build.electronDist 'electron.exe')))
$resolvedRuntime = & node -e "console.log(require('node:fs').realpathSync(process.argv[1]))" $runtimeSource
if ($LASTEXITCODE -ne 0) { throw '无法解析项目运行组件位置。' }
$runtimeSource = [IO.Path]::GetFullPath([string]$resolvedRuntime)
Assert-PlainPath $runtimeSource
& node (Join-Path $PSScriptRoot 'verify-runtime-integrity.cjs') $sourceDirectory
if ($LASTEXITCODE -ne 0) { throw '候选运行组件完整性核对失败，停止更新。' }
if ($VerifyOnly) {
  [pscustomobject]@{Status='verified-only';Installed=$installed;SourceFiles=$newFiles.Count;Runtime=$newRuntime;PreviousRuntime=$oldRuntime;PreviousVersion=$previous;ProgramBytes=($newFiles | Measure-Object Length -Sum).Sum;UserDataChanged=$false} | ConvertTo-Json -Compress
  return
}
$currentFiles = @($oldFiles | Where-Object { -not (Is-OldArchive $_.Relative) })
$allCurrent = $oldHash -eq $newHashes['resources\app.asar'] -and $oldRuntime -eq $newRuntime -and $currentFiles.Count -eq $newFiles.Count
if ($allCurrent) {
  foreach ($entry in $currentFiles) {
    if (-not $newHashes.ContainsKey($entry.Relative) -or (Get-FileHash -LiteralPath $entry.FullName -Algorithm SHA256).Hash -ne $newHashes[$entry.Relative]) { $allCurrent = $false; break }
  }
}
if ($allCurrent) { [pscustomobject]@{Status='already-current';Installed=$installed;SHA256=$oldHash} | ConvertTo-Json -Compress; return }
if (([IO.DriveInfo]::new([IO.Path]::GetPathRoot($stage))).AvailableFreeSpace -lt (($newFiles | Measure-Object Length -Sum).Sum + 64MB)) { throw '磁盘空间不足以暂存完整程序。' }
$oldSnapshot = @($oldFiles | ForEach-Object { [pscustomobject]@{Relative=$_.Relative;SHA256=(Get-FileHash -LiteralPath $_.FullName -Algorithm SHA256).Hash} })
$oldManifest = @($oldSnapshot | Where-Object { -not (Is-OldArchive $_.Relative) })
$oldMoved = $false; $newMoved = $false; $retiredMoved = $false; $committed = $false
try {
  New-Item -ItemType Directory -Path $stage | Out-Null
  foreach ($entry in $newFiles) {
    $destination = Join-Path $stage $entry.Relative
    New-Item -ItemType Directory -Path (Split-Path -Parent $destination) -Force | Out-Null
    Copy-Item -LiteralPath $entry.FullName -Destination $destination
    if ((Get-FileHash -LiteralPath $destination -Algorithm SHA256).Hash -ne $newHashes[$entry.Relative]) { throw '完整程序暂存校验失败。' }
  }
  & node (Join-Path $PSScriptRoot 'verify-package-content.cjs') (Join-Path $stage 'resources\app.asar')
  if ($LASTEXITCODE -ne 0) { throw '暂存包不再对应当前源码，停止更新。' }
  & node (Join-Path $PSScriptRoot 'check-delivery-active.cjs') $candidate $installed ([string]$PID)
  if ($LASTEXITCODE -ne 0) { throw '交付记录或源码已变化，停止替换。' }
  if (@(Get-Process -Name TrashVoid -ErrorAction SilentlyContinue).Count) { throw 'TV 已启动，停止替换。' }
  if ((Get-FileHash -LiteralPath $installed -Algorithm SHA256).Hash -ne $oldHash) { throw '安装版已被其他操作更新，停止替换。' }
  $latest = @(Package-Files $appDirectory)
  if ($latest.Count -ne $oldSnapshot.Count) { throw '安装目录文件清单已变化，停止替换。' }
  foreach ($entry in $latest) {
    $saved = @($oldSnapshot | Where-Object { $_.Relative -eq $entry.Relative })
    if ($saved.Count -ne 1 -or (Get-FileHash -LiteralPath $entry.FullName -Algorithm SHA256).Hash -ne $saved[0].SHA256) { throw '安装目录已被其他操作修改，停止替换。' }
  }
  if (Test-Path -LiteralPath $previous) { Move-Item -LiteralPath $previous -Destination $retired; $retiredMoved = $true }
  Move-Item -LiteralPath $appDirectory -Destination $previous; $oldMoved = $true
  Move-Item -LiteralPath $stage -Destination $appDirectory; $newMoved = $true
  foreach ($entry in $newFiles) {
    if ((Get-FileHash -LiteralPath (Join-Path $appDirectory $entry.Relative) -Algorithm SHA256).Hash -ne $newHashes[$entry.Relative]) { throw '更新后文件校验失败。' }
  }
  $obsolete = @($oldFiles | Where-Object { Is-OldArchive $_.Relative } | ForEach-Object { Join-Path $previous $_.Relative })
  foreach ($target in $obsolete) {
    if ((Split-Path -Parent $target) -ne (Join-Path $previous 'resources')) { throw '更旧备份位置越界。' }
    Recycle-Path $target
  }
  $receipt = [pscustomobject]@{Kind='TrashVoid-complete-backup';OriginalDirectory=$appDirectory;CreatedAt=$stamp;Runtime=$oldRuntime;ArchiveSHA256=$oldHash;Files=$oldManifest}
  [IO.File]::WriteAllText((Join-Path $previous $receiptName), ($receipt | ConvertTo-Json -Depth 5), [Text.UTF8Encoding]::new($false))
  $committed = $true
  if ($retiredMoved) { Recycle-Path $retired }
  [pscustomobject]@{Status='updated-complete';Installed=$installed;SHA256=$newHashes['resources\app.asar'];Runtime=$newRuntime;PreviousRuntime=$oldRuntime;PreviousVersion=$previous;PreviousArchive=(Join-Path $previous 'resources\app.asar');RemovedBackups=$obsolete;BackupCleanup='recycle-bin';UserDataChanged=$false} | ConvertTo-Json -Compress
} finally {
  if (-not $committed) {
    if ($newMoved) { Move-Item -LiteralPath $appDirectory -Destination $stage }
    if ($oldMoved) { Move-Item -LiteralPath $previous -Destination $appDirectory }
    if ($retiredMoved) { Move-Item -LiteralPath $retired -Destination $previous }
  }
  if (Test-Path -LiteralPath $stage) { Recycle-Path $stage }
}
