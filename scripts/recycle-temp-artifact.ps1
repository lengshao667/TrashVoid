param([Parameter(Mandatory=$true)][string]$Record, [switch]$NoPrompt)
$ErrorActionPreference = 'Stop'
if (-not [IO.Path]::IsPathRooted($Record)) { throw 'Record path must be absolute' }
function Assert-Plain([string]$target) {
  $current = [IO.Path]::GetFullPath($target)
  while ($current) {
    if ([IO.File]::GetAttributes($current) -band [IO.FileAttributes]::ReparsePoint) { throw 'Linked path retained' }
    $current = [IO.Path]::GetDirectoryName($current)
  }
}
Assert-Plain $Record
$value = Get-Content -LiteralPath $Record -Raw | ConvertFrom-Json
$target = [IO.Path]::GetFullPath($value.output)
$expected = Join-Path $value.parent ('trashvoid-release-check-' + $value.id)
if ($value.kind -ne 'TV-temp-artifact-v1' -or $target -cne $expected -or $value.status -notin @('passed','failed') -or -not $value.completedAt -or -not $value.entries) { throw 'Unowned or unfinished output retained' }
Assert-Plain $target
if (Get-Process -Id $value.ownerPid -ErrorAction SilentlyContinue) { throw 'Owner still running' }
# A child left behind by a failed test can outlive its owner. Failure to query processes stops recycling.
$references = @(Get-CimInstance Win32_Process | Where-Object { ($_.ExecutablePath -and $_.ExecutablePath.IndexOf($target, [StringComparison]::OrdinalIgnoreCase) -ge 0) -or ($_.CommandLine -and $_.CommandLine.IndexOf($target, [StringComparison]::OrdinalIgnoreCase) -ge 0) })
if ($references.Count) { throw 'A process still references this output' }
$actual = @(Get-ChildItem -LiteralPath $target -Recurse -Force)
if ($actual.Count -ne ($value.entries.Count - 1)) { throw 'Unexpected contents retained' }
$handles = [Collections.Generic.List[IO.FileStream]]::new()
$expectedPaths = [Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
try {
  foreach ($row in $value.entries) {
    $file = if ($row.path) { Join-Path $target $row.path } else { $target }
    $full = [IO.Path]::GetFullPath($file)
    if ($full -cne $target -and -not $full.StartsWith($target + '\', [StringComparison]::OrdinalIgnoreCase)) { throw 'Path escaped output' }
    if (-not $expectedPaths.Add($full)) { throw 'Duplicate registered path' }
    Assert-Plain $full
    $item = Get-Item -LiteralPath $full -Force
    if ($item.PSIsContainer -ne $row.directory) { throw 'File type changed' }
    if ($NoPrompt -and -not [TrashVoidBatchRecycle]::CanOpenForDelete($full, [bool]$row.directory)) { throw 'Cannot remove an item without prompting; directory retained' }
    $birth = ([bigint]$item.CreationTimeUtc.Ticks - 621355968000000000) * 100
    if ($birth.ToString() -cne ($row.identity -split ':')[-1]) { throw 'File identity changed' }
    if (-not $row.directory) {
      $handle = [IO.File]::Open($full, [IO.FileMode]::Open, [IO.FileAccess]::Read, [IO.FileShare]::Delete)
      $handles.Add($handle)
      $sha = [Security.Cryptography.SHA256]::Create()
      try { $hash = [BitConverter]::ToString($sha.ComputeHash($handle)).Replace('-','').ToLowerInvariant() } finally { $sha.Dispose() }
      if ($handle.Length -ne $row.bytes -or $hash -cne $row.sha256) { throw 'File changed' }
    }
  }
  $current = @(Get-ChildItem -LiteralPath $target -Recurse -Force)
  if ($current.Count -ne ($expectedPaths.Count - 1) -or @($current | Where-Object { -not $expectedPaths.Contains($_.FullName) }).Count) {
    throw 'Directory changed during verification'
  }
  Assert-Plain $target
  # Shell recycling needs to open the files itself. Release verification handles only
  # after the complete check; a busy file still causes recycling to fail safely.
  foreach ($handle in $handles) { $handle.Dispose() }
  $handles.Clear()
  if ($NoPrompt) {
    if ([TrashVoidBatchRecycle]::RecycleVerifiedDirectory($target) -ne 'recycled') { throw 'Windows did not confirm directory recycling' }
  } else {
    Add-Type -AssemblyName Microsoft.VisualBasic
    [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteDirectory($target, [Microsoft.VisualBasic.FileIO.UIOption]::OnlyErrorDialogs, [Microsoft.VisualBasic.FileIO.RecycleOption]::SendToRecycleBin, [Microsoft.VisualBasic.FileIO.UICancelOption]::ThrowException)
  }
} finally { foreach ($handle in $handles) { $handle.Dispose() } }
