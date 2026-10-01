param(
  [Parameter(Mandatory = $true)][string]$InstalledArchive,
  [string]$CandidateArchive
)

$ErrorActionPreference = 'Stop'
if (-not $CandidateArchive) {
  $CandidateArchive = Join-Path $PSScriptRoot '..\release\win-unpacked\resources\app.asar'
}
$installed = [IO.Path]::GetFullPath($InstalledArchive)
$candidate = [IO.Path]::GetFullPath($CandidateArchive)
$resources = Split-Path -Parent $installed
$appDirectory = Split-Path -Parent $resources
if ((Split-Path -Leaf $installed) -ne 'app.asar' -or (Split-Path -Leaf $resources) -ne 'resources' -or
    -not (Test-Path -LiteralPath (Join-Path $appDirectory 'TrashVoid.exe') -PathType Leaf)) {
  throw '目标必须是 TrashVoid 安装目录中的 resources\app.asar。'
}
foreach ($target in @($installed, $candidate)) {
  if (-not (Test-Path -LiteralPath $target -PathType Leaf)) { throw "文件不存在：$target" }
  $cursor = $target
  while ($cursor) {
    $entry = Get-Item -LiteralPath $cursor -Force
    if ($entry.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw "路径包含链接，停止更新：$cursor" }
    $parent = Split-Path -Parent $cursor
    if ($parent -eq $cursor) { break }
    $cursor = $parent
  }
}
& node (Join-Path $PSScriptRoot 'verify-package-content.cjs') $candidate
if ($LASTEXITCODE -ne 0) { throw '候选包内容与当前源码不一致，停止更新。' }
if (@(Get-Process -Name TrashVoid -ErrorAction SilentlyContinue).Count) { throw 'TV 仍在运行，请退出后再更新。' }

$expected = (Get-FileHash -LiteralPath $candidate -Algorithm SHA256).Hash
$old = (Get-FileHash -LiteralPath $installed -Algorithm SHA256).Hash
if ($expected -eq $old) {
  [pscustomobject]@{ Status = 'already-current'; Installed = $installed; SHA256 = $old } | ConvertTo-Json -Compress
  return
}
$stamp = Get-Date -Format 'yyyyMMdd-HHmmss-fff'
$stage = Join-Path $resources "app.asar.stage-$stamp"
$backup = Join-Path $resources "app.asar.backup-$stamp"
if ((Test-Path -LiteralPath $stage) -or (Test-Path -LiteralPath $backup)) { throw '更新临时文件名冲突，未替换程序。' }
$stageCreated = $false
try {
  Copy-Item -LiteralPath $candidate -Destination $stage
  $stageCreated = $true
  if ((Get-FileHash -LiteralPath $stage -Algorithm SHA256).Hash -ne $expected) { throw '暂存包校验失败。' }
  if (@(Get-Process -Name TrashVoid -ErrorAction SilentlyContinue).Count) { throw 'TV 已启动，停止替换。' }
  if ((Get-FileHash -LiteralPath $installed -Algorithm SHA256).Hash -ne $old) { throw '安装文件已被其他操作更新，停止替换。' }
  [IO.File]::Replace($stage, $installed, $backup)
  if ((Get-FileHash -LiteralPath $backup -Algorithm SHA256).Hash -ne $old) { throw '旧版备份校验失败，未清理任何备份。' }
  if ((Get-FileHash -LiteralPath $installed -Algorithm SHA256).Hash -ne $expected) {
    [IO.File]::Replace($backup, $installed, (Join-Path $resources "app.asar.failed-$stamp"))
    throw '新版校验失败，已恢复旧版。'
  }

  # Only our dated archive backups are version history; never prune source folders or user files.
  $obsolete = @(Get-ChildItem -LiteralPath $resources -File -Filter 'app.asar.backup-*' | Where-Object {
    $_.Name -match '^app\.asar\.backup-\d{8}-\d{6}(?:-\d{3})?$' -and $_.FullName -ne $backup
  })
  foreach ($entry in $obsolete) {
    if ((Split-Path -Parent ([IO.Path]::GetFullPath($entry.FullName))) -ne $resources -or
        ($entry.Attributes -band [IO.FileAttributes]::ReparsePoint)) { throw '备份路径验证失败，停止清理旧版。' }
  }
  foreach ($entry in $obsolete) { Remove-Item -LiteralPath $entry.FullName -Force }
  [pscustomobject]@{ Status = 'updated'; Installed = $installed; SHA256 = $expected;
    PreviousVersion = $backup; PreviousSHA256 = $old; RemovedBackups = @($obsolete.FullName) } | ConvertTo-Json -Compress
} finally {
  if ($stageCreated -and (Test-Path -LiteralPath $stage -PathType Leaf)) { Remove-Item -LiteralPath $stage -Force }
}
