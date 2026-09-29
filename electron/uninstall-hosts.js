const path = require('node:path').win32
const { execFile } = require('node:child_process')
const { promisify } = require('node:util')
const { noLinks } = require('./uninstall-residue-policy')
const { readWindowsArchitecture } = require('./software-catalog')
const { planError } = require('./uninstall-diagnostics')
const run = promisify(execFile)
const normalize = value => path.normalize(value).toLowerCase()
const PACKAGES = new Set(['display.driver', 'display.nvapp', 'frameviewsdk', 'hdaudio.driver', 'display.physx', 'usbc'])
const SIGNATURE_SCRIPT = String.raw`
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
$paths = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($env:TV_UNINSTALL_VERIFY)) | ConvertFrom-Json
$results = @($paths | ForEach-Object {
  $signature = Get-AuthenticodeSignature -LiteralPath $_ -ErrorAction Stop
  $signer = if ($signature.SignerCertificate) { $signature.SignerCertificate.GetNameInfo([Security.Cryptography.X509Certificates.X509NameType]::SimpleName, $false) } else { '' }
  @{ path = $_; status = [string]$signature.Status; signer = $signer; sha256 = (Get-FileHash -LiteralPath $_ -Algorithm SHA256 -ErrorAction Stop).Hash }
})
ConvertTo-Json -InputObject $results -Compress
`
async function verifyBinaries(paths) {
  try {
    const executable = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
    const { stdout } = await run(executable, ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(SIGNATURE_SCRIPT, 'utf16le').toString('base64')], {
      windowsHide: true, encoding: 'utf8', timeout: 12000, maxBuffer: 1024 * 1024,
      env: { ...process.env, PSModulePath: path.join(path.dirname(executable), 'Modules'), TV_UNINSTALL_VERIFY: Buffer.from(JSON.stringify(paths)).toString('base64') }
    })
    const result = JSON.parse(stdout.trim().replace(/^\uFEFF/, ''))
    if (!Array.isArray(result) || result.length !== paths.length) throw Error('incomplete verification')
    return result
  } catch { throw planError('HOST_VERIFICATION_FAILED', '无法核实特殊卸载组件的数字签名，未执行卸载。请修复官方安装程序后重试。') }
}

async function planRegisteredHost(record, executable, args, { systemRoot, exists, programFiles = process.env.ProgramW6432 || process.env.ProgramFiles || 'C:\\Program Files', verify = verifyBinaries, checkPath = noLinks, architecture = readWindowsArchitecture } = {}) {
  if (!/^rundll32(?:\.exe)?$/i.test(path.basename(executable))) return null
  if (args.length !== 2 || !/^NVIDIA Corporation$/i.test(record.publisher || '') || !/^NVIDIA\b/i.test(record.name || '')) return null
  const entry = args[0].match(/^(.+\.dll),UninstallPackage$/i), packageId = args[1]
  if (!entry || !PACKAGES.has(packageId.toLowerCase())) return null
  const registryMatch = String(record.registryKey || '').match(/^HKEY_LOCAL_MACHINE\\Software\\(?:WOW6432Node\\)?Microsoft\\Windows\\CurrentVersion\\Uninstall\\\{[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}\}_(.+)$/i)
  if (!registryMatch || registryMatch[1].toLowerCase() !== packageId.toLowerCase()) throw planError('HOST_IDENTITY_MISMATCH', '特殊卸载命令与登记的组件身份不一致，未执行卸载。')
  const library = path.normalize(entry[1])
  const expectedLibrary = path.join(programFiles, 'NVIDIA Corporation', 'Installer2', 'InstallerCore', 'NVI2.DLL')
  const systemHosts = [path.join(systemRoot, 'System32', 'rundll32.exe'), path.join(systemRoot, 'SysWOW64', 'rundll32.exe')]
  if (normalize(library) !== normalize(expectedLibrary) || !systemHosts.some(target => normalize(target) === normalize(executable))) throw planError('HOST_PATH_MISMATCH', '特殊卸载组件不在可核验的官方位置，未执行卸载。')
  for (const target of [executable, library]) {
    if (!await exists(target)) throw planError('UNINSTALLER_MISSING', '特殊卸载组件缺失，未执行卸载。', target)
    if (!await checkPath(target)) throw planError('HOST_PATH_MISMATCH', '特殊卸载组件经过目录链接或路径无法核实，未执行卸载。')
  }
  const [hostArchitecture, libraryArchitecture] = await Promise.all([architecture(executable), architecture(library)])
  if (!['32 位', '64 位', 'ARM64'].includes(hostArchitecture) || hostArchitecture !== libraryArchitecture) throw planError('HOST_ARCHITECTURE_MISMATCH', '卸载宿主和官方组件的架构不匹配，未执行卸载。')
  const signatures = await verify([executable, library])
  const host = signatures.find(item => normalize(item.path) === normalize(executable)), component = signatures.find(item => normalize(item.path) === normalize(library))
  if (host?.status !== 'Valid' || !/^Microsoft (?:Windows|Corporation)$/i.test(host.signer || '') || component?.status !== 'Valid' || !/^NVIDIA Corporation$/i.test(component.signer || '') || ![host.sha256, component.sha256].every(value => /^[a-f0-9]{64}$/i.test(value || ''))) {
    throw planError('HOST_VERIFICATION_FAILED', '系统宿主或 NVIDIA 卸载组件的数字签名未通过核验，未执行卸载。')
  }
  return { kind: 'registered-host', adapter: 'nvidia', executable, library, packageId,
    args: [library + ',UninstallPackage', packageId], executableHash: host.sha256.toLowerCase(), libraryHash: component.sha256.toLowerCase() }
}
module.exports = { planRegisteredHost, verifyBinaries, SIGNATURE_SCRIPT }
