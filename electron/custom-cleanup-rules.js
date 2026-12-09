const fs = require('node:fs/promises')
const path = require('node:path')
const { randomUUID } = require('node:crypto')
const { validateRule } = require('./cleanup-rule-engine')
const { isDailyCleanupCandidate } = require('./daily-cleanup-policy')

const CUSTOM_RULES_FILENAME = 'ai-cleanup-rules.json'
const MAX_CUSTOM_RULES = 120

// Standard, well-scoped cache folder leaf names under %APPDATA% / %LOCALAPPDATA% / %PROFILE%\AppData\LocalLow.
const SAFE_CACHE_LEAF_RE = /^(?:cache|cache_data|code cache|code_cache|gpucache|gpu_cache|media cache|media_cache|webcache(?:_\d+)?|web_cache|cefcache|htmlcache|browsercache|cachestorage|httpcache|disk_cache|diskcache|filecache|imagecache|imgcache|image_cache|videocache|audiocache|assetcache|asset_cache|resourcecache|tempcache|downloadcache|updatecache|updater|autoupdate|update_tmp|prerender)$/i

// Directories where even a "Cache" subfolder must never be auto-discovered by AI
// (system components, shader caches, IDE indexes, chat data roots, etc.).
const DENIED_PATH_SEGMENTS = new Set([
  'windows',
  'microsoft',
  'temp',
  'tmp',
  'packages',
  'nvidia',
  'amd',
  'ati',
  'intel',
  'd3dscache',
  'directx',
  'jetbrains',
  'androidstudio',
  'google',
  'mozilla',
  'crashdumps',
  'shader',
  'shaders',
  'shadercache',
  'dxcache',
  'glcache',
  'vkcache',
  'oglcache',
  'grshadercache',
  'graphitedawncache',
  'dawncache',
  'cacheddata',
  'xwechat',
  'wechat',
  'wechatappstore',
  'wxwork',
  'qq',
  'ntqq',
  'documents',
  'desktop',
  'downloads',
  'onedrive',
  'programs',
  'squirreltemp',
  'elevateddiagnostics',
  'trashvoid'
])

function normalizeTemplate(value) {
  return String(value || '').trim().replace(/\//g, '\\').replace(/\\+$/, '')
}

function normalizeKey(value) {
  return normalizeTemplate(value).toLowerCase()
}

function sanitizeSlug(value, fallback = 'app') {
  const slug = String(value || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 28)
  return slug || fallback
}

function isSafeCustomCacheTemplate(template) {
  const normalized = normalizeTemplate(template)
  if (!normalized || normalized.includes('..') || normalized.includes('*') || normalized.includes('?')) return false
  const isAppDataRoot = /^(%APPDATA%|%LOCALAPPDATA%)\\/i.test(normalized)
  const isLocalLowRoot = /^%PROFILE%\\AppData\\LocalLow\\/i.test(normalized)
  if (!isAppDataRoot && !isLocalLowRoot) return false
  const segments = normalized.split('\\').filter(Boolean)
  // Expect [%APPDATA%|%LOCALAPPDATA%, AppFolder, ..., CacheLeaf] (3..7 segments)
  // or [%PROFILE%, AppData, LocalLow, VendorFolder, ..., CacheLeaf] (5..8 segments)
  const startIndex = isLocalLowRoot ? 3 : 1
  const minSegments = isLocalLowRoot ? 5 : 3
  const maxSegments = isLocalLowRoot ? 8 : 7
  if (segments.length < minSegments || segments.length > maxSegments) return false
  const leaf = segments[segments.length - 1]
  if (!SAFE_CACHE_LEAF_RE.test(leaf)) return false
  for (let i = startIndex; i < segments.length; i++) {
    const seg = segments[i]
    const lower = seg.toLowerCase()
    if (!seg || seg === '.' || seg === '..') return false
    if (DENIED_PATH_SEGMENTS.has(lower)) return false
    if (lower.includes('shader')) return false
    if (lower.includes('wechat') || lower.includes('wxwork')) return false
  }
  return true
}

function templatesOverlap(leftTemplate, rightTemplate) {
  const left = normalizeKey(leftTemplate)
  const right = normalizeKey(rightTemplate)
  if (!left || !right) return false
  return left === right || left.startsWith(`${right}\\`) || right.startsWith(`${left}\\`)
}

function sanitizeProcessNames(processNames) {
  if (!Array.isArray(processNames)) return []
  const seen = new Set()
  const out = []
  for (const raw of processNames) {
    const name = String(raw || '').trim()
    if (!/^[a-z0-9][a-z0-9 ._-]{0,60}\.exe$/i.test(name)) continue
    const key = name.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    out.push(name)
    if (out.length >= 6) break
  }
  return out
}

function todayStamp() {
  const now = new Date()
  const pad = n => String(n).padStart(2, '0')
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`
}

function buildCustomCleanupRule({
  appKey,
  appName,
  label,
  template,
  what,
  result,
  processNames = [],
  reviewedAt = todayStamp()
}) {
  const cleanTemplate = normalizeTemplate(template)
  if (!isSafeCustomCacheTemplate(cleanTemplate)) {
    throw new Error('该目录不符合自定义缓存安全边界。')
  }
  const segments = cleanTemplate.split('\\').filter(Boolean)
  const isLocalLow = /^%PROFILE%\\AppData\\LocalLow\\/i.test(cleanTemplate)
  const appIndex = isLocalLow ? 3 : 1
  const appSlug = sanitizeSlug(appKey || segments[appIndex], 'custom')
  const leafSlug = sanitizeSlug(segments.slice(appIndex + 1).join('-'), 'cache')
  const rootPrefix = isLocalLow ? 'locallow' : (segments[0].toUpperCase() === '%APPDATA%' ? 'roaming' : 'local')
  const id = `ai.${appSlug}.${rootPrefix}-${leafSlug}`
  const safeAppName = String(appName || segments[appIndex] || '应用').trim().slice(0, 40)
  const safeLabel = String(label || `${safeAppName} 缓存`).trim().slice(0, 48)
  const safeWhat = String(what || `${safeAppName} 运行时保存的可重建缓存文件。`).trim().slice(0, 180)
  const safeResult = String(result || '不会删除账号、配置和个人文件，下次用到时会按需重新生成。').trim().slice(0, 180)
  const validProcesses = sanitizeProcessNames(processNames)

  const rule = {
    id,
    revision: 1,
    label: safeLabel,
    category: 'app-cache',
    risk: 'caution',
    minAgeHours: 24,
    target: {
      template: cleanTemplate,
      operation: 'delete-children'
    },
    ...(validProcesses.length ? { processNames: validProcesses, requiresSoftwareClosed: true } : {}),
    what: safeWhat,
    result: safeResult,
    plainSummary: `${safeWhat}确认关闭对应软件后可清理，不影响个人数据。`,
    source: {
      name: 'AI 助手发现并经本地安全规则核验',
      url: 'https://trashvoid.local/ai-discovered-cache',
      license: 'User-approved local custom rule'
    },
    tested: {
      platform: 'Windows 10/11 x64',
      product: safeAppName,
      versionRange: '本机 AI 发现并经安全规则核验',
      method: '本地 AppData 白名单目录扫描 + AI 用途定性 + 敏感路径硬门禁',
      status: 'verified',
      reviewedAt
    },
    samples: {
      positive: [`${cleanTemplate}\\cache_entry_001.dat`],
      negative: ['%PROFILE%\\Documents\\personal.docx']
    },
    aiDiscovered: true,
    appKey: appSlug,
    appName: safeAppName
  }

  return validateCustomCleanupRule(rule)
}

function validateCustomCleanupRule(rule, existingRules = []) {
  if (!rule || typeof rule !== 'object') throw new Error('规则格式无效。')
  if (!String(rule.id || '').startsWith('ai.')) throw new Error('自定义规则必须使用 ai. 前缀。')
  if (rule.risk !== 'caution') throw new Error('AI 发现的缓存规则只能归入可选（caution）。')
  if (rule.category !== 'app-cache') throw new Error('AI 发现的规则仅支持应用缓存类型。')
  if (rule.target?.operation !== 'delete-children') throw new Error('AI 发现的规则仅支持清理目录子项。')
  if (!Number.isInteger(rule.minAgeHours) || rule.minAgeHours < 24) throw new Error('AI 发现的规则至少保留 24 小时内的新文件。')
  if (!isSafeCustomCacheTemplate(rule.target.template)) throw new Error('目标目录未通过自定义缓存安全边界检查。')
  if (!isDailyCleanupCandidate({ ruleId: rule.id, ruleCategory: rule.category })) throw new Error('该缓存类型不适合加入日常清理。')

  validateRule(rule)

  for (const existing of existingRules || []) {
    if (!existing?.target?.template) continue
    if (existing.id === rule.id) throw new Error(`规则已存在：${rule.id}`)
    if (templatesOverlap(existing.target.template, rule.target.template)) {
      throw new Error('该目录已被现有清理规则覆盖。')
    }
  }
  return rule
}

function rulesFilePath(userDataDir) {
  return path.join(userDataDir, CUSTOM_RULES_FILENAME)
}

async function readCustomCleanupRules(userDataDir, existingRules = []) {
  if (!userDataDir) return []
  let raw
  try {
    raw = JSON.parse(await fs.readFile(rulesFilePath(userDataDir), 'utf8'))
  } catch (error) {
    if (error.code === 'ENOENT' || error instanceof SyntaxError) return []
    throw error
  }
  if (!raw || raw.schemaVersion !== 1 || !Array.isArray(raw.rules)) return []
  const accepted = []
  for (const item of raw.rules) {
    if (accepted.length >= MAX_CUSTOM_RULES) break
    try {
      accepted.push(validateCustomCleanupRule(item, [...existingRules, ...accepted]))
    } catch {}
  }
  return accepted
}

async function writeCustomCleanupRules(userDataDir, rules) {
  await fs.mkdir(userDataDir, { recursive: true })
  const target = rulesFilePath(userDataDir)
  const temp = `${target}.${randomUUID()}.tmp`
  const payload = { schemaVersion: 1, updatedAt: new Date().toISOString(), rules }
  try {
    await fs.writeFile(temp, JSON.stringify(payload, null, 2), { flag: 'wx', mode: 0o600 })
    await fs.rename(temp, target)
  } finally {
    await fs.unlink(temp).catch((error) => { if (error.code !== 'ENOENT') throw error })
  }
  return rules
}

async function saveCustomCleanupRules(userDataDir, incomingRules = [], existingBundledRules = []) {
  const current = await readCustomCleanupRules(userDataDir, existingBundledRules)
  const merged = [...current]
  const added = []
  for (const raw of incomingRules || []) {
    if (merged.length >= MAX_CUSTOM_RULES) break
    const candidate = raw?.target?.template
      ? buildCustomCleanupRule({
          appKey: raw.appKey,
          appName: raw.appName || raw.tested?.product,
          label: raw.label,
          template: raw.target.template,
          what: raw.what,
          result: raw.result,
          processNames: raw.processNames
        })
      : buildCustomCleanupRule(raw)
    try {
      validateCustomCleanupRule(candidate, [...existingBundledRules, ...merged])
      merged.push(candidate)
      added.push(candidate)
    } catch {}
  }
  await writeCustomCleanupRules(userDataDir, merged)
  return { rules: merged, added }
}

async function removeCustomCleanupRule(userDataDir, ruleId, existingBundledRules = []) {
  const current = await readCustomCleanupRules(userDataDir, existingBundledRules)
  const next = current.filter((rule) => rule.id !== ruleId)
  await writeCustomCleanupRules(userDataDir, next)
  return next
}

module.exports = {
  CUSTOM_RULES_FILENAME,
  SAFE_CACHE_LEAF_RE,
  isSafeCustomCacheTemplate,
  templatesOverlap,
  buildCustomCleanupRule,
  validateCustomCleanupRule,
  readCustomCleanupRules,
  writeCustomCleanupRules,
  saveCustomCleanupRules,
  removeCustomCleanupRule
}
