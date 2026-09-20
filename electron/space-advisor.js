const crypto = require('node:crypto')
const fsp = require('node:fs/promises')
const path = require('node:path')
const { explainFile } = require('./file-explainer')

const MB = 1024 ** 2
const LARGE_FILE_MIN_BYTES = 200 * MB
const PRIORITY_INSTALLER_MIN_AGE_MS = 7 * 24 * 60 * 60 * 1000
const STRONG_INSTALLER_EXTENSIONS = new Set(['.msi', '.msix', '.msixbundle', '.appx', '.appxbundle'])
const CACHE_KINDS = new Set([
  'browser-cache', 'shader-cache', 'thumbnail-cache', 'temporary-file',
  'log-file', 'trace-log', 'crash-dump', 'windows-update-cache'
])

function normalized(target) {
  return path.win32.normalize(String(target || '')).replace(/[\\/]$/, '').toLowerCase()
}

function sameOrInside(target, root) {
  const child = normalized(target)
  const parent = normalized(root)
  return Boolean(parent) && (child === parent || child.startsWith(parent + '\\'))
}

function isProtectedPath(target) {
  const value = normalized(target)
  if (!value) return true
  const root = path.win32.parse(value).root
  const protectedRoots = [
    path.win32.join(root, 'windows'),
    path.win32.join(root, 'programdata'),
    path.win32.join(root, 'system volume information'),
    path.win32.join(root, '$recycle.bin'),
    path.win32.join(root, 'recovery')
  ]
  if (protectedRoots.some(candidate => sameOrInside(value, candidate))) return true
  return /[\\/](pagefile|hiberfil|swapfile)\.sys$/i.test(value) ||
    /[\\/](bootmgr|bootnxt)$/i.test(value)
}

function isApplicationArea(target) {
  const value = normalized(target)
  const root = path.win32.parse(value).root
  return [
    path.win32.join(root, 'program files'),
    path.win32.join(root, 'program files (x86)')
  ].some(candidate => sameOrInside(value, candidate))
}

function looksLikeInstaller(target) {
  const extension = path.extname(target).toLowerCase()
  if (STRONG_INSTALLER_EXTENSIONS.has(extension)) return true
  if (extension !== '.exe') return false
  const name = path.basename(target, extension)
  return /(^|[\s._-])(setup|install(?:er)?|update(?:r)?|upgrade|patch|bootstrap|redist)([\s._-]|$)/i.test(name) ||
    /(安装包|安装程序|更新程序|升级程序|补丁)/u.test(name)
}

function isUserDownloadLocation(target) {
  const value = normalized(target)
  return /^[a-z]:\\downloads?\\/i.test(value) ||
    /\\users\\[^\\]+\\(downloads?|desktop)(\\|$)/i.test(value) ||
    /\\(下载|桌面)(\\|$)/u.test(value)
}

function isManagedPackageLocation(target) {
  return /\\(appdata|programdata|windowsapps|package cache|packages|installer|temp|tmp)(\\|$)/i.test(normalized(target))
}

function isPriorityInstaller(candidate, now) {
  if (!looksLikeInstaller(candidate.path)) return false
  if (!isUserDownloadLocation(candidate.path) || isManagedPackageLocation(candidate.path)) return false
  return candidate.mtimeMs > 0 && now - candidate.mtimeMs >= PRIORITY_INSTALLER_MIN_AGE_MS
}

function candidateId(target) {
  return 'space-' + crypto.createHash('sha256').update(normalized(target)).digest('hex').slice(0, 24)
}

function keepLargest(rows, candidate, limit) {
  if (!candidate || candidate.bytes < 0) return
  if (rows.length < limit) {
    rows.push(candidate)
    rows.sort((a, b) => a.bytes - b.bytes || a.path.localeCompare(b.path))
    return
  }
  if (candidate.bytes <= rows[0].bytes) return
  rows[0] = candidate
  rows.sort((a, b) => a.bytes - b.bytes || a.path.localeCompare(b.path))
}

function createAdviceCollector({ largeLimit = 160, installerLimit = 120, minLargeBytes = LARGE_FILE_MIN_BYTES } = {}) {
  const large = []
  const installers = []
  return {
    record(target, stat) {
      const bytes = Math.max(0, Number(stat?.size) || 0)
      const installer = looksLikeInstaller(target)
      if (bytes < minLargeBytes && !installer) return
      const candidate = {
        id: candidateId(target),
        name: path.basename(target),
        path: path.normalize(target),
        bytes,
        mtimeMs: Math.max(0, Number(stat?.mtimeMs) || 0),
        extension: path.extname(target).toLowerCase()
      }
      if (bytes >= minLargeBytes) keepLargest(large, candidate, largeLimit)
      if (installer) keepLargest(installers, candidate, installerLimit)
    },
    values() {
      const unique = new Map([...large, ...installers].map(item => [normalized(item.path), item]))
      return [...unique.values()].sort((a, b) => b.bytes - a.bytes || a.path.localeCompare(b.path))
    }
  }
}

function appRoots(app) {
  return [app.sizePath, app.installLocation, app.location, app.executablePath, app.path]
    .filter(value => typeof value === 'string' && path.win32.isAbsolute(value))
    .map(value => /\.(exe|com|bat|cmd|lnk)$/i.test(value) ? path.win32.dirname(value) : value)
}

function publicItem(item) {
  const { mtimeMs, ...visible } = item
  return visible
}

function buildSpaceAdvice({ candidates = [], apps = [], drive = '', now = Date.now() } = {}) {
  const wantedDrive = String(drive || '').slice(0, 2).toLowerCase()
  const driveApps = apps.filter(app => {
    const location = app.location || app.executablePath || app.path || app.shortcutPath || ''
    return !wantedDrive || String(location).slice(0, 2).toLowerCase() === wantedDrive
  })
  const roots = driveApps.flatMap(app => appRoots(app))
  const priority = []
  const largeFiles = []
  const forbidden = []

  for (const candidate of candidates) {
    const explanation = explainFile({ path: candidate.path, name: candidate.name, type: 'file' })
    if (CACHE_KINDS.has(explanation.kind)) continue
    const insideApp = roots.some(root => sameOrInside(candidate.path, root))
    if (insideApp) continue
    if (isProtectedPath(candidate.path) || isApplicationArea(candidate.path)) {
      forbidden.push({
        ...candidate, group: 'forbidden', itemType: 'file', subtype: 'system',
        summary: explanation.what || '这是系统或受保护位置中的内容。',
        impact: '系统和应用维护内容不能通过直接删除处理。',
        action: 'blocked', canTrash: false
      })
      continue
    }
    if (isPriorityInstaller(candidate, now)) {
      priority.push({
        ...candidate, group: 'priority', itemType: 'file', subtype: 'installer',
        summary: '这是应用安装或更新文件，删除后通常不影响已经安装的应用。',
        impact: '以后需要重新安装或离线修复时，需要重新下载。',
        action: 'trash', canTrash: true
      })
      continue
    }
    if (looksLikeInstaller(candidate.path)) {
      largeFiles.push({
        ...candidate, group: 'confirm', itemType: 'file', subtype: 'installer-review',
        summary: '这是安装或更新文件，但位置、时间或应用归属不足以确认可以优先清理。',
        impact: '确认相关安装、修复或更新已经完成，并且以后不需要离线重装时再删除。',
        action: 'trash-after-confirm', canTrash: true
      })
      continue
    }
    if (candidate.bytes >= LARGE_FILE_MIN_BYTES) {
      largeFiles.push({
        ...candidate, group: 'confirm', itemType: 'file', subtype: 'large-file',
        summary: explanation.what || '这是占用空间较大的普通文件。',
        impact: explanation.result || '只有确认不再需要时才应删除。',
        action: 'trash-after-confirm', canTrash: true
      })
    }
  }

  const normalApps = []
  for (const app of driveApps) {
    const location = app.location || app.executablePath || app.path || app.shortcutPath || ''
    const bytes = app.bytes != null ? Number(app.bytes) : (Number(app.sizeMb) || 0) * MB
    const systemApp = app.systemComponent || (location && isProtectedPath(location))
    const item = {
      id: app.id || candidateId('app:' + location + ':' + app.name),
      name: app.name || '未命名应用',
      path: location,
      bytes: Number.isFinite(bytes) ? bytes : null,
      group: systemApp ? 'forbidden' : 'confirm',
      itemType: 'app',
      subtype: systemApp ? 'system-app' : 'application',
      summary: app.purposeSummary || app.plainSummary || app.what || '这是已安装应用。',
      impact: systemApp
        ? '这是系统组件，不能直接删除或卸载。'
        : 'TrashVoid 无法判断你是否仍在使用；确认不用后请通过系统或游戏平台卸载。',
      action: systemApp ? 'blocked' : 'uninstall',
      canTrash: false,
      sizePartial: app.sizePartial === true,
      sizeScope: app.sizeScope || ''
    }
    if (item.group === 'forbidden') forbidden.push(item)
    else normalApps.push(item)
  }

  priority.sort((a, b) => b.bytes - a.bytes || a.name.localeCompare(b.name, 'zh-CN'))
  largeFiles.sort((a, b) => b.bytes - a.bytes || a.name.localeCompare(b.name, 'zh-CN'))
  normalApps.sort((a, b) => (b.bytes || 0) - (a.bytes || 0) || a.name.localeCompare(b.name, 'zh-CN'))
  forbidden.sort((a, b) => (b.bytes || 0) - (a.bytes || 0) || a.name.localeCompare(b.name, 'zh-CN'))

  const groups = [
    {
      key: 'priority', title: '优先清理',
      note: '安装包和更新文件，删除后通常不影响应用日常使用。',
      items: priority.slice(0, 80)
    },
    {
      key: 'confirm', title: '确认不用再删除',
      note: '先看大文件，再看应用；是否还需要只能由你决定。',
      items: [...largeFiles.slice(0, 100), ...normalApps.slice(0, 60)]
    },
    {
      key: 'forbidden', title: '禁止删除',
      note: '系统和受保护内容只提供说明，不提供删除入口。',
      items: forbidden.slice(0, 60)
    }
  ].map(group => ({
    ...group,
    bytes: group.items.reduce((sum, item) => sum + (Number(item.bytes) || 0), 0)
  }))

  return { version: 1, groups, items: groups.flatMap(group => group.items) }
}

function publicSpaceAdvice(advice) {
  return {
    version: advice.version,
    groups: advice.groups.map(group => ({ ...group, items: group.items.map(publicItem) }))
  }
}

async function validateAdviceDeletion(item) {
  if (!item || item.canTrash !== true || item.itemType !== 'file') throw new Error('这个项目不能直接删除')
  if (!path.isAbsolute(item.path) || isProtectedPath(item.path) || isApplicationArea(item.path)) throw new Error('受保护位置不能直接删除')
  const stat = await fsp.lstat(item.path)
  if (!stat.isFile() || stat.isSymbolicLink()) throw new Error('文件类型已经变化，请重新完整统计')
  if (stat.size !== item.bytes || Math.abs(stat.mtimeMs - item.mtimeMs) > 1) throw new Error('文件已经变化，请重新完整统计')
  return item.path
}

module.exports = {
  LARGE_FILE_MIN_BYTES,
  buildSpaceAdvice,
  createAdviceCollector,
  isProtectedPath,
  looksLikeInstaller,
  publicSpaceAdvice,
  validateAdviceDeletion
}
