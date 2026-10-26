const crypto = require('node:crypto')
const { validateFileSnapshot, fileIdentity } = require('./file-operation-guard')
const path = require('node:path')
const { explainFile } = require('./file-explainer')
const { fileActionPolicy } = require('./file-action-policy')
const { isSystemContentPath, registeredFlag } = require('./system-content')
const { advicePreferenceKey } = require('./space-advice-preferences')

const MB = 1024 ** 2
const LARGE_FILE_MIN_BYTES = 200 * MB
const PRIORITY_INSTALLER_MIN_AGE_MS = 7 * 24 * 60 * 60 * 1000
const STRONG_INSTALLER_EXTENSIONS = new Set(['.msi', '.msix', '.msixbundle', '.appx', '.appxbundle'])
const CACHE_KINDS = new Set([
  'browser-cache', 'shader-cache', 'thumbnail-cache', 'temporary-file',
  'log-file', 'trace-log', 'crash-dump', 'windows-update-cache', 'application-cache', 'browser-code-cache', 'browser-gpu-cache'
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
  if (limit < 1 || !candidate || candidate.bytes < 0) return
  if (rows.length < limit) {
    rows.push(candidate)
    rows.sort((a, b) => a.bytes - b.bytes || a.path.localeCompare(b.path))
    return
  }
  if (candidate.bytes <= rows[0].bytes) return
  rows[0] = candidate
  rows.sort((a, b) => a.bytes - b.bytes || a.path.localeCompare(b.path))
}

function createAdviceCollector({ largeLimit = 160, installerLimit = 120, reviewLimit = 40, minLargeBytes = LARGE_FILE_MIN_BYTES,
  topLimit = 50, actionContext = { apps: [], exclusions: [] }, keptKeys = [] } = {}) {
  const large = []
  const installers = []
  const review = []
  const largest = []
  const kept = new Set(keptKeys)
  let observedFiles = 0, largeMatches = 0, installerMatches = 0
  const canEnter = (rows, limit, bytes) => limit > 0 && (rows.length < limit || bytes > rows[0].bytes)
  function consider(name, bytes) {
    const installer = looksLikeInstaller(name)
    observedFiles++
    if (bytes >= minLargeBytes) largeMatches++
    if (installer) installerMatches++
    return canEnter(largest, topLimit, bytes) ||
      bytes >= minLargeBytes && (canEnter(large, largeLimit, bytes) || canEnter(review, reviewLimit, bytes)) ||
      installer && (canEnter(installers, installerLimit, bytes) || canEnter(review, reviewLimit, bytes))
  }
  function addCandidate(target, stat, bytes) {
      const installer = looksLikeInstaller(target)
      const topCandidate = largest.length < topLimit || bytes > (largest[0]?.bytes ?? Infinity)
      const candidate = {
        id: candidateId(target),
        name: path.basename(target),
        path: path.normalize(target),
        bytes,
        mtimeMs: Math.max(0, Number(stat?.mtimeMs) || 0),
        ...(stat?.ino != null ? { fileIdentity: fileIdentity(stat) } : {}),
        extension: path.extname(target).toLowerCase()
      }
      if (topCandidate) keepLargest(largest, candidate, topLimit)
      if (bytes < minLargeBytes && !installer) return
      if (kept.has(advicePreferenceKey({ ...candidate, itemType: 'file' }))) return
      // Protected/unknown contents have their own bounded bucket: they cannot displace useful targets.
      if (!fileActionPolicy(candidate, actionContext).canDelete) {
        keepLargest(review, candidate, reviewLimit)
        return
      }
      if (bytes >= minLargeBytes) keepLargest(large, candidate, largeLimit)
      if (installer) keepLargest(installers, candidate, installerLimit)
  }
  return {
    record(target, stat, loadDetails) {
      const bytes = Math.max(0, Number(stat?.size) || 0)
      if (!consider(target, bytes)) return
      if (loadDetails) stat = { ...stat, ...loadDetails() }
      addCandidate(target, stat, bytes)
    },
    recordLazy(name, size, loadCandidate) {
      const bytes = Math.max(0, Number(size) || 0)
      if (!consider(name, bytes)) return
      const candidate = loadCandidate()
      addCandidate(candidate.target, candidate.stat, bytes)
    },
    largestFiles() { return [...largest].sort((a, b) => b.bytes - a.bytes || a.path.localeCompare(b.path)) },
    stats() { return { observedFiles, largeMatches, installerMatches, topLimit, largeLimit, installerLimit } },
    values() {
      const unique = new Map([...large, ...installers, ...review].map(item => [normalized(item.path), item]))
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

function modificationHint(value, now) {
  if (!(value > 0) || value > now) return '修改时间未知。'
  const days = Math.floor((now - value) / 86400000)
  return (days ? days + ' 天前修改。' : '今天有修改。') + '这不代表最后使用时间。'
}

function registrationDate(value) {
  const match = String(value || '').match(/^(\d{4})(\d{2})(\d{2})$/)
  if (!match) return ''
  const date = new Date(Date.UTC(+match[1], +match[2] - 1, +match[3]))
  if (date.getUTCFullYear() !== +match[1] || date.getUTCMonth() !== +match[2] - 1 || date.getUTCDate() !== +match[3]) return ''
  return `${match[1]}/${match[2]}/${match[3]}`
}

function buildSpaceAdvice({ candidates = [], apps = [], drive = '', now = Date.now(), actionContext = { apps, exclusions: [] },
  keptItems = [], preferenceError = '' } = {}) {
  const wantedDrive = String(drive || '').slice(0, 2).toLowerCase()
  const driveApps = apps.filter(app => {
    const location = app.location || app.executablePath || app.path || app.shortcutPath || ''
    return !wantedDrive || String(location).slice(0, 2).toLowerCase() === wantedDrive
  })
  const roots = driveApps.flatMap(app => appRoots(app))
  const priority = []
  const largeFiles = []
  const review = []
  const forbidden = []

  for (const candidate of candidates) {
    const explanation = explainFile({ path: candidate.path, name: candidate.name, type: 'file' })
    if (CACHE_KINDS.has(explanation.kind)) continue
    const insideApp = roots.some(root => sameOrInside(candidate.path, root))
    if (insideApp) continue
    const decision = fileActionPolicy({ ...candidate, explanationKind: explanation.kind, preserve: explanation.preserve }, actionContext)
    if (!decision.canDelete) {
      const system = decision.contentKind === 'system'
      const destination = system ? forbidden : review
      destination.push({
        ...candidate, group: system ? 'forbidden' : 'review', itemType: 'file', subtype: system ? 'system' : decision.contentKind,
        contentLabel: decision.contentLabel, actionLabel: decision.actionLabel,
        summary: explanation.what || '具体用途尚未确认。',
        impact: decision.reason,
        action: 'blocked', canTrash: false
      })
      continue
    }
    if (isPriorityInstaller(candidate, now)) {
      priority.push({
        ...candidate, group: 'priority', itemType: 'file', subtype: 'installer',
        summary: '独立下载的应用安装或更新文件。',
        recommendation: '位于下载或桌面目录，至少 7 天没有修改；可以先检查是否还需要。',
        activityHint: modificationHint(candidate.mtimeMs, now),
        impact: '确认没有安装任务在使用它后再删除。以后离线重装或修复时需要重新下载。',
        action: 'trash', canTrash: true
      })
      continue
    }
    if (looksLikeInstaller(candidate.path)) {
      largeFiles.push({
        ...candidate, group: 'confirm', itemType: 'file', subtype: 'installer-review',
        summary: '独立下载的安装或更新文件。',
        recommendation: '尚不符合优先清理条件，需要你核对是否还在使用。',
        activityHint: modificationHint(candidate.mtimeMs, now),
        impact: '确认相关安装、修复或更新已经完成，并且以后不需要离线重装时再删除。',
        action: 'trash-after-confirm', canTrash: true
      })
      continue
    }
    if (candidate.bytes >= LARGE_FILE_MIN_BYTES) {
      largeFiles.push({
        ...candidate, group: 'confirm', itemType: 'file', subtype: 'large-file',
        summary: explanation.what || '这是占用空间较大的普通文件。',
        recommendation: (isUserDownloadLocation(candidate.path) ? '位于下载或桌面目录。' : '') + ({
          'media-file': '占用较多，适合先预览并确认是否有可用备份。',
          archive: '压缩文件占用较多，可检查是否已解压或只是传输副本；仍需归档或未确认内容完整时保留。',
          document: '占用较多，值得核对是否有旧版本或已完成的资料；修改日期不代表是否仍在使用。'
        }[explanation.kind] || '占用较多，先核对内容和备份；体积大不代表不再需要。'),
        activityHint: modificationHint(candidate.mtimeMs, now),
        impact: explanation.result || '只有确认不再需要时才应删除。',
        action: 'trash-after-confirm', canTrash: true
      })
    }
  }

  const normalApps = []
  for (const app of driveApps) {
    const location = app.location || app.executablePath || app.path || app.shortcutPath || ''
    const bytes = app.bytes != null ? Number(app.bytes) : app.sizeMb != null ? Number(app.sizeMb) * MB : NaN
    const systemApp = Boolean(location && isSystemContentPath(location))
    const managedComponent = registeredFlag(app.systemComponent) || registeredFlag(app.nonRemovable) || registeredFlag(app.noRemove) ||
      app.purposeCategory === 'runtime-component' ||
      /visual c\+\+.*redistributable|windows desktop runtime|\.net.*runtime|webview2.*runtime|^java .*update|^openjdk|graphics driver|显卡驱动|chipset driver/i.test(app.name || '')
    const canUninstall = !systemApp && !managedComponent && app.uninstallAvailable !== false
    const item = {
      id: app.id || candidateId('app:' + location + ':' + app.name),
      name: app.name || '未命名应用',
      path: location,
      bytes: Number.isFinite(bytes) ? bytes : null,
      group: systemApp ? 'forbidden' : canUninstall ? 'confirm' : 'review',
      itemType: 'app',
      subtype: systemApp ? 'system-app' : managedComponent ? 'managed-component' : 'application',
      contentLabel: systemApp ? '系统组件' : managedComponent ? '受管理组件' : '应用',
      actionLabel: systemApp ? '系统保护' : managedComponent ? '通过所属应用管理' : '暂无卸载入口',
      summary: app.purposeSummary || app.plainSummary || app.what || '这是已安装应用。',
      recommendation: '占用较大的可卸载应用。是否还在使用无法确认；只有你确定不用，才建议卸载。',
      activityHint: '使用情况未知。' + (registrationDate(app.installed) ? '安装记录日期：' + registrationDate(app.installed) + '；可能随更新或修复改变。' : '安装记录日期未提供。'),
      impact: systemApp
        ? '这是系统组件，不能直接删除或卸载。'
        : managedComponent ? '安装信息将其标记为受管理组件，请通过所属应用或系统功能管理。'
          : canUninstall ? '确认不用后，可从这里启动对应应用的卸载程序。' : '未找到可用卸载入口；可能只剩安装记录，请先确认应用是否仍在使用。',
      action: canUninstall ? 'uninstall' : 'blocked',
      canTrash: false,
      sizePartial: app.sizePartial === true,
      sizeScope: app.sizeScope || ''
    }
    if (item.group === 'forbidden') forbidden.push(item)
    else if (item.group === 'review') review.push(item)
    else if (bytes >= LARGE_FILE_MIN_BYTES) normalApps.push(item)
  }

  priority.sort((a, b) => b.bytes - a.bytes || a.name.localeCompare(b.name, 'zh-CN'))
  largeFiles.sort((a, b) => b.bytes - a.bytes || a.name.localeCompare(b.name, 'zh-CN'))
  normalApps.sort((a, b) => (b.bytes || 0) - (a.bytes || 0) || a.name.localeCompare(b.name, 'zh-CN'))
  forbidden.sort((a, b) => (b.bytes || 0) - (a.bytes || 0) || a.name.localeCompare(b.name, 'zh-CN'))
  review.sort((a, b) => (b.bytes || 0) - (a.bytes || 0) || a.name.localeCompare(b.name, 'zh-CN'))

  const groups = [
    {
      key: 'priority', title: '先检查这些安装包',
      note: '确认已安装、不留作重装后，再决定删除。',
      items: priority.slice(0, 80)
    },
    {
      key: 'confirm', title: '确认不用再删除',
      note: '先看大文件，再看应用；是否还需要只能由你决定。',
      items: [...largeFiles.slice(0, 100), ...normalApps.slice(0, 60)]
    },
    {
      key: 'review', title: '应用数据与待确认内容',
      note: '按所属应用和具体用途处理，不能仅凭存放位置认定为系统文件。',
      items: review.slice(0, 100)
    },
    {
      key: 'forbidden', title: '禁止删除',
      note: 'Windows 系统资源和维护数据，请通过系统功能管理。',
      items: forbidden.slice(0, 60)
    }
  ].map(group => ({
    ...group,
    bytes: group.items.reduce((sum, item) => sum + (Number(item.bytes) || 0), 0)
  }))

  const kept = new Set(keptItems.map(item => item.key))
  for (const group of groups) for (const item of group.items) {
    item.preferenceKey = advicePreferenceKey(item)
    item.kept = kept.has(item.preferenceKey)
  }
  return { version: 2, groups, items: groups.flatMap(group => group.items), keptItems, preferenceError }
}

function publicSpaceAdvice(advice) {
  return {
    version: advice.version,
    groups: advice.preferenceError ? [] : advice.groups.filter(group => ['priority', 'confirm'].includes(group.key))
      .map(group => ({ ...group, items: group.items.map(publicItem) })),
    keptItems: advice.keptItems || [],
    preferenceError: advice.preferenceError || '',
    retainedNotice: '系统组件、应用依赖和用途未确认的内容不列为清理目标；仍可在磁盘目录查看。',
    candidateNotice: '这里只展示已检查到的部分候选，不代表所有可处理内容；列表中的占用不能当作实际可释放总量。'
  }
}

async function validateAdviceDeletion(item, exclusions = [], apps) {
  if (!item || item.canTrash !== true || item.itemType !== 'file') throw new Error('这个项目不能直接删除')
  if (!path.isAbsolute(item.path) || isProtectedPath(item.path) || isApplicationArea(item.path)) throw new Error('受保护位置不能直接删除')
  if (apps !== undefined) {
    const decision = fileActionPolicy(item, { apps, exclusions })
    if (!decision.canDelete) throw new Error(decision.reason)
  }
  const context = await require('./file-action-context').canonicalActionContext({ apps, exclusions })
  const { target, stat } = await validateFileSnapshot(item, context.exclusions, { mtimeToleranceMs: 1 })
  if (isProtectedPath(target) || isApplicationArea(target)) throw new Error('受保护位置不能直接删除')
  if (apps !== undefined) {
    const decision = fileActionPolicy({ ...item, path: target }, context)
    if (!decision.canDelete) throw new Error(decision.reason)
    await require('./file-list-row').assertDeletionRecognition({ ...item, path: target }, context, stat)
    await validateFileSnapshot({ ...item, path: target }, context.exclusions, { mtimeToleranceMs: 1 })
  }
  return target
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
