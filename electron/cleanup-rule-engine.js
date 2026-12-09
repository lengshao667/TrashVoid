const fs = require('node:fs')
const fsp = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { cacheFileLayoutAllows, STEAM_CACHE_LAYOUTS } = require('./cache-file-layout')
const { execFile } = require('node:child_process')
const { promisify } = require('node:util')

const execFileAsync = promisify(execFile)

const RULE_FILES = [
  path.join(__dirname, 'rules', 'windows.json'),
  path.join(__dirname, 'rules', 'browsers.json'),
  path.join(__dirname, 'rules', 'chromium-browsers.json'),
  path.join(__dirname, 'rules', 'opera.json'),
  path.join(__dirname, 'rules', 'graphics.json'),
  path.join(__dirname, 'rules', 'software.json'),
  path.join(__dirname, 'rules', 'media.json'),
  path.join(__dirname, 'rules', 'domestic-apps.json'),
  path.join(__dirname, 'rules', 'dev-caches.json')
]
let activeRuleDocuments = null
let customCleanupRules = []
const ALLOWED_SAFE_CATEGORIES = new Set(['system-cache', 'update-cache', 'browser-cache', 'app-cache'])
const RECENT_REVIEW_TARGETS = new Map([
  ['pip.http-cache', '%LOCALAPPDATA%\\PIP\\CACHE\\HTTP-V2'],
  ['wechat.desktop-web-cache', '%APPDATA%\\TENCENT\\XWECHAT\\RADIUM\\CACHE'],
  ['qq.desktop-web-cache', '%APPDATA%\\TENCENT\\QQ\\WEBKIT_CACHE'],
  ['nvidia.dx-cache', '%LOCALAPPDATA%\\NVIDIA\\DXCACHE'],
  ['nvidia.gl-cache', '%LOCALAPPDATA%\\NVIDIA\\GLCACHE'],
  ['amd.dx-cache', '%LOCALAPPDATA%\\AMD\\DXCACHE'],
  ['amd.dx9-cache', '%LOCALAPPDATA%\\AMD\\DX9CACHE'],
  ['amd.dxc-cache', '%LOCALAPPDATA%\\AMD\\DXCCACHE'],
  ['amd.vulkan-cache', '%LOCALAPPDATA%\\AMD\\VKCACHE'],
  ['amd.opengl-cache', '%LOCALAPPDATA%\\AMD\\OGLCACHE']
])
const REQUIRED_RULE_FIELDS = [
  'id',
  'revision',
  'label',
  'category',
  'risk',
  'target',
  'what',
  'result',
  'plainSummary',
  'source',
  'tested',
  'samples'
]
const SENSITIVE_RULE_SEGMENTS = new Set([
  'desktop',
  'documents',
  'downloads',
  'favorites',
  'music',
  'pictures',
  'videos',
  'saved games',
  'onedrive',
  'wechat files',
  'tencent files',
  'filestorage',
  'msg',
  'message',
  'messages',
  'chat',
  'chats',
  'local storage',
  'session storage',
  'indexeddb',
  'service worker',
  'webstorage',
  'storage',
  'blob_storage',
  'databases',
  'cookies',
  'login',
  'login data',
  'history',
  'bookmarks',
  'preferences',
  'accounts',
  'credentials',
  'vault',
  'user',
  'globalstorage',
  'workspacestorage',
  'extensions',
  'plugins',
  'projects',
  'workspace',
  'workspaces',
  'packages',
  'shared dictionary',
  'network',
  'weappplugin',
  'weappplugindata',
  'weappstorage',
  'weappfilesystem'
])
const PROTECTED_RULE_PREFIXES = [
  '%PROFILE%\\DOCUMENTS\\WECHAT FILES',
  '%PROFILE%\\DOCUMENTS\\TENCENT FILES',
  '%APPDATA%\\TENCENT\\XWECHAT',
  '%APPDATA%\\TENCENT\\WECHAT',
  '%APPDATA%\\TENCENT\\WECHATAPPSTORE',
  '%APPDATA%\\TENCENT\\QQ',
  '%APPDATA%\\TENCENT\\WXWORK'
]
// A rule may look inside a cache folder, but never at a whole system or
// profile area: those hold settings, documents and installed programs.
const WHOLE_AREA_TARGETS = new Set([
  '%PROFILE%',
  '%USERPROFILE%',
  '%PROFILE%\\APPDATA',
  '%PROFILE%\\APPDATA\\LOCAL',
  '%PROFILE%\\APPDATA\\LOCALLOW',
  '%PROFILE%\\APPDATA\\ROAMING',
  '%SYSTEMDRIVE%\\USERS',
  '%APPDATA%',
  '%LOCALAPPDATA%',
  '%PROGRAMDATA%',
  '%WINDIR%',
  '%SYSTEMROOT%',
  '%SYSTEMDRIVE%',
  '%PROGRAMFILES%',
  '%PROGRAMFILES(X86)%',
])
const REVIEWED_APP_CACHE_PREFIXES = new Set([
  '%APPDATA%\\TENCENT\\XWECHAT\\RADIUM\\CACHE',
  '%APPDATA%\\TENCENT\\WXWORK\\RADIUM\\CACHE',
  '%APPDATA%\\TENCENT\\QQ\\WEBKIT_CACHE'
])
const REVIEWED_APP_LOG_PREFIXES = new Set([
  '%APPDATA%\\TENCENT\\XWECHAT\\LOG',
  '%APPDATA%\\TENCENT\\WXWORK\\LOG'
])

function isWholeAreaTarget(template) {
  if (typeof template !== 'string') return false
  const name = template.replace(/\//g, '\\').toUpperCase().replace(/\\+$/, '')
  return WHOLE_AREA_TARGETS.has(name)
}

function normalize(targetPath) {
  return path.win32.normalize(targetPath).replace(/[\\/]$/, '').toLowerCase()
}

function matchesFilePattern(filename, pattern) {
  const escaped = pattern.replace(/[.+^${}()|[\]\\]/g, '\\$&')
  return new RegExp(`^${escaped.replace(/\*/g, '.*').replace(/\?/g, '.')}$`, 'i').test(filename)
}

function findSensitivePathSegment(targetPath) {
  const segments = String(targetPath).replace(/\//g, '\\').split('\\')
  return segments.find((segment) => SENSITIVE_RULE_SEGMENTS.has(segment.toLowerCase())) || null
}

function validateRuleTargetScope(rule, normalizedTemplate) {
  const protectedPrefix = PROTECTED_RULE_PREFIXES.find((prefix) => (
    normalizedTemplate === prefix || normalizedTemplate.startsWith(`${prefix}\\`)
  ))
  const reviewedAppCache = REVIEWED_APP_CACHE_PREFIXES.has(normalizedTemplate)
    && rule.category === 'app-cache'
    && rule.risk === 'caution'
    && rule.target.operation === 'delete-children'
    && Number(rule.minAgeHours) >= 24
  const reviewedAppLog = REVIEWED_APP_LOG_PREFIXES.has(normalizedTemplate)
    && rule.category === 'diagnostic'
    && rule.risk === 'caution'
    && rule.target.operation === 'delete-matches'
    && Number(rule.minAgeHours) >= 168
    && Array.isArray(rule.target.includePatterns)
    && rule.target.includePatterns.length > 0
    && rule.target.includePatterns.every((pattern) => /^\*\.(?:log|xlog)$/i.test(pattern))
  if (protectedPrefix && !reviewedAppCache && !reviewedAppLog) {
    throw new Error(`Cleanup rule targets a protected application data area: ${rule.id}`)
  }

  const sensitiveSegment = findSensitivePathSegment(normalizedTemplate)
  if (sensitiveSegment) {
    throw new Error(`Cleanup rule targets sensitive data (${sensitiveSegment}): ${rule.id}`)
  }

  if (isWholeAreaTarget(normalizedTemplate)) {
    throw new Error(`Cleanup rule targets a whole system or profile area: ${rule.id}`)
  }

  const segments = normalizedTemplate.split('\\')
  const wildcardIndex = segments.indexOf('*')
  if (wildcardIndex < 0) return
  const fixedParentSegments = segments.slice(1, wildcardIndex)
  const suffix = segments.slice(wildcardIndex + 1).join('\\')
  const reviewedIdeWildcard = fixedParentSegments.length === 1
    && segments[0] === '%LOCALAPPDATA%'
    && ['CACHES', 'LOG'].includes(suffix)
    && rule.risk === 'caution'
    && Number(rule.minAgeHours) >= 168
    && ((fixedParentSegments[0] === 'JETBRAINS'
        && rule.profilePattern === '^(IntelliJIdea|PyCharm|WebStorm|GoLand|CLion|Rider|DataGrip|PhpStorm|RubyMine)[0-9.]+$')
      || (fixedParentSegments[0] === 'GOOGLE'
        && rule.profilePattern === '^AndroidStudio[0-9.]+$'))
  if ((fixedParentSegments.length < 2 && !reviewedIdeWildcard)
    || wildcardIndex === segments.length - 1
    || typeof rule.profilePattern !== 'string'
    || !rule.profilePattern.startsWith('^')
    || !rule.profilePattern.endsWith('$')) {
    throw new Error(`Cleanup rule wildcard scope is not narrow enough: ${rule.id}`)
  }
  try {
    new RegExp(rule.profilePattern)
  } catch {
    throw new Error(`Cleanup rule profile pattern is invalid: ${rule.id}`)
  }
}

function parseVersion(value) {
  if (typeof value !== 'string' || !/^\d+(?:\.\d+)*$/.test(value.trim())) return null
  return value.trim().split('.').map(Number)
}

function compareVersions(left, right) {
  const leftParts = parseVersion(left)
  const rightParts = parseVersion(right)
  if (!leftParts || !rightParts) return null
  const length = Math.max(leftParts.length, rightParts.length)
  for (let index = 0; index < length; index += 1) {
    const difference = (leftParts[index] || 0) - (rightParts[index] || 0)
    if (difference !== 0) return difference < 0 ? -1 : 1
  }
  return 0
}

function evaluateRuleCompatibility(rule, detectedVersion) {
  if (!rule.compatibility) return { status: 'not-required', detectedVersion: null }
  if (!parseVersion(detectedVersion)) return { status: 'unknown', detectedVersion: null }
  const belowMinimum = compareVersions(detectedVersion, rule.compatibility.minVersion) < 0
  const aboveMaximum = compareVersions(detectedVersion, rule.compatibility.maxVersion) > 0
  return {
    status: belowMinimum || aboveMaximum ? 'out-of-range' : 'supported',
    detectedVersion
  }
}

function ruleMatchesSample(rule, samplePath) {
  if (typeof samplePath !== 'string' || !samplePath.trim()) return false
  const targetSegments = rule.target.template.replace(/\//g, '\\').split('\\')
  const sampleSegments = samplePath.replace(/\//g, '\\').split('\\')
  if (rule.target.operation === 'delete-file') return normalize(samplePath) === normalize(rule.target.template)
  if (sampleSegments.length <= targetSegments.length) return false

  for (let index = 0; index < targetSegments.length; index += 1) {
    const targetSegment = targetSegments[index]
    const sampleSegment = sampleSegments[index]
    if (targetSegment === '*') {
      const profilePattern = new RegExp(rule.profilePattern || '^[^\\\\/]+$')
      if (!profilePattern.test(sampleSegment)) return false
    } else if (targetSegment.toLowerCase() !== sampleSegment.toLowerCase()) {
      return false
    }
  }

  if (!cacheFileLayoutAllows(rule.target.fileLayout, sampleSegments.slice(targetSegments.length).join('\\'))) return false
  if (rule.target.operation === 'delete-children') return true
  if (rule.target.recursive) {
    if (sampleSegments.length !== targetSegments.length + 2 || !new RegExp(rule.profilePattern, 'i').test(sampleSegments[targetSegments.length])) return false
  } else if (sampleSegments.length !== targetSegments.length + 1) return false
  const filename = sampleSegments.at(-1)
  const included = rule.target.includePatterns.some((pattern) => matchesFilePattern(filename, pattern))
  const excluded = rule.target.excludePatterns?.some((pattern) => matchesFilePattern(filename, pattern))
  return included && !excluded
}

function validateRuleSamples(rule) {
  const positive = rule.samples?.positive
  const negative = rule.samples?.negative
  if (!Array.isArray(positive) || positive.length === 0 || !Array.isArray(negative) || negative.length === 0) {
    throw new Error(`Cleanup rule must declare positive and negative path samples: ${rule.id}`)
  }
  if (positive.some((sample) => !ruleMatchesSample(rule, sample))) {
    throw new Error(`Cleanup rule has a positive sample that does not match: ${rule.id}`)
  }
  if (negative.some((sample) => ruleMatchesSample(rule, sample))) {
    throw new Error(`Cleanup rule has a negative sample that unexpectedly matches: ${rule.id}`)
  }
}

function findCandidateOverlaps(candidates) {
  const overlaps = []
  for (let leftIndex = 0; leftIndex < candidates.length; leftIndex += 1) {
    for (let rightIndex = leftIndex + 1; rightIndex < candidates.length; rightIndex += 1) {
      const left = candidates[leftIndex]
      const right = candidates[rightIndex]
      const leftRoot = normalize(left.root)
      const rightRoot = normalize(right.root)
      if (leftRoot === rightRoot || leftRoot.startsWith(`${rightRoot}\\`) || rightRoot.startsWith(`${leftRoot}\\`)) {
        overlaps.push({
          leftRuleId: left.ruleId,
          rightRuleId: right.ruleId,
          leftPath: left.root,
          rightPath: right.root
        })
      }
    }
  }
  return overlaps
}

function validateRule(rule) {
  for (const field of REQUIRED_RULE_FIELDS) {
    if (rule?.[field] == null) throw new Error(`Cleanup rule is missing ${field}`)
  }
  if (!/^[a-z0-9][a-z0-9.-]+$/.test(rule.id)) throw new Error(`Invalid cleanup rule id: ${rule.id}`)
  if (!Number.isInteger(rule.revision) || rule.revision < 1) throw new Error(`Invalid cleanup rule revision: ${rule.id}`)
  if (!['safe', 'caution'].includes(rule.risk)) throw new Error(`Invalid risk for cleanup rule: ${rule.id}`)
  if (rule.risk === 'safe' && !ALLOWED_SAFE_CATEGORIES.has(rule.category)) {
    throw new Error(`Safe cleanup rule uses an unsupported category: ${rule.id}`)
  }
  if (!['delete-children', 'delete-matches', 'delete-file'].includes(rule.target.operation)) {
    throw new Error(`Unsafe cleanup operation: ${rule.id}`)
  }
  if (typeof rule.target.template !== 'string' || !rule.target.template.includes('%')) {
    throw new Error(`Cleanup rule must use a known base placeholder: ${rule.id}`)
  }
  const normalizedTemplate = rule.target.template.replace(/\//g, '\\').toUpperCase()
  if (normalizedTemplate.includes('..') || (normalizedTemplate.match(/\*/g) || []).length > 1) {
    throw new Error(`Cleanup rule target is too broad: ${rule.id}`)
  }
  validateRuleTargetScope(rule, normalizedTemplate)
  if (rule.target.fileLayout != null) {
    const steam = STEAM_CACHE_LAYOUTS[rule.target.fileLayout]
    const npmLayout = rule.target.fileLayout === 'npm-cacache'
    const validScope = npmLayout
      ? normalizedTemplate === '%LOCALAPPDATA%\\NPM-CACHE\\_CACACHE' && rule.processNames?.includes('node.exe')
      : rule.target.fileLayout === 'pip-http-v2'
      ? normalizedTemplate === '%LOCALAPPDATA%\\PIP\\CACHE\\HTTP-V2' && ['python.exe', 'pythonw.exe', 'pip.exe'].every(name => rule.processNames?.includes(name))
      : steam && normalizedTemplate === ('%LOCALAPPDATA%\\' + steam.relativeRoot).toUpperCase()
        && ['steam.exe', 'steamwebhelper.exe', 'gameoverlayui.exe'].every(name => rule.processNames?.includes(name))
    if (!validScope || rule.target.operation !== 'delete-children' || rule.risk !== 'caution' || rule.category !== 'app-cache'
      || (!npmLayout && (!Number.isInteger(rule.minAgeHours) || rule.minAgeHours < 168)) || rule.requiresSoftwareClosed !== true) {
      throw new Error(`Cache layout cleanup is restricted to reviewed cache directories: ${rule.id}`)
    }
  }
  if (rule.allowRecentWithConfirmation !== undefined &&
      (rule.allowRecentWithConfirmation !== true || rule.risk !== 'caution' ||
       rule.target.operation !== 'delete-children' || RECENT_REVIEW_TARGETS.get(rule.id) !== normalizedTemplate)) {
    throw new Error(`Recent-file review is restricted to reviewed cache directories: ${rule.id}`)
  }
  // Only reviewed WER report folders may use two-level filename matching.
  // Other delete-matches rules remain restricted to direct children.
  const reviewedWerArchiveRoots = new Set([
    '%PROGRAMDATA%\\MICROSOFT\\WINDOWS\\WER\\REPORTARCHIVE',
    '%LOCALAPPDATA%\\MICROSOFT\\WINDOWS\\WER\\REPORTARCHIVE'
  ])
  if (rule.target.recursive != null && (rule.target.recursive !== true
    || !reviewedWerArchiveRoots.has(normalizedTemplate)
    || rule.target.operation !== 'delete-matches' || rule.category !== 'diagnostic' || rule.risk !== 'caution'
    || !Number.isInteger(rule.minAgeHours) || rule.minAgeHours < 720
    || rule.profilePattern !== '^(AppCrash|AppHang|Critical|NonCritical|Kernel|BEX|BEX64|BlueScreen|CLR20r3)_[^\\\\/]+$'
    || !rule.target.includePatterns?.length
    || !rule.target.includePatterns.every(pattern => ['Report.wer', '*.dmp', '*.mdmp', '*.hdmp'].includes(pattern)))) {
    throw new Error(`Recursive filename cleanup is restricted to reviewed WER reports: ${rule.id}`)
  }
  if (rule.target.operation === 'delete-file' && (
    normalizedTemplate !== '%WINDIR%\\MEMORY.DMP' || rule.risk !== 'caution'
    || !Number.isInteger(rule.minAgeHours) || rule.minAgeHours < 48 || rule.target.includePatterns || rule.target.excludePatterns
  )) throw new Error(`Single-file cleanup is restricted to reviewed system crash dumps: ${rule.id}`)
  const exactSystemTargets = new Set([
    '%WINDIR%\\TEMP',
    '%TEMP%',
    '%LOCALAPPDATA%\\TEMP',
    '%WINDIR%\\SOFTWAREDISTRIBUTION\\DOWNLOAD',
    '%LOCALAPPDATA%\\D3DSCACHE',
    '%LOCALAPPDATA%\\MICROSOFT\\WINDOWS\\INETCACHE',
    '%WINDIR%\\SERVICEPROFILES\\NETWORKSERVICE\\APPDATA\\LOCAL\\MICROSOFT\\WINDOWS\\DELIVERYOPTIMIZATION\\CACHE'
  ])
  const scopedApplicationCache = ['browser-cache', 'app-cache'].includes(rule.category)
    && /^(%LOCALAPPDATA%|%APPDATA%)\\[^\\]+\\/i.test(normalizedTemplate)
    && /(^|\\)[^\\]*CACHE[^\\]*(\\|$)/i.test(normalizedTemplate)
  const safeMatchedTarget = normalizedTemplate === '%LOCALAPPDATA%\\MICROSOFT\\WINDOWS\\EXPLORER'
    && rule.target.operation === 'delete-matches'
    && rule.target.includePatterns?.every((pattern) => /^thumbcache_[^\\/]+\.db$/i.test(pattern))
  if (rule.target.operation === 'delete-matches') {
    const patterns = rule.target.includePatterns
    if (!Array.isArray(patterns) || patterns.length === 0 || patterns.some((pattern) => (
      typeof pattern !== 'string'
      || pattern.includes('\\')
      || pattern.includes('/')
      || ['*', '*.*'].includes(pattern)
    ))) {
      throw new Error(`Matched cleanup rule has an unsafe file pattern: ${rule.id}`)
    }
  }
  if (rule.risk === 'safe' && !exactSystemTargets.has(normalizedTemplate) && !scopedApplicationCache && !safeMatchedTarget) {
    throw new Error(`Safe cleanup rule target is not narrowly scoped: ${rule.id}`)
  }
  if (!rule.source.name || !rule.source.license || !rule.source.url) {
    throw new Error(`Cleanup rule source is incomplete: ${rule.id}`)
  }
  try {
    const sourceUrl = new URL(rule.source.url)
    if (sourceUrl.protocol !== 'https:') throw new Error('HTTPS required')
  } catch {
    throw new Error(`Cleanup rule source URL is invalid: ${rule.id}`)
  }
  if (rule.tested.status !== 'verified') throw new Error(`Unverified cleanup rule cannot be enabled: ${rule.id}`)
  if (typeof rule.tested.platform !== 'string' || !rule.tested.platform.trim()) {
    throw new Error(`Cleanup rule test platform is missing: ${rule.id}`)
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(rule.tested.reviewedAt || '') || Number.isNaN(Date.parse(rule.tested.reviewedAt))) {
    throw new Error(`Cleanup rule review date is invalid: ${rule.id}`)
  }
  if (!rule.tested.product || !rule.tested.versionRange || !rule.tested.method) {
    throw new Error(`Cleanup rule test scope is incomplete: ${rule.id}`)
  }
  if (rule.risk === 'safe' && !rule.compatibility) {
    throw new Error(`Safe cleanup rule must declare a compatibility probe: ${rule.id}`)
  }
  if (rule.compatibility) {
    const { kind, minVersion, maxVersion } = rule.compatibility
    if (!['windows-release', 'file-version'].includes(kind)
      || !parseVersion(minVersion)
      || !parseVersion(maxVersion)
      || compareVersions(minVersion, maxVersion) > 0) {
      throw new Error(`Cleanup rule compatibility range is invalid: ${rule.id}`)
    }
    if (kind === 'file-version' && (
      !Array.isArray(rule.compatibility.paths)
      || rule.compatibility.paths.length === 0
      || rule.compatibility.paths.some((probePath) => (
        typeof probePath !== 'string'
        || probePath.includes('..')
        || probePath.includes('*')
        || !/^(%PROGRAMFILES%|%PROGRAMFILES\(X86\)%|%LOCALAPPDATA%)\\/i.test(probePath)
        || !probePath.toLowerCase().endsWith('.exe')
      ))
    )) {
      throw new Error(`Cleanup rule compatibility probe path is invalid: ${rule.id}`)
    }
  }
  if (rule.minAgeHours != null && (!Number.isInteger(rule.minAgeHours) || rule.minAgeHours < 1)) {
    throw new Error(`Cleanup rule has an invalid minimum age: ${rule.id}`)
  }
  if (rule.requiresSoftwareClosed === true && (
    !Array.isArray(rule.processNames)
    || rule.processNames.length === 0
    || rule.processNames.some((name) => typeof name !== 'string' || !/^[^\\/:*?"<>|]+\.exe$/i.test(name))
  )) {
    throw new Error(`Cleanup rule requires valid process names: ${rule.id}`)
  }
  if (rule.requiresServicesStopped === true && (
    !Array.isArray(rule.serviceNames)
    || rule.serviceNames.length === 0
    || rule.serviceNames.some((name) => typeof name !== 'string' || !/^[a-z0-9_.-]+$/i.test(name))
  )) {
    throw new Error(`Cleanup rule requires valid service names: ${rule.id}`)
  }
  validateRuleSamples(rule)
  return rule
}

function loadCleanupRulesFromDocuments(documents, sourceName = 'in-memory rule package') {
  const rules = []
  const ids = new Set()
  for (const [index, entry] of documents.entries()) {
    const document = entry?.document || entry
    const filename = entry?.filename || `${sourceName}#${index + 1}`
    if (document.schemaVersion !== 1 || !Array.isArray(document.rules)) {
      throw new Error(`Unsupported cleanup rule document: ${filename}`)
    }
    for (const candidate of document.rules) {
      const rule = validateRule(candidate)
      if (ids.has(rule.id)) throw new Error(`Duplicate cleanup rule id: ${rule.id}`)
      ids.add(rule.id)
      rules.push(rule)
    }
  }
  return rules
}

function loadBundledCleanupRules(ruleFiles = RULE_FILES) {
  const documents = ruleFiles.map((filename) => ({
    filename,
    document: JSON.parse(fs.readFileSync(filename, 'utf8'))
  }))
  return loadCleanupRulesFromDocuments(documents, 'bundled rules')
}

function appendCustomRules(baseRules) {
  if (!Array.isArray(customCleanupRules) || customCleanupRules.length === 0) return baseRules
  const rules = [...baseRules]
  const ids = new Set(rules.map((rule) => rule.id))
  const templates = rules.map((rule) => normalize(rule.target.template))
  for (const candidate of customCleanupRules) {
    try {
      const rule = validateRule(candidate)
      if (ids.has(rule.id)) continue
      const tpl = normalize(rule.target.template)
      if (templates.some((existing) => existing === tpl || existing.startsWith(`${tpl}\\`) || tpl.startsWith(`${existing}\\`))) continue
      ids.add(rule.id)
      templates.push(tpl)
      rules.push(rule)
    } catch {}
  }
  return rules
}

function loadCleanupRules(ruleFiles) {
  if (Array.isArray(ruleFiles)) return loadBundledCleanupRules(ruleFiles)
  const base = activeRuleDocuments
    ? loadCleanupRulesFromDocuments(activeRuleDocuments, 'active signed package')
    : loadBundledCleanupRules()
  return appendCustomRules(base)
}

function configureCustomCleanupRules(rules = []) {
  if (!Array.isArray(rules) || rules.length === 0) {
    customCleanupRules = []
    return []
  }
  const accepted = []
  for (const entry of rules) {
    try {
      accepted.push(validateRule(JSON.parse(JSON.stringify(entry))))
    } catch {}
  }
  customCleanupRules = accepted
  return accepted
}

function getCustomCleanupRules() {
  return customCleanupRules.map((rule) => JSON.parse(JSON.stringify(rule)))
}

function configureCleanupRuleDocuments(documents) {
  if (documents == null) {
    activeRuleDocuments = null
    return loadBundledCleanupRules()
  }
  const copiedDocuments = JSON.parse(JSON.stringify(documents))
  const rules = loadCleanupRulesFromDocuments(copiedDocuments, 'active signed package')
  activeRuleDocuments = copiedDocuments
  return rules
}

function buildPlaceholders(environment = process.env) {
  return {
    '%WINDIR%': environment.WINDIR || environment.SystemRoot,
    '%TEMP%': environment.TEMP,
    '%LOCALAPPDATA%': environment.LOCALAPPDATA,
    '%APPDATA%': environment.APPDATA,
    '%PROFILE%': environment.USERPROFILE,
    '%PROGRAMDATA%': environment.ProgramData || environment.PROGRAMDATA,
    '%PROGRAMFILES%': environment.ProgramFiles,
    '%PROGRAMFILES(X86)%': environment['ProgramFiles(x86)']
  }
}

function checkCancelled(signal) {
  if (signal?.aborted) throw Object.assign(Error('扫描已停止。'), { code: 'ABORT_ERR' })
}

function windowsSystemExe(...parts) {
  return path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', ...parts)
}

function windowsPowerShellEnv() {
  return {
    ...process.env,
    PSModulePath: path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'Modules')
  }
}

async function readWindowsFileVersions(filePaths, signal) {
  checkCancelled(signal)
  if (process.platform !== 'win32' || filePaths.length === 0) return new Map()
  const pathPayload = Buffer.from(JSON.stringify(filePaths), 'utf8').toString('base64')
  const script = `$json = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${pathPayload}')); $files = ConvertFrom-Json $json; $result = foreach ($file in $files) { try { $item = Get-Item -LiteralPath $file -ErrorAction Stop; $version = $item.VersionInfo.ProductVersion; if (-not $version) { $version = $item.VersionInfo.FileVersion }; [PSCustomObject]@{ path = $file; version = $version } } catch {} }; @($result) | ConvertTo-Json -Compress`
  const encodedCommand = Buffer.from(script, 'utf16le').toString('base64')
  try {
    const { stdout } = await execFileAsync(windowsSystemExe('WindowsPowerShell', 'v1.0', 'powershell.exe'), [
      '-NoLogo',
      '-NoProfile',
      '-NonInteractive',
      '-EncodedCommand',
      encodedCommand
    ], {
      windowsHide: true,
      signal,
      timeout: 15000,
      maxBuffer: 1024 * 1024,
      env: windowsPowerShellEnv()
    })
    if (!stdout.trim()) return new Map()
    const parsed = JSON.parse(stdout)
    return new Map((Array.isArray(parsed) ? parsed : [parsed])
      .filter((item) => item?.path && parseVersion(item?.version))
      .map((item) => [normalize(item.path), item.version]))
  } catch {
    checkCancelled(signal)
    return new Map()
  }
}

async function existingPaths(paths, signal) {
  const result = []
  for (let start = 0; start < paths.length; start += 4) {
    checkCancelled(signal)
    const batch = paths.slice(start, start + 4)
    const found = await Promise.all(batch.map(async target => {
      try { await fsp.access(target); return true } catch { return false }
    }))
    checkCancelled(signal)
    for (let index = 0; index < batch.length; index++) if (found[index]) result.push(batch[index])
  }
  return result
}

async function detectRuleVersions(rules, environment = process.env, signal) {
  checkCancelled(signal)
  const detected = new Map()
  const probePathsByRule = new Map()
  const allFilePaths = new Set()

  for (const rule of rules) {
    if (rule.compatibility?.kind === 'windows-release') {
      detected.set(rule.id, environment.TRASHVOID_OS_RELEASE || os.release())
      continue
    }
    if (rule.compatibility?.kind !== 'file-version') continue
    const paths = rule.compatibility.paths
      .map((template) => substituteKnownBase(template, environment))
      .filter(Boolean)
    probePathsByRule.set(rule.id, paths)
    paths.forEach((probePath) => allFilePaths.add(probePath))
  }

  const fileVersions = await readWindowsFileVersions(await existingPaths([...allFilePaths], signal), signal)
  for (const [ruleId, probePaths] of probePathsByRule) {
    const matchedPath = probePaths.find((probePath) => fileVersions.has(normalize(probePath)))
    if (matchedPath) detected.set(ruleId, fileVersions.get(normalize(matchedPath)))
  }
  return detected
}

function substituteKnownBase(template, environment) {
  const placeholders = buildPlaceholders(environment)
  const entry = Object.entries(placeholders).find(([placeholder]) => template.toUpperCase().startsWith(placeholder))
  if (!entry || !entry[1]) return null
  return path.normalize(`${entry[1]}${template.slice(entry[0].length)}`)
}

function assertResolvedTargetSafe(rule, targetPath, environment = process.env) {
  const dangerousRoots = [
    environment.SystemDrive && `${environment.SystemDrive}\\`,
    environment.WINDIR || environment.SystemRoot,
    environment.USERPROFILE,
    environment.LOCALAPPDATA,
    environment.APPDATA,
    environment.ProgramFiles,
    environment.ProgramData || environment.PROGRAMDATA
  ].filter(Boolean).map(normalize)
  const target = normalize(targetPath)
  if (dangerousRoots.includes(target)) throw new Error(`Cleanup rule resolves to a protected root: ${rule.id}`)
  const sensitiveSegment = findSensitivePathSegment(targetPath)
  if (sensitiveSegment) throw new Error(`Cleanup rule resolves inside sensitive data (${sensitiveSegment}): ${rule.id}`)
  return targetPath
}

async function expandRuleTargets(rule, environment = process.env, signal) {
  checkCancelled(signal)
  const resolved = substituteKnownBase(rule.target.template, environment)
  if (!resolved) return []
  const wildcardIndex = resolved.indexOf('*')
  if (wildcardIndex < 0) return (await existingPaths([resolved], signal)).length ? [assertResolvedTargetSafe(rule, resolved, environment)] : []

  const separatorIndex = resolved.lastIndexOf(path.sep, wildcardIndex)
  const base = resolved.slice(0, separatorIndex)
  const suffix = resolved.slice(wildcardIndex + 1).replace(/^[\\/]/, '')
  let entries
  try {
    entries = await fsp.readdir(base, { withFileTypes: true })
  } catch {
    checkCancelled(signal)
    return []
  }
  checkCancelled(signal)
  const profilePattern = new RegExp(rule.profilePattern || '^[^\\\\/]+$')
  const possibleTargets = []
  for (const entry of entries) {
    if (!entry.isDirectory() || !profilePattern.test(entry.name)) continue
    const target = path.join(base, entry.name, suffix)
    if (findSensitivePathSegment(target)) continue
    possibleTargets.push(target)
  }
  return (await existingPaths(possibleTargets, signal)).map(target => assertResolvedTargetSafe(rule, target, environment))
}

async function buildCleanupRuleCandidates({ drive, environment = process.env, detectedVersions, ruleIds = null, signal } = {}) {
  checkCancelled(signal)
  const allRules = loadCleanupRules()
  const ruleFilter = ruleIds ? new Set(ruleIds) : null
  const rules = ruleFilter ? allRules.filter(rule => ruleFilter.has(rule.id)) : allRules
  const watchedServiceNames = [...new Set(rules.flatMap((rule) => rule.serviceNames || []))]
  const needsProcessCheck = rules.some((rule) => rule.requiresSoftwareClosed === true)
  const [runningProcessNames, runningServiceNames, versionByRule] = await Promise.all([
    needsProcessCheck ? listRunningProcessNames(signal) : Promise.resolve(new Set()),
    listRunningServiceNames(watchedServiceNames, signal),
    detectedVersions ? new Map(Object.entries(detectedVersions)) : detectRuleVersions(rules, environment, signal)
  ])
  checkCancelled(signal)
  const candidates = []
  const seen = new Map()
  const duplicateTargets = []
  const normalizedDrive = String(drive || '').slice(0, 2).toUpperCase()

  let expanded = []
  for (let index = 0; index < rules.length; index++) {
    checkCancelled(signal)
    if (index % 4 === 0) expanded = await Promise.all(rules.slice(index, index + 4).map(rule => expandRuleTargets(rule, environment, signal)))
    const rule = rules[index], targets = expanded[index % 4]
    const compatibility = evaluateRuleCompatibility(rule, versionByRule.get(rule.id))
    const effectiveRisk = rule.risk === 'safe' && compatibility.status !== 'supported'
      ? 'caution'
      : rule.risk
    for (const targetPath of targets) {
      if (normalizedDrive && targetPath.slice(0, 2).toUpperCase() !== normalizedDrive) continue
      const targetKey = normalize(targetPath)
      const key = rule.target.operation === 'delete-children' ? targetKey : `${rule.id}|${targetKey}`
      if (seen.has(key)) {
        duplicateTargets.push({
          path: targetPath,
          keptRuleId: seen.get(key),
          skippedRuleId: rule.id
        })
        continue
      }
      seen.set(key, rule.id)
      const requiresSoftwareClosed = rule.requiresSoftwareClosed === true
      const softwareRunning = requiresSoftwareClosed && (
        runningProcessNames == null
        || rule.processNames.some((name) => runningProcessNames.has(name.toLowerCase()))
      )
      const requiresServicesStopped = rule.requiresServicesStopped === true
      const servicesRunning = requiresServicesStopped && (
        runningServiceNames == null
        || rule.serviceNames.some((name) => runningServiceNames.has(name.toLowerCase()))
      )
      candidates.push({
        id: `rule-${rule.id}-${Buffer.from(targetKey).toString('base64url').slice(0, 12)}`,
        category: 'junk',
        name: rule.label,
        root: targetPath,
        type: 'cache',
        what: rule.what,
        result: rule.result,
        plainSummary: [
          rule.plainSummary,
          rule.risk === 'safe' && compatibility.status === 'unknown' ? '未能确认当前版本，本次已降为“看清楚再删”。' : '',
          rule.risk === 'safe' && compatibility.status === 'out-of-range' ? '当前版本超出已验证范围，本次已降为“看清楚再删”。' : '',
          softwareRunning ? '目前检测到相关软件正在运行，关闭后再清理。' : '',
          servicesRunning ? 'Windows 更新相关服务正在运行或状态未知，本次不会清理。' : ''
        ].filter(Boolean).join(' '),
        cleanupCandidate: true,
        safeCleanup: effectiveRisk === 'safe' && !softwareRunning && !servicesRunning,
        ruleId: rule.id,
        ruleRevision: rule.revision,
        ruleReviewedAt: rule.tested.reviewedAt,
        ruleRisk: effectiveRisk,
        ruleDeclaredRisk: rule.risk,
        ruleCompatibilityStatus: compatibility.status,
        ruleDetectedVersion: compatibility.detectedVersion,
        ruleLabel: rule.label,
        ruleSource: rule.source.name,
        ruleSourceUrl: rule.source.url,
        ruleLicense: rule.source.license,
        ruleTestedPlatform: rule.tested.platform,
        ruleTestedProduct: rule.tested.product,
        ruleVersionRange: rule.tested.versionRange,
        ruleTestMethod: rule.tested.method,
        ruleMinAgeHours: rule.allowRecentWithConfirmation ? 0 : rule.minAgeHours || 0,
        ruleRecentReview: rule.allowRecentWithConfirmation === true,
        ruleCategory: rule.category,
        cleanupOperation: rule.target.operation,
        ruleFileLayout: rule.target.fileLayout,
        ruleRecursive: rule.target.recursive === true,
        profilePattern: rule.profilePattern,
        includePatterns: rule.target.includePatterns || [],
        excludePatterns: rule.target.excludePatterns || [],
        requiresSoftwareClosed,
        softwareRunning,
        processNames: rule.processNames || [],
        requiresServicesStopped,
        servicesRunning,
        serviceNames: rule.serviceNames || []
      })
    }
  }

  const overlaps = findCandidateOverlaps(candidates)

  return {
    candidates,
    runningProcessNames,
    runningServiceNames,
    audit: {
      ruleCount: rules.length,
      candidateCount: candidates.length,
      duplicateTargetCount: duplicateTargets.length,
      duplicateTargets,
      overlapCount: overlaps.length,
      overlaps
    }
  }
}

async function listRunningProcessNames(signal) {
  checkCancelled(signal)
  if (process.platform !== 'win32') return new Set()
  try {
    const { stdout } = await execFileAsync(windowsSystemExe('tasklist.exe'), ['/FO', 'CSV', '/NH'], {
      windowsHide: true,
      signal,
      timeout: 15000,
      maxBuffer: 4 * 1024 * 1024
    })
    return new Set(stdout.split(/\r?\n/).flatMap((line) => {
      const match = line.match(/^"([^"]+)"/)
      return match ? [match[1].toLowerCase()] : []
    }))
  } catch {
    checkCancelled(signal)
    return null
  }
}

async function listRunningServiceNames(serviceNames = [], signal) {
  checkCancelled(signal)
  const names = [...new Set(serviceNames.map((name) => String(name).toLowerCase()))]
  if (names.length === 0 || process.platform !== 'win32') return new Set()
  const namePayload = Buffer.from(JSON.stringify(names), 'utf8').toString('base64')
  const script = `$json = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${namePayload}')); $names = ConvertFrom-Json $json; @(Get-Service -Name $names -ErrorAction SilentlyContinue | Where-Object { $_.Status -eq 'Running' } | ForEach-Object { $_.Name }) | ConvertTo-Json -Compress`
  const encodedCommand = Buffer.from(script, 'utf16le').toString('base64')
  try {
    const { stdout } = await execFileAsync(windowsSystemExe('WindowsPowerShell', 'v1.0', 'powershell.exe'), [
      '-NoLogo',
      '-NoProfile',
      '-NonInteractive',
      '-EncodedCommand',
      encodedCommand
    ], {
      windowsHide: true,
      signal,
      timeout: 15000,
      maxBuffer: 1024 * 1024,
      env: windowsPowerShellEnv()
    })
    const parsed = stdout.trim() ? JSON.parse(stdout) : []
    return new Set((Array.isArray(parsed) ? parsed : [parsed]).map((name) => String(name).toLowerCase()))
  } catch {
    checkCancelled(signal)
    return null
  }
}

module.exports = {
  loadCleanupRules,
  loadBundledCleanupRules,
  loadCleanupRulesFromDocuments,
  configureCleanupRuleDocuments,
  configureCustomCleanupRules,
  getCustomCleanupRules,
  validateRule,
  expandRuleTargets,
  buildCleanupRuleCandidates,
  assertResolvedTargetSafe,
  listRunningProcessNames,
  listRunningServiceNames,
  ruleMatchesSample,
  findCandidateOverlaps,
  compareVersions,
  isWholeAreaTarget,
  evaluateRuleCompatibility,
  detectRuleVersions
}
