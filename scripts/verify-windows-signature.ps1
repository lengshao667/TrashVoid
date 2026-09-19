param(
  [Parameter(Mandatory = $true, Position = 0)]
  [string]$FilePath
)

$resolved = Resolve-Path -LiteralPath $FilePath -ErrorAction Stop
$signature = Get-AuthenticodeSignature -LiteralPath $resolved.Path
if ($signature.Status -ne 'Valid' -or -not $signature.SignerCertificate) {
  Write-Error "签名无效：$($signature.Status) $($signature.StatusMessage)"
  exit 1
}

[PSCustomObject]@{
  File = $resolved.Path
  Status = $signature.Status
  Subject = $signature.SignerCertificate.Subject
  Issuer = $signature.SignerCertificate.Issuer
  NotAfter = $signature.SignerCertificate.NotAfter
  Thumbprint = $signature.SignerCertificate.Thumbprint
} | Format-List
