param([Parameter(Mandatory=$true)][string]$Directory)
$ErrorActionPreference = 'Stop'
$resolved = [IO.Path]::GetFullPath($Directory)
if (-not ([IO.Path]::GetFileName($resolved)).StartsWith('tv-startup-comparison-')) { throw 'Invalid benchmark output' }
$configFile = Join-Path $resolved 'sampler-config.json'
while (-not (Test-Path -LiteralPath $configFile)) { Start-Sleep -Milliseconds 50 }
$config = Get-Content -LiteralPath $configFile -Raw | ConvertFrom-Json
$benchmarkRootPid = [int]$config.pid
if ($benchmarkRootPid -lt 1) { throw 'Invalid process identity' }
$known = @{}; $known[$benchmarkRootPid] = $true
$peaks = @{}; $disk = @(); $errors = @(); $sampleCount = 0
while (-not (Test-Path -LiteralPath (Join-Path $resolved 'sampler-stop'))) {
  $all = @(Get-CimInstance Win32_Process)
  do {
    $added = $false
    foreach ($entry in $all) {
      if ($known.ContainsKey([int]$entry.ParentProcessId) -and -not $known.ContainsKey([int]$entry.ProcessId)) { $known[[int]$entry.ProcessId] = $true; $added = $true }
    }
  } while ($added)
  foreach ($entry in $all) {
    if (-not $known.ContainsKey([int]$entry.ProcessId)) { continue }
    $identity = [string]$entry.ProcessId + ':' + [string]$entry.CreationDate.Ticks
    $peaks[$identity] = @{ cpuMs = ([double]$entry.KernelModeTime + [double]$entry.UserModeTime) / 10000; readBytes = [double]$entry.ReadTransferCount; writeBytes = [double]$entry.WriteTransferCount }
  }
  try { $counter = Get-CimInstance Win32_PerfFormattedData_PerfDisk_PhysicalDisk -Filter "Name='_Total'"; if ($counter) { $disk += [double]$counter.DiskBytesPersec } }
  catch { if (-not $errors.Count) { $errors += $_.Exception.Message } }
  $sampleCount++; Start-Sleep -Milliseconds 250
}
$cpu = 0.0; $read = 0.0; $write = 0.0
foreach ($value in $peaks.Values) { $cpu += $value.cpuMs; $read += $value.readBytes; $write += $value.writeBytes }
@{ observedProcesses = $peaks.Count; samples = $sampleCount; cpuMs = $cpu; processReadBytesIncludingPipes = $read; processWriteBytesIncludingPipes = $write;
  wholeMachineDiskBytesPerSecond = $disk; diskCounterErrors = $errors; includesOnlyObservedDescendants = $true } | ConvertTo-Json -Depth 4 -Compress
