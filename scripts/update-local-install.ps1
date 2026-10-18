param(
  [Parameter(Mandatory = $true)][string]$InstalledArchive,
  [string]$CandidateArchive
)
$ErrorActionPreference = 'Stop'
# Compatibility name only: every update now uses the same verified, locked
# complete-runtime path. There is no independent archive-only replacement.
$tvArguments = @{ InstalledArchive = $InstalledArchive }
if ($CandidateArchive) { $tvArguments.CandidateArchive = $CandidateArchive }
& (Join-Path $PSScriptRoot 'update-complete-install.ps1') @tvArguments
