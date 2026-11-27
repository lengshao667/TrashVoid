const fsp = require('node:fs/promises')
const path = require('node:path')
const { explainFile } = require('./file-explainer')
const { localReviewReason } = require('./cleanup-semantic-guard')
const {
  SAFE_CACHE_LEAF_RE,
  isSafeCustomCacheTemplate,
  templatesOverlap,
  buildCustomCleanupRule,
  validateCustomCleanupRule
} = require('./custom-cleanup-rules')

const DEFAULT_MIN_BYTES = 15 * 1024 * 1024
const DEFAULT_MAX_CANDIDATES = 12
const MAX_SCAN_DEPTH = 3
const MAX_FILES_PER_CANDIDATE = 6000
const MIN_AGE_MS = 24 * 3600 * 1000
const PER_CANDIDATE_BUDGET_MS = 1200

function checkAborted(signal) {
  if (signal?.aborted) throw Object.assign(new Error('已取消 AI 发现缓存。'), { code: 'ABORT_ERR' })
}

async function measureEligibleCacheDir(realDir, template, signal) {
  const startedAt = Date.now()
  const cutoff = startedAt - MIN_AGE_MS
  let bytes = 0
  let fileCount = 0
  let visited = 0
  let blockedPersonalCount = 0
  const extCounts = new Map()
  const queue = [realDir]

  while (queue.length && visited < MAX_FILES_PER_CANDIDATE && Date.now() - startedAt < PER_CANDIDATE_BUDGET_MS) {
    checkAborted(signal)
    const dir = queue.shift()
    let entries
    try {
      entries = await fsp.readdir(dir, { withFileTypes: true })
    } catch {
      continue
    }
    for (const entry of entries) {
      if (visited >= MAX_FILES_PER_CANDIDATE || Date.now() - startedAt >= PER_CANDIDATE_BUDGET_MS) break
      const fullPath = path.join(dir, entry.name)
      if (entry.isSymbolicLink()) continue
      if (entry.isDirectory()) {
        queue.push(fullPath)
        continue
      }
      if (!entry.isFile()) continue
      visited++
      let stat
      try {
        stat = await fsp.lstat(fullPath)
      } catch {
        continue
      }
      if (stat.isSymbolicLink() || !stat.isFile()) continue
      if (stat.mtimeMs > cutoff) continue

      const explanation = explainFile({ name: entry.name, path: fullPath, type: 'cache' })
      if (localReviewReason({ ruleId: 'ai.discovery-probe', risk: 'caution', path: fullPath, explanationKind: explanation.kind })) {
        blockedPersonalCount++
        continue
      }
      bytes += stat.size
      fileCount++
      const ext = path.extname(entry.name).toLowerCase() || '(无后缀)'
      extCounts.set(ext, (extCounts.get(ext) || 0) + 1)
    }
  }

  // If a candidate folder contains suspicious personal documents/keys, reject it completely.
  if (blockedPersonalCount > 0) return { bytes: 0, fileCount: 0, topExtensions: [], rejectedPersonal: true }

  const topExtensions = [...extCounts.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 5)
    .map(([ext]) => ext)

  return { bytes, fileCount, topExtensions, rejectedPersonal: false, template }
}

function matchInstalledApp(appFolder, installedApps = []) {
  const needle = String(appFolder || '').toLowerCase().replace(/[^a-z0-9\u4e00-\u9fa5]/g, '')
  if (!needle || needle.length < 2) return null
  for (const app of installedApps || []) {
    const name = String(app?.name || '')
    const norm = name.toLowerCase().replace(/[^a-z0-9\u4e00-\u9fa5]/g, '')
    if (!norm) continue
    if (norm === needle || norm.includes(needle) || (needle.length >= 4 && needle.includes(norm))) {
      return {
        name,
        publisher: String(app?.publisher || '').slice(0, 60)
      }
    }
  }
  return null
}

async function scanLocalCacheCandidates({
  environment = process.env,
  existingRules = [],
  installedApps = [],
  minBytes = DEFAULT_MIN_BYTES,
  maxCandidates = DEFAULT_MAX_CANDIDATES,
  signal
} = {}) {
  const roots = [
    { placeholder: '%APPDATA%', dir: environment.APPDATA },
    { placeholder: '%LOCALAPPDATA%', dir: environment.LOCALAPPDATA }
  ].filter((entry) => typeof entry.dir === 'string' && entry.dir.trim())

  const existingTemplates = (existingRules || []).map((rule) => rule?.target?.template).filter(Boolean)
  const found = []

  async function walk(basePlaceholder, baseDir, relParts, depth) {
    checkAborted(signal)
    if (depth > MAX_SCAN_DEPTH) return
    const currentDir = relParts.length ? path.join(baseDir, ...relParts) : baseDir
    let entries
    try {
      entries = await fsp.readdir(currentDir, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      checkAborted(signal)
      if (!entry.isDirectory() || entry.isSymbolicLink()) continue
      const nextRel = [...relParts, entry.name]
      const template = `${basePlaceholder}\\${nextRel.join('\\')}`
      if (existingTemplates.some((existing) => templatesOverlap(existing, template))) continue

      if (nextRel.length >= 2 && SAFE_CACHE_LEAF_RE.test(entry.name)) {
        if (!isSafeCustomCacheTemplate(template)) continue
        const fullDir = path.join(baseDir, ...nextRel)
        const stats = await measureEligibleCacheDir(fullDir, template, signal)
        if (!stats.rejectedPersonal && stats.bytes >= minBytes && stats.fileCount > 0) {
          const matched = matchInstalledApp(nextRel[0], installedApps)
          found.push({
            template,
            realPath: fullDir,
            appFolder: nextRel[0],
            leafName: entry.name,
            bytes: stats.bytes,
            fileCount: stats.fileCount,
            topExtensions: stats.topExtensions,
            matchedApp: matched?.name || '',
            matchedPublisher: matched?.publisher || ''
          })
        }
        // Do not recurse inside an already-matched cache directory
        continue
      }

      if (depth < MAX_SCAN_DEPTH) {
        // Quick skip of obvious non-app/denied top folders to keep scan fast
        const lower = entry.name.toLowerCase()
        if (nextRel.length === 1 && ['microsoft', 'temp', 'packages', 'nvidia', 'amd', 'intel', 'jetbrains', 'google', 'mozilla', 'd3dscache', 'crashdumps', 'programs', 'squirreltemp', 'trashvoid'].includes(lower)) {
          continue
        }
        await walk(basePlaceholder, baseDir, nextRel, depth + 1)
      }
    }
  }

  for (const root of roots) {
    await walk(root.placeholder, root.dir, [], 0)
  }

  // Deduplicate nested overlaps, preferring parent cache folder
  found.sort((a, b) => a.template.length - b.template.length)
  const deduped = []
  for (const item of found) {
    if (deduped.some((kept) => templatesOverlap(kept.template, item.template))) continue
    deduped.push(item)
  }

  deduped.sort((a, b) => b.bytes - a.bytes)
  return deduped.slice(0, maxCandidates).map((item, index) => ({
    id: `c${index + 1}`,
    ...item
  }))
}

function buildCacheDiscoveryPrompt(candidates) {
  const sanitized = candidates.map((item) => ({
    id: item.id,
    appFolder: item.appFolder,
    template: item.template,
    sizeMB: Number((item.bytes / (1024 * 1024)).toFixed(1)),
    fileCount: item.fileCount,
    topExtensions: item.topExtensions,
    matchedApp: item.matchedApp || undefined
  }))

  return [
    '你是 Windows 磁盘清理安全审查助手。以下候选目录均已由 TrashVoid 在本机 AppData 下筛选并脱敏（不含用户名和个人文件名）。',
    '请逐项判断是否适合加入「日常清理 → 可选（默认不勾选、仅清理 24 小时前文件、移入回收站）」。',
    '严格拒绝（approve 设为 false）以下类型：',
    '1. 显卡/图形着色器缓存或清理后会导致明显卡顿重建的索引缓存；',
    '2. 可能混有登录态、账号配置、数据库、聊天记录、工程草稿、离线下载影视/音乐的目录；',
    '3. 你不确定属于什么软件或不确定删后影响的目录。',
    '仅对明确属于可安全重建的普通软件界面/网页/资源/更新缓存设为 approve: true。',
    '请只输出一个合法 JSON 数组，不要输出任何额外解释或 Markdown。格式如下：',
    '[{"id":"c1","approve":true,"appKey":"notion","appName":"Notion","label":"Notion 界面缓存","what":"一句话说明存的是什么","result":"一句话说明删了会怎样（不影响账号与数据）","processNames":["Notion.exe"],"reason":"简短判断依据"}]',
    '注意：id 必须严格来自输入列表，禁止编造新路径或新 id；appKey 用小写英文字母或连字符；label 用通俗中文且不超过 20 字。',
    JSON.stringify(sanitized)
  ].join('\n')
}

function extractJsonArray(text) {
  const raw = String(text || '').trim()
  if (!raw) return { ok: false, items: [] }
  const fenced = raw.match(/```(?:json)?\s*([\s\S]*?)```/i)
  const candidate = fenced ? fenced[1].trim() : raw

  const tryParse = slice => {
    try {
      const parsed = JSON.parse(slice)
      if (Array.isArray(parsed)) return { ok: true, items: parsed }
      if (parsed && typeof parsed === 'object') {
        for (const key of ['items', 'results', 'caches', 'rules', 'data']) {
          if (Array.isArray(parsed[key])) return { ok: true, items: parsed[key] }
        }
        if (typeof parsed.id === 'string') return { ok: true, items: [parsed] }
      }
    } catch {}
    return null
  }

  const direct = tryParse(candidate)
  if (direct) return direct

  const arrStart = candidate.indexOf('[')
  const arrEnd = candidate.lastIndexOf(']')
  if (arrStart >= 0 && arrEnd > arrStart) {
    const arrParsed = tryParse(candidate.slice(arrStart, arrEnd + 1))
    if (arrParsed) return arrParsed
  }

  const objStart = candidate.indexOf('{')
  const objEnd = candidate.lastIndexOf('}')
  if (objStart >= 0 && objEnd > objStart) {
    const objParsed = tryParse(candidate.slice(objStart, objEnd + 1))
    if (objParsed) return objParsed
  }

  return { ok: false, items: [] }
}

function parseAndValidateAiDiscoveryReply(rawText, candidates = [], existingRules = []) {
  const byId = new Map(candidates.map((item) => [item.id, item]))
  const extracted = extractJsonArray(rawText)
  if (candidates.length > 0 && !extracted.ok) {
    throw new Error('AI 助手返回的审查结果格式无法解析，请重试或切换其他 AI 助手。')
  }
  const parsed = extracted.items
  const approved = []
  const rejected = []
  const seenIds = new Set()

  for (const verdict of parsed) {
    if (!verdict || typeof verdict !== 'object') continue
    const id = String(verdict.id || '').trim()
    if (!id || seenIds.has(id) || !byId.has(id)) continue
    seenIds.add(id)
    const candidate = byId.get(id)

    if (verdict.approve !== true) {
      rejected.push({
        candidateId: id,
        template: candidate.template,
        appFolder: candidate.appFolder,
        bytes: candidate.bytes,
        reason: String(verdict.reason || 'AI 建议暂不加入日常清理').slice(0, 120)
      })
      continue
    }

    try {
      const rule = buildCustomCleanupRule({
        appKey: verdict.appKey || candidate.appFolder,
        appName: verdict.appName || candidate.matchedApp || candidate.appFolder,
        label: verdict.label,
        template: candidate.template,
        what: verdict.what,
        result: verdict.result,
        processNames: verdict.processNames
      })
      validateCustomCleanupRule(rule, [...existingRules, ...approved.map((item) => item.rule)])
      approved.push({
        candidateId: id,
        ruleId: rule.id,
        appKey: rule.appKey,
        appName: rule.appName,
        label: rule.label,
        template: rule.target.template,
        path: candidate.realPath,
        bytes: candidate.bytes,
        fileCount: candidate.fileCount,
        what: rule.what,
        result: rule.result,
        reason: String(verdict.reason || '').slice(0, 120),
        processNames: rule.processNames || [],
        rule
      })
    } catch (error) {
      rejected.push({
        candidateId: id,
        template: candidate.template,
        appFolder: candidate.appFolder,
        bytes: candidate.bytes,
        reason: `本地安全门禁拦截：${error.message}`
      })
    }
  }

  if (candidates.length > 0 && parsed.length > 0 && seenIds.size === 0) {
    throw new Error('AI 助手返回的结果未匹配到本机候选目录，请重试或切换其他 AI 助手。')
  }

  return { approved, rejected }
}

module.exports = {
  DEFAULT_MIN_BYTES,
  scanLocalCacheCandidates,
  buildCacheDiscoveryPrompt,
  parseAndValidateAiDiscoveryReply
}
