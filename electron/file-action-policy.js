const path = require('node:path').win32
const { explainFile } = require('./file-explainer')
const { isSystemContentPath, isWindowsDirectoryPath } = require('./system-content')
const { isPreparedIgnoredExclusions } = require('./file-operation-guard')
const PRESERVED_KINDS = new Set(['system-data', 'security-data', 'account-data', 'chat-data', 'cloud-data', 'remote-data',
  'game-save', 'software-config', 'software-plugin', 'development-dependency', 'database', 'program-resource',
  'license-data', 'executable', 'unknown', 'design-project', 'personal-data', 'mail-data', 'ai-model', 'medical-data', 'development-data', 'virtual-disk'])
const MANAGED_AREA = /^[a-z]:\\(?:windowsapps|program files(?: \(x86\))?|programdata)(?:\\|$)|^[a-z]:\\users\\[^\\]+\\appdata(?:\\|$)|\\steamapps(?:\\|$)/i
const CACHE_KINDS = new Set(['shader-cache', 'browser-cache', 'browser-code-cache', 'browser-gpu-cache', 'thumbnail-cache', 'application-cache', 'windows-update-cache', 'temporary-file', 'temporary-directory-item'])
const PERSONAL_KINDS = new Set(['security-data', 'account-data', 'chat-data', 'cloud-data', 'remote-data', 'game-save', 'license-data', 'design-project', 'personal-data', 'mail-data', 'ai-model', 'medical-data', 'development-data', 'virtual-disk'])
const PROGRAM_EXTENSIONS = /\.(?:exe|dll|sys|lnk|url|node|pyd|msi|msp|msix|appx|msixbundle|appxbundle)$/i
const normalize = value => path.normalize(String(value || '')).replace(/\\+$/, '').toLowerCase()
const inside = (target, root) => Boolean(root) && (normalize(target) === normalize(root) || normalize(target).startsWith(normalize(root) + '\\'))
const ignoredIndexes = new WeakMap()
const appsIndexes = new WeakMap()
function isOwnedByApp(target, apps) {
  if (!Array.isArray(apps) || !apps.length || !target) return false
  let keys = appsIndexes.get(apps)
  if (!keys && Object.isFrozen(apps)) {
    keys = new Set()
    for (const app of apps) {
      if (!app) continue
      for (const root of applicationRoots(app)) {
        const norm = normalize(root)
        if (norm) keys.add(norm)
      }
    }
    appsIndexes.set(apps, keys)
  }
  if (!keys) return apps.some(app => applicationRoots(app).some(root => inside(target, root)))
  if (!keys.size) return false
  const value = normalize(target)
  if (keys.has(value)) return true
  for (let position = value.indexOf('\\'); position !== -1; position = value.indexOf('\\', position + 1)) {
    if (keys.has(value.slice(0, position))) return true
  }
  return false
}
function isExcluded(target, exclusions) {
  if (!isPreparedIgnoredExclusions(exclusions)) return exclusions.some(rule => inside(target, rule.path))
  if (!ignoredIndexes.has(exclusions)) {
    const malformed = exclusions.some(rule => rule == null)
    ignoredIndexes.set(exclusions, malformed ? null : new Set(exclusions.filter(rule => rule.path).map(rule => normalize(rule.path))))
  }
  const keys = ignoredIndexes.get(exclusions)
  if (!keys) return exclusions.some(rule => inside(target, rule.path))
  const value = normalize(target)
  if (keys.has(value)) return true
  for (let position = value.indexOf('\\'); position !== -1; position = value.indexOf('\\', position + 1)) {
    if (keys.has(value.slice(0, position))) return true
  }
  return false
}
function applicationRoots(app) {
  return [app.location, app.installLocation, app.sizePath, app.executablePath, app.path, app.iconPath, ...(Array.isArray(app.canonicalActionRoots) ? app.canonicalActionRoots : [])]
    .filter(value => typeof value === 'string' && /^[a-z]:\\/i.test(value))
    .map(value => /\.(?:exe|com|bat|cmd|lnk|ico|dll)(?:,-?\d+)?$/i.test(value) ? path.dirname(value) : value)
}
function independentInstaller(item, kind) {
  const target = normalize(item.path)
  return kind === 'installer' && /\.(?:exe|msi|msix|appx|msixbundle|appxbundle)$/i.test(target) &&
    (/^[a-z]:\\downloads?\\/i.test(target) || /\\users\\[^\\]+\\(?:downloads?|desktop)\\/i.test(target) || /\\(?:下载|桌面)\\/u.test(target)) &&
    !/\\(?:appdata|programdata|windowsapps|package cache|packages|installer|temp|tmp)\\/i.test(target)
}
function fileActionPolicy(item, { apps = null, exclusions = null } = {}) {
  const explanation = explainFile({ path: item?.path, type: 'file' })
  // A freshly identified protected role must win over an older scan's generic format label.
  const freshProtection = explanation.preserve === true || (explanation.kind !== 'unknown' && PRESERVED_KINDS.has(explanation.kind))
  const kind = freshProtection ? explanation.kind : item?.roleKind || item?.explanationKind || explanation.kind
  const owned = isOwnedByApp(item?.path, apps)
  const managed = MANAGED_AREA.test(normalize(item?.path)) ||
    [process.env.LOCALAPPDATA, process.env.APPDATA, process.env.ProgramFiles, process.env['ProgramFiles(x86)'], process.env.PROGRAMDATA].some(root => inside(item?.path, root))
  let contentKind = 'ordinary', contentLabel = '普通文件', actionLabel = '待确认'
  let reason = '当前还不能确认此文件可直接删除，请先核对用途。'
  if (isSystemContentPath(item?.path) || (kind === 'system-data' && explanation.kind === 'system-data')) {
    contentKind = 'system'; contentLabel = '系统内容'; actionLabel = '系统保护'
    reason = '不要直接删除；请通过 Windows 的设置或自带工具处理。'
  } else if (CACHE_KINDS.has(kind)) {
    contentKind = 'cache'; contentLabel = kind === 'shader-cache' ? '显卡缓存' : '应用缓存'; actionLabel = '缓存管理'
    reason = explanation.result || '缓存需要通过所属应用或日常清理规则处理。'
  } else if (kind === 'update-package' || (kind === 'installer' && managed)) {
    contentKind = 'application'; contentLabel = '应用更新/安装包'; actionLabel = '检查更新'
    reason = '先确认安装或更新已经完成；需要处理时请通过所属应用管理。'
  } else if (kind === 'archive' && explanation.preserve && explanation.owner) {
    contentKind = 'application'; contentLabel = '应用安装包'; actionLabel = '检查安装任务'
    reason = explanation.result || '先确认应用安装已完成，不把安装过程中的下载包当普通缓存。'
  } else if (['software-plugin', 'development-dependency', 'program-resource', 'executable', 'software-config', 'database'].includes(kind)) {
    contentKind = 'application'
    contentLabel = ({ 'software-plugin': '应用插件', 'development-dependency': '开发依赖', 'software-config': '应用配置', database: '数据库' })[kind] || '应用组件'
    actionLabel = kind === 'software-plugin' ? '插件管理' : '应用管理'
    reason = explanation.result || '这是应用使用的组件或数据，请通过所属应用管理。'
  } else if (PERSONAL_KINDS.has(kind)) {
    contentKind = 'data'; contentLabel = kind === 'virtual-disk' ? '虚拟机数据' : explanation.owner === 'Android Emulator' ? '模拟器数据' : '个人/应用数据'; actionLabel = '确认数据'
    reason = explanation.result || '可能包含个人资料、账号、项目或存档，请先确认用途和备份。'
  } else if (owned || managed) {
    contentKind = 'application'; contentLabel = '应用目录文件'; actionLabel = '应用管理'
    reason = '此文件位于应用使用的目录，请先确认所属应用及用途，通过应用管理处理。'
  } else if (kind === 'installer' || PROGRAM_EXTENSIONS.test(normalize(item?.path))) {
    // 程序和安装文件由所属应用安装与卸载，不能因为“不像系统内容”就被当成普通文件。
    contentKind = 'application'
    contentLabel = kind === 'installer' ? '安装包或更新文件' : '程序文件'
    actionLabel = '应用管理'
  } else if (kind === 'unknown' || isWindowsDirectoryPath(item?.path)) {
    contentKind = 'unknown'; contentLabel = '用途待确认'; actionLabel = '先识别用途'
    reason = isWindowsDirectoryPath(item?.path)
      ? '位于 Windows 目录但尚未确定归属，路径本身不能证明是系统组件；请先核实所属应用。'
      : '具体用途尚未确认，请先识别或查看来源，再决定如何处理。'
  }
  const metadata = { contentKind, contentLabel, actionLabel, explanationKind: kind, ...(explanation.cleanupRoute === 'daily' ? { managementAction: 'daily-cleanup' } : {}) }
  const blocked = (message = reason, overrides = {}) => ({ canDelete: false, reason: message, ...metadata, ...overrides })
  if (!item?.path || !/^[a-z]:\\/i.test(item.path) || item.kind === 'folder' || item.itemType === 'app') return blocked('文件夹或应用请通过对应管理入口处理。')
  if (!Number.isFinite(item.bytes) || item.bytes < 0 || !Number.isFinite(item.mtimeMs)) return blocked('文件快照不完整，请重新检查。')
  if (!Array.isArray(apps) || !Array.isArray(exclusions)) return blocked('应用归属或忽略清单未能完整核实，暂不提供删除。')
  if (isExcluded(item.path, exclusions)) return blocked('此文件已在忽略清单中。', { actionLabel: '已忽略', managementAction: null })
  if (freshProtection || contentKind === 'system' || managed || isWindowsDirectoryPath(item.path) || item.risk === 'forbidden' || item.preserve === true) return blocked()
  if (owned) return blocked('此位置仍被已安装应用使用，请通过应用管理处理。')
  const installer = independentInstaller(item, kind)
  if (PRESERVED_KINDS.has(kind) || (PRESERVED_KINDS.has(item.formatKind) && !(installer && item.formatKind === 'executable'))) return blocked()
  if (PROGRAM_EXTENSIONS.test(item.path) && !installer) return blocked('程序或受管理的安装文件不应直接删除。')
  return { ...metadata, canDelete: true, actionLabel: '移入回收站', reason: '确认不再需要后可移入回收站。', independentInstaller: installer }
}
module.exports = { fileActionPolicy, PRESERVED_KINDS, independentInstaller, applicationRoots }
