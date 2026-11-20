param([int]$Count = 20000, [ValidateRange(1, 2)][int]$LogicalProcessors = 2, [switch]$ConcurrencyMatrix)
$ErrorActionPreference = 'Stop'
if ($Count -lt 1000 -or $Count -gt 30000 -or $Count % 20 -ne 0) { throw 'Invalid isolated sample count.' }
$parent = (Resolve-Path -LiteralPath 'D:\').Path
$base = Join-Path $parent ('tv-affinity-lab-' + [guid]::NewGuid().ToString('N'))
$created = New-Item -ItemType Directory -Path $base -ErrorAction Stop
$resolved = (Resolve-Path -LiteralPath $created.FullName).Path
if ($resolved -ne $base -or -not $resolved.StartsWith((Join-Path $parent 'tv-affinity-lab-'), [StringComparison]::OrdinalIgnoreCase)) { throw 'Unexpected benchmark directory.' }
$process = $null
try {
  $allowed = [long](Get-Process -Id $PID).ProcessorAffinity
  $bits = @(0..62 | Where-Object { ($allowed -band ([long]1 -shl $_)) -ne 0 } | Select-Object -First $LogicalProcessors)
  if ($bits.Count -ne $LogicalProcessors) { throw 'Requested logical processors are not available.' }
  $mask = [long]0
  foreach ($bit in $bits) { $mask = $mask -bor ([long]1 -shl $bit) }
  $script = Join-Path $PSScriptRoot 'benchmark-native-prewarm.cjs'
  $node = (Get-Command node.exe -ErrorAction Stop).Source
  $stdout = Join-Path $base 'output.json'
  $stderr = Join-Path $base 'error.log'
  $gate = Join-Path $base 'affinity-ready'
  $env:TV_BENCH_AFFINITY_GATE = $gate
  $arguments = @('"' + $script + '"', "$Count", '"' + $base + '"')
  if ($ConcurrencyMatrix) { $arguments += 'matrix' }
  $process = Start-Process -FilePath $node -ArgumentList $arguments -WorkingDirectory (Split-Path $PSScriptRoot -Parent) -WindowStyle Hidden -PassThru -RedirectStandardOutput $stdout -RedirectStandardError $stderr
  $process.ProcessorAffinity = [IntPtr]$mask
  if ([long]$process.ProcessorAffinity -ne $mask) { throw 'Could not verify the benchmark process affinity.' }
  [IO.File]::WriteAllText($gate, 'ready')
  $process.WaitForExit()
  if ($process.ExitCode -ne 0) { throw (Get-Content -LiteralPath $stderr -Raw) }
  $result = Get-Content -LiteralPath $stdout -Raw | ConvertFrom-Json
  if (-not $result.passed -or $result.files -ne ($Count + 1)) { throw 'Benchmark verification failed.' }
  [pscustomobject]@{ logicalProcessors = $LogicalProcessors; affinityMask = $mask; affinityVerifiedBeforeScan = $true; benchmark = $result } | ConvertTo-Json -Depth 10 -Compress
} finally {
  if ($process -and -not $process.HasExited) { $process.Kill(); $process.WaitForExit() }
  if (Test-Path -LiteralPath $base) {
    $finalPath = (Resolve-Path -LiteralPath $base).Path
    if ($finalPath -ne $resolved -or -not $finalPath.StartsWith((Join-Path $parent 'tv-affinity-lab-'), [StringComparison]::OrdinalIgnoreCase)) { throw 'Refusing to remove unexpected benchmark path.' }
    Remove-Item -LiteralPath $finalPath -Recurse -Force
  }
}
