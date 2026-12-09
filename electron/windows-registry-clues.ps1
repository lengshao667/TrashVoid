$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
$appPaths = 'Software\Microsoft\Windows\CurrentVersion\App Paths'
$runKeys = @('Software\Microsoft\Windows\CurrentVersion\Run', 'Software\Microsoft\Windows\CurrentVersion\RunOnce')

function Get-ClueTarget($value) {
  if ($value -isnot [string] -or $value.Length -gt 8192) { return '' }
  $text = [Environment]::ExpandEnvironmentVariables($value).Trim()
  if ($text -match '^"([a-z]:\\[^"\r\n]+?\.exe)"(?:\s|$)' -or $text -match '^([a-z]:\\[^"\r\n]+?\.exe)(?:\s|$)') { return $Matches[1] }
  return ''
}
function Add-RegistryClue($source, $basePath, $name, $value) {
  if ($script:clueRows.Count -ge 3000) { $script:cluePartial = $true; return }
  $target = Get-ClueTarget $value
  if ($target) {
    $script:clueRows.Add([PSCustomObject]@{ source = $source; key = $basePath; name = [string]$name; target = $target })
  }
}

try {
    $script:clueRows = [Collections.Generic.List[object]]::new()
    $script:cluePartial = $false
    $uninstall = 'Software\Microsoft\Windows\CurrentVersion\Uninstall'
    $services = 'SYSTEM\CurrentControlSet\Services'
    $views = if ([Environment]::Is64BitOperatingSystem) { @('Registry64', 'Registry32') } else { @('Registry32') }
    foreach ($view in $views) {
      foreach ($hive in @('CurrentUser', 'LocalMachine')) {
        try {
          $base = [Microsoft.Win32.RegistryKey]::OpenBaseKey([Enum]::Parse([Microsoft.Win32.RegistryHive], $hive), [Enum]::Parse([Microsoft.Win32.RegistryView], $view))
          $prefix = if ($hive -eq 'CurrentUser') { 'HKEY_CURRENT_USER' } else { 'HKEY_LOCAL_MACHINE' }
          try {
            $rootsToRead = @($runKeys) + @($appPaths, $uninstall)
            if ($hive -eq 'LocalMachine' -and $view -eq $views[0]) { $rootsToRead += $services }
            foreach ($rootName in $rootsToRead) {
              if ($script:clueRows.Count -ge 3000) { $script:cluePartial = $true; break }
              try {
                $parent = $base.OpenSubKey($rootName, $false)
                if ($null -eq $parent) { continue }
                try {
                  if ($rootName -in $runKeys) {
                    foreach ($name in $parent.GetValueNames()) {
                      Add-RegistryClue 'startup' ($prefix + '\' + $rootName) $name ($parent.GetValue($name))
                    }
                  } else {
                    foreach ($name in $parent.GetSubKeyNames()) {
                      if ($script:clueRows.Count -ge 3000) { $script:cluePartial = $true; break }
                      try {
                        $key = $parent.OpenSubKey($name, $false)
                        if ($null -eq $key) { $script:cluePartial = $true; continue }
                        try {
                          $full = $prefix + '\' + $rootName + '\' + $name
                          if ($view -eq 'Registry32' -and [Environment]::Is64BitOperatingSystem -and $hive -eq 'LocalMachine' -and $rootName -eq $uninstall) {
                            $full = $prefix + '\Software\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall\' + $name
                          }
                          if ($rootName -eq $uninstall) {
                            Add-RegistryClue 'uninstall' $full ($key.GetValue('DisplayName', $name)) ($key.GetValue('UninstallString'))
                          } elseif ($rootName -eq $appPaths) {
                            Add-RegistryClue 'app-path' $full $name ($key.GetValue(''))
                          } else {
                            Add-RegistryClue 'service' $full ($key.GetValue('DisplayName', $name)) ($key.GetValue('ImagePath'))
                          }
                        } finally { $key.Dispose() }
                      } catch { $script:cluePartial = $true }
                    }
                  }
                } finally { $parent.Dispose() }
              } catch { $script:cluePartial = $true }
            }
          } finally { $base.Dispose() }
        } catch { $script:cluePartial = $true }
      }
    }
    $fixedDrives = @([IO.DriveInfo]::GetDrives() | Where-Object { $_.DriveType -eq [IO.DriveType]::Fixed -and $_.IsReady } | ForEach-Object { $_.Name })
    $result = [PSCustomObject]@{ rows = $script:clueRows.ToArray(); partial = $script:cluePartial; fixedDrives = $fixedDrives }
  @{ ok = $true; result = $result } | ConvertTo-Json -Depth 5 -Compress
} catch {
  @{ ok = $false; error = 'Windows registry clues could not be read.' } | ConvertTo-Json -Compress
}
