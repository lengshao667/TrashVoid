$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
$payload = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($env:TRASHVOID_RESIDUE_PAYLOAD)) | ConvertFrom-Json
$appPaths = 'Software\Microsoft\Windows\CurrentVersion\App Paths'
$runKeys = @('Software\Microsoft\Windows\CurrentVersion\Run', 'Software\Microsoft\Windows\CurrentVersion\RunOnce')

function Open-UserBase($view) {
  if ($view -notin @('Registry32', 'Registry64')) { throw 'Invalid registry view' }
  return [Microsoft.Win32.RegistryKey]::OpenBaseKey([Microsoft.Win32.RegistryHive]::CurrentUser, [Enum]::Parse([Microsoft.Win32.RegistryView], $view))
}
function Assert-Scope($item) {
  if ($item.hive -ne 'HKCU' -or $item.view -notin @('Registry32', 'Registry64')) { throw 'Invalid registry scope' }
  if ($item.kind -eq 'registry-value') {
    if ($item.key -notin $runKeys -or @($item.values).Count -ne 1 -or -not $item.values[0].name) { throw 'Invalid startup value' }
  } elseif ($item.kind -eq 'registry-key') {
    $prefix = $appPaths + '\'
    if (-not ([string]$item.key).StartsWith($prefix, [StringComparison]::OrdinalIgnoreCase)) { throw 'Invalid application path key' }
    $leaf = ([string]$item.key).Substring($prefix.Length)
    if ($leaf -notmatch '^[^\\/:*?<>|\x00\r\n]+\.exe$' -or @($item.values).Count -gt 2 -or @($item.subKeys).Count -ne 0) { throw 'Invalid application path content' }
    if (@($item.values | Where-Object { $_.name -eq '' }).Count -ne 1) { throw 'Missing application reference' }
    foreach ($value in $item.values) { if ($value.name -notin @('', 'Path')) { throw 'Unknown application value' } }
  } else { throw 'Unsupported registry item' }
  foreach ($value in $item.values) {
    if ($value.type -notin @('String', 'ExpandString') -or $value.value -isnot [string] -or $value.value.Length -gt 8192 -or $value.name -match '[\x00\r\n]') { throw 'Unsupported registry value' }
  }
}
function Read-Snapshot($base, $item) {
  $key = $base.OpenSubKey([string]$item.key, $false)
  if ($null -eq $key) { return $null }
  try {
    $names = @($key.GetValueNames() | Sort-Object)
    if ($item.kind -eq 'registry-value') {
      if ($item.values[0].name -notin $names) { return $null }
      $names = @([string]$item.values[0].name)
    }
    $values = @($names | ForEach-Object {
      [PSCustomObject]@{ name = [string]$_; type = [string]$key.GetValueKind($_); value = $key.GetValue($_, $null, [Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames) }
    })
    $subKeys = @()
    if ($item.kind -eq 'registry-key') { $subKeys = @($key.GetSubKeyNames() | Sort-Object) }
    [PSCustomObject]@{ kind = $item.kind; hive = 'HKCU'; view = $item.view; key = $item.key; values = $values; subKeys = $subKeys }
  } finally { $key.Dispose() }
}
function Same-Snapshot($left, $right) {
  if ($null -eq $left -or $left.kind -ne $right.kind -or $left.key -ne $right.key -or @($left.subKeys).Count -ne @($right.subKeys).Count -or @($left.values).Count -ne @($right.values).Count) { return $false }
  foreach ($value in $right.values) {
    $match = @($left.values | Where-Object { $_.name -ceq $value.name })
    if ($match.Count -ne 1 -or $match[0].type -cne $value.type -or $match[0].value -cne $value.value) { return $false }
  }
  return $true
}
function References-Root($text) {
  $expanded = [Environment]::ExpandEnvironmentVariables([string]$text)
  return $expanded.IndexOf(([string]$payload.root).TrimEnd('\') + '\', [StringComparison]::OrdinalIgnoreCase) -ge 0
}

try {
  $result = $null
  if ($payload.action -eq 'references') {
    $items = @(); $complete = $true
    try {
      Get-CimInstance Win32_Process -ErrorAction Stop | ForEach-Object {
        if ($_.ProcessId -gt 4 -and -not $_.ExecutablePath -and -not $_.CommandLine) { $complete = $false }
        if (References-Root ($_.ExecutablePath + ' ' + $_.CommandLine)) { $items += [PSCustomObject]@{ kind = 'process'; name = [string]$_.Name } }
      }
    } catch { $complete = $false }
    try { Get-CimInstance Win32_Service -ErrorAction Stop | ForEach-Object { if (References-Root $_.PathName) { $items += [PSCustomObject]@{ kind = 'service'; name = [string]$_.Name } } } } catch { $complete = $false }
    try {
      Get-ScheduledTask -ErrorAction Stop | ForEach-Object {
        $task = $_
        foreach ($action in $task.Actions) {
          if (References-Root ($action.Execute + ' ' + $action.Arguments)) { $items += [PSCustomObject]@{ kind = 'task'; name = [string]$task.TaskName } }
        }
      }
    } catch { $complete = $false }
    $result = [PSCustomObject]@{ complete = $complete; items = $items }
  } elseif ($payload.action -eq 'owners') {
    $items = @()
    $sources = @(
      @{ hive = [Microsoft.Win32.RegistryHive]::CurrentUser; prefix = 'HKEY_CURRENT_USER'; key = 'Software\Microsoft\Windows\CurrentVersion\Uninstall' },
      @{ hive = [Microsoft.Win32.RegistryHive]::CurrentUser; prefix = 'HKEY_CURRENT_USER'; key = 'Software\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall' },
      @{ hive = [Microsoft.Win32.RegistryHive]::LocalMachine; prefix = 'HKEY_LOCAL_MACHINE'; key = 'Software\Microsoft\Windows\CurrentVersion\Uninstall' },
      @{ hive = [Microsoft.Win32.RegistryHive]::LocalMachine; prefix = 'HKEY_LOCAL_MACHINE'; key = 'Software\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall' }
    )
    $view = if ([Environment]::Is64BitOperatingSystem) { [Microsoft.Win32.RegistryView]::Registry64 } else { [Microsoft.Win32.RegistryView]::Registry32 }
    foreach ($source in $sources) {
      $base = [Microsoft.Win32.RegistryKey]::OpenBaseKey($source.hive, $view)
      try {
        $parent = $base.OpenSubKey($source.key, $false)
        if ($null -eq $parent) { continue }
        try {
          foreach ($name in $parent.GetSubKeyNames()) {
            $key = $parent.OpenSubKey($name, $false)
            if ($null -eq $key) { throw 'Installation changed during ownership check' }
            try {
              $items += [PSCustomObject]@{ name = [string]$key.GetValue('DisplayName', $name); registryKey = $source.prefix + '\' + $source.key + '\' + $name; installlocation = [string]$key.GetValue('InstallLocation', ''); displayicon = [string]$key.GetValue('DisplayIcon', '') }
            } finally { $key.Dispose() }
          }
        } finally { $parent.Dispose() }
      } finally { $base.Dispose() }
    }
    $result = @($items)
  } elseif ($payload.action -eq 'capture') {
    $items = @()
    $views = if ([Environment]::Is64BitOperatingSystem) { @('Registry64', 'Registry32') } else { @('Registry32') }
    foreach ($view in $views) {
      $base = Open-UserBase $view
      try {
        foreach ($keyName in $runKeys) {
          $key = $base.OpenSubKey($keyName, $false)
          if ($null -eq $key) { continue }
          try { $names = @($key.GetValueNames()) } finally { $key.Dispose() }
          foreach ($name in $names) {
            $template = [PSCustomObject]@{ kind = 'registry-value'; view = $view; key = $keyName; values = @([PSCustomObject]@{ name = $name }) }
            $snapshot = Read-Snapshot $base $template
            if ($null -ne $snapshot) { $items += $snapshot }
          }
        }
        foreach ($name in $payload.executables) {
          if ($name -notmatch '^[^\\/:*?<>|\x00\r\n]+\.exe$') { continue }
          $template = [PSCustomObject]@{ kind = 'registry-key'; view = $view; key = $appPaths + '\' + $name }
          $snapshot = Read-Snapshot $base $template
          if ($null -ne $snapshot) { $items += $snapshot }
        }
      } finally { $base.Dispose() }
    }
    $result = @($items)
  } elseif ($payload.action -in @('read', 'remove', 'restore')) {
    $item = $payload.snapshot
    Assert-Scope $item
    $base = Open-UserBase $item.view
    try {
      $current = Read-Snapshot $base $item
      if ($payload.action -eq 'read') { $result = $current }
      elseif ($payload.action -eq 'remove') {
        if ($null -eq $current) { $result = @{ status = 'missing' } }
        elseif (-not (Same-Snapshot $current $item)) { $result = @{ status = 'changed' } }
        elseif ($item.kind -eq 'registry-value') {
          $key = $base.OpenSubKey($item.key, $true)
          try {
            $value = $item.values[0]
            if ($key.GetValueKind($value.name).ToString() -cne $value.type -or $key.GetValue($value.name, $null, [Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames) -cne $value.value) { $result = @{ status = 'changed' } }
            else { $key.DeleteValue($value.name, $false); $result = @{ status = 'removed' } }
          } finally { if ($null -ne $key) { $key.Dispose() } }
        } else {
          $parent = $base.OpenSubKey($appPaths, $true)
          try {
            if (-not (Same-Snapshot (Read-Snapshot $base $item) $item)) { $result = @{ status = 'changed' } }
            else { $parent.DeleteSubKey(([string]$item.key).Substring($appPaths.Length + 1), $false); $result = @{ status = 'removed' } }
          }
          finally { if ($null -ne $parent) { $parent.Dispose() } }
        }
      } else {
        if ($null -ne $current) { $result = @{ status = $(if (Same-Snapshot $current $item) { 'already-present' } else { 'conflict' }) } }
        else {
          $key = $base.CreateSubKey($item.key, $true)
          try {
            $occupied = if ($item.kind -eq 'registry-value') { $item.values[0].name -in @($key.GetValueNames()) } else { $key.ValueCount -gt 0 -or $key.SubKeyCount -gt 0 }
            if ($occupied) { $result = @{ status = 'conflict' } }
            else {
              foreach ($value in $item.values) { $key.SetValue([string]$value.name, [string]$value.value, [Enum]::Parse([Microsoft.Win32.RegistryValueKind], $value.type)) }
              $result = @{ status = 'restored' }
            }
          } finally { $key.Dispose() }
        }
      }
    } finally { $base.Dispose() }
  } else { throw 'Unsupported action' }
  @{ ok = $true; result = $result } | ConvertTo-Json -Depth 12 -Compress
} catch {
  @{ ok = $false; error = 'Windows 登记或运行引用未能读取或处理。' } | ConvertTo-Json -Compress
}
