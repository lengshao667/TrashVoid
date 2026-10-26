param([Parameter(Mandatory=$true)][ValidateSet('restrict','restore')][string]$Action, [Parameter(Mandatory=$true)][string]$Case)
$ErrorActionPreference = 'Stop'
$tvApproved = 'D:\Download\2026-10-22\hibit-18-52-8-7-35\outputs\permission-channel-e2e-8559b7e90450441d8d20ba450abf2c19'
$tvCase = [IO.Path]::GetFullPath($Case).TrimEnd('\')
if (-not $tvCase.StartsWith($tvApproved + '\', [StringComparison]::OrdinalIgnoreCase) -or [IO.Path]::GetDirectoryName($tvCase) -ne $tvApproved -or [IO.Path]::GetFileName($tvCase) -notmatch '^case-(accept|refuse|cancel|launch-failure)-[a-zA-Z0-9]+$') { throw 'Case outside approved isolated directory' }
function Assert-OwnPath([string]$Target) {
  $tvResolved = [IO.Path]::GetFullPath($Target)
  if (-not $tvResolved.StartsWith($tvCase + '\', [StringComparison]::OrdinalIgnoreCase)) { throw 'ACL target outside own case' }
  $tvCursor = $tvResolved
  while ($tvCursor) {
    if ([IO.File]::GetAttributes($tvCursor) -band [IO.FileAttributes]::ReparsePoint) { throw 'Linked test target refused' }
    $tvParent = [IO.Path]::GetDirectoryName($tvCursor)
    if ($tvParent -eq $tvCursor) { break }; $tvCursor = $tvParent
  }
}
$tvBackup = Join-Path $tvCase 'acl-backup.json'
if ($Action -eq 'restrict') {
  if ([IO.File]::Exists($tvBackup)) { throw 'Existing ACL backup preserved; restore it first' }
  $tvPaths = @('data\denied', 'data\denied\own.tmp', 'data\denied\blocked', 'data\denied\blocked\private.tmp')
  $tvRows = @(foreach ($tvRelative in $tvPaths) {
    $tvTarget = Join-Path $tvCase $tvRelative; Assert-OwnPath $tvTarget
    $tvDirectory = [IO.Directory]::Exists($tvTarget)
    $tvAcl = if ($tvDirectory) { [IO.Directory]::GetAccessControl($tvTarget) } else { [IO.File]::GetAccessControl($tvTarget) }
    @{ path=$tvRelative; directory=$tvDirectory; sddl=$tvAcl.GetSecurityDescriptorSddlForm([Security.AccessControl.AccessControlSections]::All) }
  })
  [IO.File]::WriteAllText($tvBackup, (@{kind='TV-isolated-permission-acl-v1'; root=$tvCase; entries=$tvRows} | ConvertTo-Json -Depth 6))
  $tvUser = [Security.Principal.WindowsIdentity]::GetCurrent().User
  foreach ($tvRow in ($tvRows | Sort-Object { $_.path.Length } -Descending)) {
    $tvTarget = Join-Path $tvCase $tvRow.path; Assert-OwnPath $tvTarget
    $tvAcl = if ($tvRow.directory) { New-Object Security.AccessControl.DirectorySecurity } else { New-Object Security.AccessControl.FileSecurity }
    $tvAcl.SetAccessRuleProtection($true, $false)
    $tvAllow = [Security.AccessControl.AccessControlType]::Allow
    $tvAcl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($tvUser, [Security.AccessControl.FileSystemRights]::ReadAttributes, $tvAllow))
    foreach ($tvSidText in @('S-1-5-18', 'S-1-5-32-544')) {
      if ($tvRow.path -like '*\blocked*' -and $tvSidText -eq 'S-1-5-32-544') { continue }
      $tvAcl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new([Security.Principal.SecurityIdentifier]::new($tvSidText), [Security.AccessControl.FileSystemRights]::FullControl, $tvAllow))
    }
    if ($tvRow.directory) { [IO.Directory]::SetAccessControl($tvTarget, $tvAcl) } else { [IO.File]::SetAccessControl($tvTarget, $tvAcl) }
  }
} else {
  $tvSaved = [IO.File]::ReadAllText($tvBackup) | ConvertFrom-Json
  if ($tvSaved.kind -ne 'TV-isolated-permission-acl-v1' -or $tvSaved.root -ne $tvCase) { throw 'Invalid ACL backup' }
  foreach ($tvRow in ($tvSaved.entries | Sort-Object { $_.path.Length })) {
    $tvTarget = Join-Path $tvCase $tvRow.path; Assert-OwnPath $tvTarget
    $tvAcl = if ($tvRow.directory) { New-Object Security.AccessControl.DirectorySecurity } else { New-Object Security.AccessControl.FileSecurity }
    $tvAcl.SetSecurityDescriptorSddlForm($tvRow.sddl, [Security.AccessControl.AccessControlSections]::Access)
    if ($tvRow.directory) { [IO.Directory]::SetAccessControl($tvTarget, $tvAcl) } else { [IO.File]::SetAccessControl($tvTarget, $tvAcl) }
  }
}
Write-Output ('ACL action completed: ' + $Action + ' (own isolated samples only)')
