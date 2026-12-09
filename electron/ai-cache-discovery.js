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

const DEFAULT_MIN_BYTES = 5 * 1024 * 1024
const DEFAULT_MAX_CANDIDATES = 24
const MAX_SCAN_DEPTH = 5
const MAX_FILES_PER_CANDIDATE = 25000
const MIN_AGE_MS = 24 * 3600 * 1000
const SEVEN_DAYS_MS = 7 * 24 * 3600 * 1000
const PER_CANDIDATE_BUDGET_MS = 3000
const STAT_CONCURRENCY = 32

// Public well-known desktop software directory aliases so AI receives an accurate
// canonical app name without ever exposing arbitrary/private local folder names.
const KNOWN_APP_DIRECTORY_ALIASES = new Map([
  ['antigravity', { name: 'Antigravity', publisher: 'Google' }],
  ['cursor', { name: 'Cursor', publisher: 'Anysphere' }],
  ['windsurf', { name: 'Windsurf', publisher: 'Codeium' }],
  ['claude', { name: 'Claude Desktop', publisher: 'Anthropic' }],
  ['notion', { name: 'Notion', publisher: 'Notion Labs' }],
  ['obsidian', { name: 'Obsidian', publisher: 'Obsidian' }],
  ['figma', { name: 'Figma', publisher: 'Figma' }],
  ['postman', { name: 'Postman', publisher: 'Postman' }],
  ['slack', { name: 'Slack', publisher: 'Slack Technologies' }],
  ['discord', { name: 'Discord', publisher: 'Discord Inc.' }],
  ['githubdesktop', { name: 'GitHub Desktop', publisher: 'GitHub' }],
  ['spotify', { name: 'Spotify', publisher: 'Spotify' }],
  ['epicgameslauncher', { name: 'Epic Games Launcher', publisher: 'Epic Games' }],
  ['epicgames', { name: 'Epic Games', publisher: 'Epic Games' }],
  ['battlenet', { name: 'Battle.net', publisher: 'Blizzard' }],
  ['riotgames', { name: 'Riot Client', publisher: 'Riot Games' }],
  ['ubisoftgamelauncher', { name: 'Ubisoft Connect', publisher: 'Ubisoft' }],
  ['wegame', { name: 'WeGame', publisher: 'Tencent' }],
  ['mihoyo', { name: '米哈游启动器', publisher: 'miHoYo' }],
  ['hoyoplay', { name: 'HoYoPlay', publisher: 'miHoYo' }],
  ['kurogame', { name: '库洛游戏', publisher: 'Kuro Games' }],
  ['larkshell', { name: '飞书', publisher: 'ByteDance' }],
  ['kingsoft', { name: 'WPS Office', publisher: 'Kingsoft' }],
  ['baidunetdisk', { name: '百度网盘', publisher: 'Baidu' }],
  ['quarkclouddrive', { name: '夸克网盘', publisher: 'Quark' }],
  ['adrive', { name: '阿里云盘', publisher: 'Alibaba' }],
  ['jianyingpro', { name: '剪映专业版', publisher: 'ByteDance' }],
  ['capcut', { name: 'CapCut', publisher: 'ByteDance' }],
  ['kook', { name: 'KOOK 语音', publisher: 'KOOK' }],
  ['coze', { name: 'Coze 扣子', publisher: 'ByteDance' }],
  ['doubao', { name: '豆包', publisher: 'ByteDance' }],
  ['bilibili', { name: '哔哩哔哩', publisher: 'Bilibili' }],
  ['dingtalk', { name: '钉钉', publisher: 'Alibaba' }],
  ['netease', { name: '网易软件', publisher: 'NetEase' }],
  ['cloudmusic', { name: '网易云音乐', publisher: 'NetEase' }],
  ['thundernetwork', { name: '迅雷', publisher: 'Xunlei' }],
  ['thunder', { name: '迅雷', publisher: 'Xunlei' }],
  ['xlgame', { name: '迅雷游戏', publisher: 'Xunlei' }],
  ['xunlei', { name: '迅雷', publisher: 'Xunlei' }],
  ['officeplus', { name: 'OfficePLUS', publisher: 'Microsoft' }],
  ['小云雀', { name: '小云雀', publisher: 'ByteDance' }],
  ['qqmusic', { name: 'QQ 音乐', publisher: 'Tencent' }],
  ['kugou', { name: '酷狗音乐', publisher: 'Kugou' }],
  ['devicecenter', { name: '联想电脑管家', publisher: 'Lenovo' }],
  ['lenovo', { name: '联想软件', publisher: 'Lenovo' }],
  ['clashverge', { name: 'Clash Verge', publisher: 'Clash Verge' }],
  ['iogithubclashvergerevclashvergerev', { name: 'Clash Verge', publisher: 'Clash Verge' }],
  ['chatboxapp', { name: 'Chatbox', publisher: 'Chatbox' }],
  ['xyzchatboxappapp', { name: 'Chatbox', publisher: 'Chatbox' }],
  ['360se6', { name: '360 安全浏览器', publisher: '360' }],
  ['sogouexplorer', { name: '搜狗浏览器', publisher: 'Sogou' }],
  ['unity', { name: 'Unity', publisher: 'Unity Technologies' }],
  ['unrealengine', { name: 'Unreal Engine', publisher: 'Epic Games' }],
  ['blenderfoundation', { name: 'Blender', publisher: 'Blender Foundation' }],
  ['adobe', { name: 'Adobe', publisher: 'Adobe' }],
  ['autodesk', { name: 'Autodesk', publisher: 'Autodesk' }],
  ['vmware', { name: 'VMware', publisher: 'VMware' }],
  ['docker', { name: 'Docker Desktop', publisher: 'Docker' }]
])

function detectCacheStructure(relParts, seenSubdirs, seenFileNames) {
  const joined = relParts.map(s => String(s || '').toLowerCase()).join('/')
  const leaf = String(relParts[relParts.length - 1] || '').toLowerCase()
  if (joined.includes('ebwebview')) return 'webview2-cache'
  if (joined.includes('cefcache') || joined.includes('/cef/') || leaf === 'cefcache' || leaf === 'htmlcache') return 'cef-cache'
  if (/^(?:updatecache|updater|autoupdate|update_tmp)$/.test(leaf)) return 'updater-cache'
  if (/^(?:imagecache|imgcache|image_cache|videocache|audiocache|media cache|media_cache|prerender)$/.test(leaf)) return 'media-cache'
  if (seenSubdirs.has('cache_data') || (seenFileNames.has('index') && seenFileNames.has('data_0'))
      || /^(?:code cache|code_cache|gpucache|gpu_cache|webcache(?:_\d+)?|web_cache|browsercache|cachestorage|cache_data)$/.test(leaf)) {
    return 'chromium-webcache'
  }
  return 'generic-cache'
}

function checkAborted(signal) {
  if (signal?.aborted) throw Object.assign(new Error('已取消 AI 发现垃圾。'), { code: 'ABORT_ERR' })
}

async function measureEligibleCacheDir(realDir, template, relParts, signal) {
  const startedAt = Date.now()
  const cutoff = startedAt - MIN_AGE_MS
  const cutoff7d = startedAt - SEVEN_DAYS_MS
  let bytes = 0
  let fileCount = 0
  let olderThan7dCount = 0
  let visited = 0
  const rejected = { bytes: 0, fileCount: 0, topExtensions: [], eligible: false }
  let fullyInspected = true
  const extCounts = new Map()
  const seenSubdirs = new Set()
  const seenFileNames = new Set()
  const queue = [realDir]
  const inside = target => {
    const relative = path.relative(realDir, target)
    return relative === '' || (relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative))
  }

  while (queue.length && visited < MAX_FILES_PER_CANDIDATE && Date.now() - startedAt < PER_CANDIDATE_BUDGET_MS) {
    checkAborted(signal)
    const dir = queue.shift()
    let entries
    try {
      const dirStat = await fsp.lstat(dir)
      if (!dirStat.isDirectory() || dirStat.isSymbolicLink() || !inside(await fsp.realpath(dir))) return rejected
      entries = await fsp.readdir(dir, { withFileTypes: true })
    } catch {
      return rejected
    }
    const fileEntries = []
    for (const entry of entries) {
      if (visited >= MAX_FILES_PER_CANDIDATE || Date.now() - startedAt >= PER_CANDIDATE_BUDGET_MS) {
        fullyInspected = false
        break
      }
      visited++
      if (entry.isSymbolicLink()) return rejected
      const fullPath = path.join(dir, entry.name)
      if (entry.isDirectory()) {
        seenSubdirs.add(entry.name.toLowerCase())
        queue.push(fullPath)
        continue
      }
      if (!entry.isFile()) return rejected
      if (seenFileNames.size < 32) seenFileNames.add(entry.name.toLowerCase())
      fileEntries.push({ name: entry.name, fullPath })
    }
    if (!fullyInspected) break

    // Inspect child files concurrently in bounded chunks so large caches (10k+ files) finish fast.
    for (let offset = 0; offset < fileEntries.length; offset += STAT_CONCURRENCY) {
      if (Date.now() - startedAt >= PER_CANDIDATE_BUDGET_MS) {
        fullyInspected = false
        break
      }
      checkAborted(signal)
      const chunk = fileEntries.slice(offset, offset + STAT_CONCURRENCY)
      const stats = await Promise.all(chunk.map(async item => {
        try {
          const stat = await fsp.lstat(item.fullPath)
          if (stat.isSymbolicLink() || !stat.isFile() || stat.nlink !== 1) return null
          const explanation = explainFile({ name: item.name, path: item.fullPath, type: 'cache' })
          if (localReviewReason({ ruleId: 'ai.discovery-probe', risk: 'caution', path: item.fullPath, explanationKind: explanation.kind })) return null
          return { item, stat }
        } catch {
          return null
        }
      }))
      if (stats.some(row => row === null)) return rejected
      for (const { item, stat } of stats) {
        if (stat.mtimeMs > cutoff) continue
        bytes += stat.size
        fileCount++
        if (stat.mtimeMs <= cutoff7d) olderThan7dCount++
        const ext = path.extname(item.name).toLowerCase() || '(无后缀)'
        extCounts.set(ext, (extCounts.get(ext) || 0) + 1)
      }
    }
  }

  // Never turn a partial inspection into a persistent folder-wide rule.
  if (!fullyInspected || queue.length) return rejected

  const topExtensions = [...extCounts.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 6)
    .map(([ext]) => ext)

  return {
    bytes,
    fileCount,
    olderThan7dRatio: fileCount > 0 ? Number((olderThan7dCount / fileCount).toFixed(2)) : 0,
    structureKind: detectCacheStructure(relParts, seenSubdirs, seenFileNames),
    topExtensions,
    eligible: true,
    template
  }
}

function matchInstalledApp(relPartsOrFolder, installedApps = []) {
  const rawParts = Array.isArray(relPartsOrFolder) ? relPartsOrFolder : [relPartsOrFolder]
  // Check more specific non-leaf segments first (e.g. "devicecenter" before "Lenovo"), then top folder.
  const segments = rawParts.filter(Boolean).reverse()
  for (const segment of segments) {
    const needle = String(segment || '').toLowerCase().replace(/[^a-z0-9\u4e00-\u9fa5]/g, '')
    if (!needle || needle.length < 2) continue
    for (const app of installedApps || []) {
      const name = String(app?.name || '')
      const publisher = String(app?.publisher || '')
      const installLoc = String(app?.installLocation || app?.path || '')
      const normName = name.toLowerCase().replace(/[^a-z0-9\u4e00-\u9fa5]/g, '')
      const normPub = publisher.toLowerCase().replace(/[^a-z0-9\u4e00-\u9fa5]/g, '')
      const normLoc = installLoc.toLowerCase().replace(/[^a-z0-9\u4e00-\u9fa5]/g, '')
      if (normName && (normName === needle || normName.includes(needle) || (needle.length >= 4 && needle.includes(normName)))) {
        return { name, publisher: publisher.slice(0, 60) }
      }
      if (needle.length >= 4 && normLoc && normLoc.includes(needle)) {
        return { name: name || segment, publisher: publisher.slice(0, 60) }
      }
      if (needle.length >= 4 && normPub && (normPub === needle || normPub.includes(needle))) {
        return { name: name || publisher, publisher: publisher.slice(0, 60) }
      }
    }
    if (KNOWN_APP_DIRECTORY_ALIASES.has(needle)) {
      return KNOWN_APP_DIRECTORY_ALIASES.get(needle)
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
    { placeholder: '%LOCALAPPDATA%', dir: environment.LOCALAPPDATA },
    ...(environment.USERPROFILE ? [{ placeholder: '%PROFILE%\\AppData\\LocalLow', dir: path.join(environment.USERPROFILE, 'AppData', 'LocalLow') }] : [])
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
        const stats = await measureEligibleCacheDir(fullDir, template, nextRel, signal)
        if (stats.eligible && stats.bytes >= minBytes && stats.fileCount > 0) {
          const matched = matchInstalledApp(nextRel.slice(0, -1), installedApps)
          found.push({
            template,
            realPath: fullDir,
            appFolder: nextRel[0],
            leafName: entry.name,
            depth: nextRel.length,
            bytes: stats.bytes,
            fileCount: stats.fileCount,
            olderThan7dRatio: stats.olderThan7dRatio,
            structureKind: stats.structureKind,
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
        if (nextRel.length === 1 && ['microsoft', 'temp', 'packages', 'nvidia', 'amd', 'intel', 'jetbrains', 'google', 'mozilla', 'd3dscache', 'crashdumps', 'programs', 'squirreltemp', 'trashvoid', 'node_modules'].includes(lower)) {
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

function buildCacheDiscoveryPrompt(candidates, extraLines = []) {
  const ordinaryExtensions = new Set([
    '.bin', '.cache', '.css', '.dat', '.gif', '.html', '.idx', '.jpeg', '.jpg', '.js', '.json',
    '.log', '.m4a', '.mp3', '.mp4', '.nupkg', '.pak', '.png', '.svg', '.tmp', '.ts', '.uc',
    '.webp', '.whl', '.woff2', '.crx'
  ])
  const sanitized = candidates.map((item) => {
    const root = /^%PROFILE%\\AppData\\LocalLow\\/i.test(item.template)
      ? 'locallow'
      : (/^%LOCALAPPDATA%\\/i.test(item.template) ? 'local' : 'roaming')
    const leaf = String(item.leafName || '').toLowerCase()
    const appDisplayName = String(item.matchedApp || '')
    const publisherName = String(item.matchedPublisher || '')
    const safeNameRe = /^[\p{L}\p{N}][\p{L}\p{N} ._()+-]{0,59}$/u
    return {
      id: item.id,
      scope: root,
      cacheType: SAFE_CACHE_LEAF_RE.test(leaf) ? leaf.replace(/^webcache_\d+$/, 'webcache') : 'cache',
      ...(item.structureKind ? { structureKind: item.structureKind } : {}),
      ...(Number.isInteger(item.depth) ? { depth: item.depth } : {}),
      sizeMB: Number((item.bytes / (1024 * 1024)).toFixed(1)),
      fileCount: item.fileCount,
      ...(Number.isFinite(item.olderThan7dRatio) ? { olderThan7dRatio: item.olderThan7dRatio } : {}),
      commonExtensions: (item.topExtensions || []).filter(ext => ordinaryExtensions.has(ext)),
      matchedApp: safeNameRe.test(appDisplayName) ? appDisplayName : undefined,
      matchedPublisher: safeNameRe.test(publisherName) ? publisherName : undefined
    }
  })

  return [
    '你是 Windows 磁盘清理安全审查助手。以下是 TrashVoid 在本地 AppData（Roaming / Local / LocalLow）完整预筛选并已通过敏感文件门禁的候选摘要，不包含原始路径、文件名或私有目录名；matchedApp / matchedPublisher 来自已安装软件清单与公开软件目录映射，structureKind 表示本地核验到的缓存框架类型（如 chromium-webcache、webview2-cache、cef-cache、updater-cache、media-cache）。',
    '请逐项判断是否适合加入「日常清理 → 可选（默认不勾选、仅清理 24 小时前文件、移入回收站）」。',
    '严格拒绝（approve 设为 false）以下类型：',
    '1. 显卡/图形着色器缓存或清理后会导致明显卡顿重建的 IDE 索引缓存；',
    '2. 可能混有登录态、账号配置、数据库、聊天记录、工程草稿、离线下载影视/音乐的目录；',
    '3. matchedApp 缺失且 structureKind 仅为 generic-cache、无法确认归属与安全性的目录。',
    '积极通过（approve 设为 true）：对于 matchedApp 明确且属于标准可重建缓存（chromium-webcache / webview2-cache / cef-cache / updater-cache / media-cache / 普通软件界面或资源缓存）的条目，应放心通过并给出准确的中文 label、what、result 与 processNames。',
    '请只输出一个合法 JSON 数组，不要输出任何额外解释或 Markdown。格式如下：',
    '[{"id":"c1","approve":true,"appKey":"notion","appName":"Notion","label":"Notion 界面缓存","what":"一句话说明存的是什么","result":"一句话说明删了会怎样（不影响账号与数据）","processNames":["Notion.exe"],"reason":"简短判断依据"}]',
    '注意：id 必须严格来自输入列表，禁止编造新路径或新 id；appKey 用小写英文字母或连字符；label 用通俗中文且不超过 20 字。',
    JSON.stringify(sanitized),
    ...extraLines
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
  const conflictingIds = new Set()
  const returnedIds = new Set()
  for (const verdict of parsed) {
    const id = typeof verdict?.id === 'string' ? verdict.id.trim() : ''
    if (!byId.has(id)) continue
    if (returnedIds.has(id)) conflictingIds.add(id)
    returnedIds.add(id)
  }

  for (const verdict of parsed) {
    if (!verdict || typeof verdict !== 'object') continue
    const id = typeof verdict.id === 'string' ? verdict.id.trim() : ''
    if (!id || seenIds.has(id) || !byId.has(id)) continue
    seenIds.add(id)
    const candidate = byId.get(id)

    if (conflictingIds.has(id) || verdict.approve !== true) {
      rejected.push({
        candidateId: id,
        template: candidate.template,
        appFolder: candidate.appFolder,
        bytes: candidate.bytes,
        reason: conflictingIds.has(id) ? 'AI 返回重复判定，未添加此目录。' : String(verdict.reason || 'AI 认为暂不适合日常清理').slice(0, 120)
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
  extractJsonArray,
  scanLocalCacheCandidates,
  buildCacheDiscoveryPrompt,
  parseAndValidateAiDiscoveryReply
}
