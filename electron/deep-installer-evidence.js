const path = require('node:path')
const { execFile } = require('node:child_process')
const { promisify } = require('node:util')
const { readFileSignature } = require('./file-signature')
const run = promisify(execFile)

const products = [
  { name: 'Python', product: /^Python(?: \d+\.\d+\.\d+ \((?:32|64)-bit\))?$/i, description: /^Python \d+\.\d+\.\d+ \((?:32|64)-bit\)$/i,
    original: /^python-\d+\.\d+\.\d+(?:-(?:amd64|arm64))?\.exe$/i,
    publisher: 'Python Software Foundation', host: 'www.python.org', entry: 'signed-python-installer' },
  { name: 'Visual Studio Code', product: /^(?:Microsoft )?Visual Studio Code(?: \(User\))?$/i,
    description: /Visual Studio Code.*(?:Setup|Installer)/i,
    publisher: 'Microsoft Corporation', host: 'code.visualstudio.com', entry: 'signed-vscode-installer' }
]
const msiProducts = [
  { name: 'Node.js', product: /^Node\.js$/i, signer: 'OpenJS Foundation', manufacturers: ['Node.js Foundation', 'OpenJS Foundation'],
    host: 'nodejs.org', entry: 'signed-node-msi' },
  { name: 'PowerShell', product: /^PowerShell(?: \d+(?:\.\d+)*|-\d+(?:\.\d+)*)(?:-x64|-x86|-arm64)?$/i,
    signer: 'Microsoft Corporation', manufacturers: ['Microsoft Corporation'], host: 'learn.microsoft.com', entry: 'signed-powershell-msi' }
]

function matchProduct(identity) {
  return identity && products.find(item => item.product.test(identity.productName || '') &&
    item.description.test(identity.fileDescription || '') &&
    (!item.original || item.original.test(identity.originalFilename || '')) && identity.publisher === item.publisher)
}

async function signerOf(target, signal, msi) {
  if (process.platform !== 'win32' || !process.env.SystemRoot) return null
  const executable = path.win32.join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
  const script = String.raw`
    [Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
    $ErrorActionPreference = 'Stop'
    $ProgressPreference = 'SilentlyContinue'
    $signature = Get-AuthenticodeSignature -LiteralPath $env:TV_INSTALLER_SIGNATURE_TARGET -ErrorAction Stop
    if ($signature.Status -eq 'Valid' -and $signature.SignerCertificate) {
      $signer = $signature.SignerCertificate.GetNameInfo([System.Security.Cryptography.X509Certificates.X509NameType]::SimpleName, $false)
      if ($env:TV_INSTALLER_READ_MSI -eq '1') {
        $installer = New-Object -ComObject WindowsInstaller.Installer -ErrorAction Stop
        $db = $installer.GetType().InvokeMember('OpenDatabase', 'InvokeMethod', $null, $installer, @($env:TV_INSTALLER_SIGNATURE_TARGET, 0))
        $values = @{}
        $q = [char]96
        foreach ($property in @('ProductName', 'ProductVersion', 'Manufacturer')) {
          $sql = "SELECT {0}Value{0} FROM {0}Property{0} WHERE {0}Property{0} = '{1}'" -f $q, $property
          $view = $db.GetType().InvokeMember('OpenView', 'InvokeMethod', $null, $db, @($sql))
          $null = $view.GetType().InvokeMember('Execute', 'InvokeMethod', $null, $view, $null)
          $record = $view.GetType().InvokeMember('Fetch', 'InvokeMethod', $null, $view, $null)
          if ($record) { $values[$property] = $record.GetType().InvokeMember('StringData', 'GetProperty', $null, $record, @(1)) }
          $null = $view.GetType().InvokeMember('Close', 'InvokeMethod', $null, $view, $null)
        }
        @{ signer = $signer; productName = $values.ProductName; publisher = $values.Manufacturer
           version = $values.ProductVersion } | ConvertTo-Json -Compress
      } else {
        $version = (Get-Item -LiteralPath $env:TV_INSTALLER_SIGNATURE_TARGET -ErrorAction Stop).VersionInfo
        @{ signer = $signer; productName = $version.ProductName; fileDescription = $version.FileDescription
           publisher = $version.CompanyName; originalFilename = $version.OriginalFilename } | ConvertTo-Json -Compress
      }
    }
  `
  const { stdout } = await run(executable,
    ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')],
    { env: { ...process.env, TV_INSTALLER_SIGNATURE_TARGET: target, TV_INSTALLER_READ_MSI: msi ? '1' : '0',
      PSModulePath: path.win32.join(path.win32.dirname(executable), 'Modules') },
    windowsHide: true, timeout: 7000, maxBuffer: 8192, signal })
  return stdout.trim() ? JSON.parse(stdout) : null
}

async function installerEvidence(target, features, { signal, signatureOf = readFileSignature, readSigner = signerOf } = {}) {
  const msi = /\.msi$/i.test(target) && features.verifiedFormat === 'Windows Installer 安装包（MSI）'
  if (!msi && (!/\.exe$/i.test(target) || !(features.kind === 'installer' || features.formatKind === 'executable'))) return null
  const signature = await signatureOf(target, { role: 'executable' })
  if (msi) {
    if (signature.formatKind !== 'installer' || signature.formatLabel !== features.verifiedFormat) return null
    const signed = await readSigner(target, signal, true).catch(() => null)
    if (!signed || typeof signed.signer !== 'string' || !signed.signer ||
        !/^\d+(?:\.\d+){1,3}$/.test(signed.version || '') ||
        typeof signed.productName !== 'string' || !/^[\p{L}\p{N} ._()+®-]{1,100}$/u.test(signed.productName) ||
        typeof signed.publisher !== 'string' || !signed.publisher || signed.publisher.length > 100) return null
    const expected = msiProducts.find(item => item.product.test(signed.productName) &&
      item.signer === signed.signer && item.manufacturers.includes(signed.publisher))
    if (!expected && signed.signer.toLowerCase() !== signed.publisher.toLowerCase()) return null
    return {
      name: expected?.name || signed.productName, entry: expected?.entry,
      subpath: expected?.name, publicProject: expected ? { domain: expected.host } : null,
      localOwner: '有效数字签名的签名者为 ' + signed.signer + '，MSI 产品清单声明为 ' + signed.productName + ' ' + signed.version +
        (signed.signer.toLowerCase() !== signed.publisher.toLowerCase() ? '，清单厂商为 ' + signed.publisher : ''),
      localFormat: signature.formatLabel, expectedFormat: 'installer'
    }
  }
  if (signature.formatKind !== 'executable' || signature.programIdentity?.conflictingFields?.length) return null
  if (signature.programIdentity && !matchProduct(signature.programIdentity)) return null
  if (!signature.programIdentity && features.kind !== 'installer' && !/setup|install|^python-\d/i.test(path.basename(target))) return null
  const signed = await readSigner(target, signal).catch(() => null)
  if (!signed) return null
  const identity = signature.programIdentity || signed
  const expected = matchProduct(identity)
  if (!expected || signed.signer !== expected.publisher) return null
  const version = /\b\d+\.\d+\.\d+\b/.exec(identity.fileDescription)?.[0]
  return {
    name: expected.name, entry: expected.entry, subpath: expected.name, publicProject: { domain: expected.host },
    localOwner: '有效数字签名的签名者为 ' + signed.signer + '，安装器的产品字段指向 ' + expected.name + (version ? ' ' + version : ''),
    localFormat: signature.formatLabel, expectedFormat: 'executable'
  }
}

module.exports = { installerEvidence }
