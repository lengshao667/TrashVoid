const path = require('node:path')
const { describeSoftwarePurpose } = require('./software-purpose')

function normalizedPath(value) {
  if (!value || !path.win32.isAbsolute(value)) return ''
  return path.win32.normalize(value).replace(/\\+$/, '').toLowerCase()
}

function normalizedName(value) {
  return String(value || '').replace(/\.exe$/i, '').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '')
}

function sameName(a, b) {
  const left = [a.name, a.productName].map(normalizedName).filter(name => name.length >= 3)
  return [b.name, b.productName].map(normalizedName).some(name => left.includes(name))
}

function compatibleMetadata(a, b) {
  const publishers = [a.publisher, b.publisher].map(normalizedName)
  if (publishers.every(Boolean) && publishers[0] !== publishers[1]) return false
  return !a.version || !b.version || String(a.version).trim() === String(b.version).trim()
}

function specificDirectory(value) {
  const normalized = normalizedPath(value)
  if (!normalized || /^[a-z]:$/i.test(normalized)) return ''
  if (/^[a-z]:\\(?:program files(?: \(x86\))?(?:\\common files)?|windows(?:\\(?:system32|syswow64))?|users|programdata|apps|tools|games|downloads?|desktop|documents)$/i.test(normalized)) return ''
  if (/^[a-z]:\\users\\[^\\]+(?:\\(?:desktop|downloads?|documents|appdata(?:\\(?:local|roaming)(?:\\programs)?)?))?$/i.test(normalized)) return ''
  return normalized
}

function candidateMatches(owner, candidate) {
  const target = normalizedPath(candidate.executablePath)
  const executable = normalizedPath(owner.executablePath)
  const sameIdentity = sameName(owner, candidate)
  if (candidate.launcherPath && !sameIdentity) return false
  if (owner.source === 'appx' && candidate.launchTarget && owner.packageFamilyName &&
      candidate.launchTarget.toLowerCase().startsWith(owner.packageFamilyName.toLowerCase() + '!')) return true
  if (target && executable && target === executable &&
      (!candidate.launchArguments || candidate.launchArguments === owner.launchArguments)) return true
  const directory = specificDirectory(owner.location)
  const platformOwner = /^(?:steam|epic games|gog galaxy|battle\.net|hoyoplay|米哈游启动器|xbox)(?:\s|$)/i.test(owner.name || '')
  if (target && directory && (target === directory || target.startsWith(directory + '\\')) &&
      (!platformOwner || sameIdentity)) return true
  if (!sameIdentity || !compatibleMetadata(owner, candidate)) return false
  // Names can fill a missing location, but cannot collapse two distinct installations.
  return !(owner.location || owner.executablePath) || !candidate.executablePath
}

function describe(entry, analyze) {
  if (!analyze) return { ...entry, purposeCategory: 'software', purposeLabel: '用途待补充', purposeSummary: '' }
  const purpose = describeSoftwarePurpose(entry)
  return { ...entry, ...purpose, what: purpose.purposeSummary, plainSummary: purpose.purposeSummary }
}

function mergeInstalledSoftware(userSoftware = [], registeredApps = [], appxApps = [], { analyze = true } = {}) {
  const result = registeredApps.map(app => {
    const bytes = Number.isFinite(app.estimatedBytes) ? app.estimatedBytes : null
    return {
      ...app,
      path: app.location || '', location: app.location || '',
      executablePath: app.executablePath || '', iconPath: app.iconPath || '', shortcutPath: '',
      bytes, sizeGb: bytes == null ? null : Number((bytes / 1024 ** 3).toFixed(2)),
      sizePartial: false, sizeScope: bytes == null ? 'unknown' : 'registry-estimate',
      source: 'installed-registry', sourceLabel: '系统安装记录',
      identitySourceLabel: 'Windows 安装登记', identityVerified: true,
      softwareTypeLabel: '桌面应用', type: 'app', itemKind: 'file', risk: 'caution',
      result: '需要移除时请在应用管理中启动卸载程序，不要直接删除安装目录。'
    }
  })

  for (const packaged of appxApps) {
    const target = normalizedPath(packaged.location)
    const duplicates = result.filter(item => target && normalizedPath(item.location) === target && compatibleMetadata(item, packaged))
    if (duplicates.length === 1) {
      const existing = duplicates[0]
      Object.assign(existing, packaged, {
        id: existing.id, registryKey: existing.registryKey,
        bytes: existing.bytes, sizeGb: existing.sizeGb, sizeScope: existing.sizeScope,
        installed: existing.installed, identitySourceLabel: 'Windows 安装登记与应用包'
      })
    } else result.push({ ...packaged, identityVerified: true })
  }

  // Preserve every registered identity. Shortcuts only enrich one unambiguous owner.
  const candidates = [...userSoftware].sort((a, b) =>
    Number(a.source === 'downloaded-portable') - Number(b.source === 'downloaded-portable'))
  for (const candidate of candidates) {
    const matches = result.filter(owner => candidateMatches(owner, candidate))
    if (matches.length === 1) {
      const owner = matches[0]
      if (sameName(owner, candidate)) {
        for (const key of ['executablePath', 'iconPath', 'shortcutPath', 'productName', 'fileDescription', 'publisher', 'version', 'architectureLabel']) {
          if (!owner[key] && candidate[key]) owner[key] = candidate[key]
        }
        if (!owner.location && candidate.executablePath) owner.path = owner.location = candidate.executablePath
      }
      continue
    }
    result.push({
      ...candidate, identityVerified: false,
      identitySourceLabel: candidate.identitySourceLabel || candidate.sourceLabel || '程序文件线索',
      softwareTypeLabel: candidate.softwareTypeLabel || '程序候选',
      uninstallAvailable: false
    })
  }

  return result.map(entry => describe(entry, analyze)).sort((a, b) =>
    Number(b.identityVerified) - Number(a.identityVerified) ||
    (b.bytes ?? -1) - (a.bytes ?? -1) || String(a.name || '').localeCompare(String(b.name || ''), 'zh-CN'))
}

module.exports = { mergeInstalledSoftware, candidateMatches }
