const path = require('node:path')
const { readFileSignature } = require('./file-signature')
const { readIdentityMetadata, safeMetadataPath } = require('./identity-metadata')

const MICROSOFT_DOCS = { domain: 'learn.microsoft.com' }
const WINDOWS_LIBRARIES = new Map([
  ['xmllite.dll', { name: 'XmlLite', documentedSymbol: 'XmlLite', searchHint: 'XML parser' }],
  ['wimgapi.dll', { name: 'Windows Imaging API', documentedSymbol: 'WIMCaptureImage', searchHint: 'WIM' }]
])
const WINDOWS_APPS = new Map([
  ['notepad.exe', ['记事本', 'notepad.exe', 'learn.microsoft.com']],
  ['calc.exe', ['计算器', 'calc.exe', 'support.microsoft.com']],
  ['charmap.exe', ['字符映射表', 'charmap.exe', 'support.microsoft.com']],
  ['magnify.exe', ['放大镜', 'screenmagnifier.exe', 'support.microsoft.com']],
  ['osk.exe', ['屏幕键盘', 'osk.exe', 'support.microsoft.com']],
  ['taskmgr.exe', ['任务管理器', 'taskmgr.exe', 'learn.microsoft.com']]
])

async function platformEvidence(target, windowsRoot = process.env.WINDIR) {
  if (!windowsRoot) return null
  const relative = path.win32.relative(windowsRoot, target).toLowerCase()
  const executable = /^system32\\([a-z0-9]+\.exe)$/.exec(relative)?.[1]
  const app = WINDOWS_APPS.get(executable)
  if (app) {
    const [name, original, domain] = app
    const signature = await readFileSignature(target, { role: 'executable' })
    const identity = signature.programIdentity
    if (signature.formatKind !== 'executable' || identity?.originalFilename?.toLowerCase() !== original ||
        identity?.publisher?.toLowerCase() !== 'microsoft corporation' || identity?.conflictingFields?.length) return null
    return { name, entry: executable, subpath: name, publicProject: { domain },
      localOwner: '系统目录和 PE 版本字段指向 Windows 的' + name + '入口',
      localFormat: signature.formatLabel, expectedFormat: 'executable' }
  }
  const library = /^(?:system32|syswow64)\\([a-z0-9]+\.dll)$/.exec(relative)?.[1]
  const definition = WINDOWS_LIBRARIES.get(library)
  if (definition) {
    const { name, documentedSymbol, searchHint } = definition
    // Restrict the additional PE read to known public Windows DLLs. Never load the DLL.
    const signature = await readFileSignature(target, { role: 'program-resource' })
    if (signature.formatKind !== 'program-resource' ||
        signature.programIdentity?.originalFilename?.toLowerCase() !== library ||
        signature.programIdentity?.publisher?.toLowerCase() !== 'microsoft corporation') return null
    return { name, entry: library, subpath: documentedSymbol, searchHint, publicProject: MICROSOFT_DOCS,
      localOwner: '系统目录、DLL 原始名称和发布者字段指向 Windows 的 ' + name + ' 组件',
      localFormat: signature.formatLabel, expectedFormat: 'program-resource' }
  }
  const moduleName = 'Microsoft.PowerShell.Archive'
  const archiveScript = 'system32\\windowspowershell\\v1.0\\modules\\microsoft.powershell.archive\\microsoft.powershell.archive.psm1'
  if (relative !== archiveScript || !await safeMetadataPath(target).catch(() => false)) return null
  const manifest = path.win32.join(path.win32.dirname(target), moduleName + '.psd1')
  const evidence = await readIdentityMetadata(manifest, buffer => {
    const text = buffer.toString(buffer[0] === 255 && buffer[1] === 254 ? 'utf16le' : 'utf8')
    return /^\s*CompanyName\s*=\s*['"]Microsoft Corporation['"]/im.test(text) &&
      /^\s*NestedModules\s*=\s*['"]Microsoft\.PowerShell\.Archive\.psm1['"]/im.test(text) &&
      /^\s*FunctionsToExport\s*=\s*@\(\s*['"]Compress-Archive['"]\s*,\s*['"]Expand-Archive['"]\s*\)/im.test(text)
  }, { maxBytes: 16 * 1024, cacheTag: 'deep-powershell-archive' })
  if (!evidence) return null
  return { name: moduleName, entry: 'Compress-Archive', subpath: 'Compress-Archive', publicProject: MICROSOFT_DOCS,
    localOwner: '模块清单将此文件列为 ' + moduleName + ' 的模块脚本',
    localFormat: 'PowerShell 模块脚本（模块清单与扩展名）', expectedFormat: 'development-source' }
}

module.exports = { platformEvidence }
