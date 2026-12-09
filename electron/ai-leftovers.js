'use strict'

const fs = require('node:fs/promises')
const path = require('node:path').win32
const os = require('node:os')
const { createHash } = require('node:crypto')
const { software } = require('./file-knowledge')
const { normalize, inside, noLinks, scanTree } = require('./uninstall-residue-policy')
const { inspectStoragePath } = require('./file-storage-state')
const { storageContext } = require('./cloud-storage')
const { extractJsonArray } = require('./ai-cache-discovery')
const { ownerInstalled, sameProduct, multiDriveStandardRoots, holdsProgramFiles, rootPath } = require('./historical-leftovers')

const DEFAULT_MIN_BYTES = 5 * 1024 * 1024
const DEFAULT_MAX_CANDIDATES = 18
const RECENT_UNKNOWN_MS = 7 * 24 * 60 * 60 * 1000
const SKIP_GENERIC_DIRS = /^(?:windows|windowsapps|common files|microsoft|temp|tmp|packages|nvidia|amd|ati|intel|d3dscache|crashdumps|elevateddiagnostics|programs|squirreltemp|trashvoid|node_modules|\.git|modelli?ng|internet explorer|windows defender|windows mail|windows media player|windows nt|windows photo viewer|windows powershell|windows security|msbuild|reference assemblies|dotnet|uninstall information|package cache|common|installed|updater)$/i
const MULTI_APP_VENDORS = new Set(['tencent', 'adobe', 'autodesk', 'netease', 'mihoyo', 'kingsoft', 'baidu', 'bytedance', 'lenovo', 'google', 'mozilla', 'epic games', 'riot games', 'ubisoft', 'electronic arts', 'thunder network', 'kingsoft'])
const SAVE_OR_DB_EXT = /\.(?:db|sqlite|sqlite3|ldb|sav|save|bak|mdb|accdb|wallet|kdbx?)$/i
const SAVE_OR_DB_SUBDIR = /^(?:saves?|savegames?|user data|local storage|indexeddb|databases?|profiles?|accounts?|chat|messages?|filestorage|projects?|worlds?)$/i
const SAFE_EXTENSION_RE = /^\.[a-z0-9_-]{1,16}$/i
const HIGH_SIGNAL_EXT = /\.(?:exe|dll|msi|ini|cfg|conf|json|xml|yaml|yml|toml|log|pak|pck|asar|uasset|unity3d|bundle|vpk|wad|mpq|dat|db|sqlite|sqlite3)$/i
const CLUE_CONFIG_EXT = /\.(?:json|ini|cfg|conf|xml|manifest|vdf|acf|toml|yaml|yml)$/i
const CLUE_JSON_RE = /"(?:productName|product_name|appName|app_name|applicationName|companyName|publisher|displayName|gameName|projectName|packageName|package_name|title|author|owner|vendor)"\s*:\s*"([^"\r\n]{2,64})"/ig
const CLUE_INI_RE = /^[ \t]*(?:ProductName|AppName|ApplicationName|CompanyName|Publisher|DisplayName|GameName|ProjectName|Title|Author)[ \t]*=[ \t]*([^\r\n]{2,64})/igm
const CLUE_XML_RE = /<(?:ProductName|AppName|CompanyName|Publisher|DisplayName|GameName|Title)>([^<\r\n]{2,64})</ig

async function readHeadText(filePath, filesystem, maxBytes = 4096) {
  if (typeof filesystem.open === 'function') {
    const handle = await filesystem.open(filePath, 'r')
    try {
      const buf = Buffer.allocUnsafe(maxBytes)
      const { bytesRead } = await handle.read(buf, 0, maxBytes, 0)
      return buf.subarray(0, bytesRead).toString('utf8')
    } finally {
      await handle.close()
    }
  }
  if (typeof filesystem.readFile === 'function') {
    const raw = await filesystem.readFile(filePath, 'utf8')
    return String(raw || '').slice(0, maxBytes)
  }
  return ''
}

async function extractProductClues(directory, measuredFiles, filesystem, hiddenNames) {
  const candidates = measuredFiles
    .filter(f => f?.path && Number(f.bytes) > 0 && Number(f.bytes) <= 256 * 1024 && CLUE_CONFIG_EXT.test(f.path))
    .map(f => ({ path: f.path, depth: path.relative(directory, f.path).split('\\').filter(Boolean).length, bytes: Number(f.bytes) }))
    .sort((a, b) => a.depth - b.depth || a.bytes - b.bytes)
    .slice(0, 3)
  const clues = []
  const seen = new Set()
  const addClue = raw => {
    if (clues.length >= 6) return
    const text = String(raw || '').replace(/^["']|["']$/g, '').trim()
    if (!text || text.length < 2 || /[\\/]|https?:\/\//i.test(text)) return
    const clean = sanitizePublicSegment(text, hiddenNames)
    if (!clean || clean === '<目录>' || clean.includes('<用户>') || clean.includes('<email>') || clean.includes('<id>') || clean.includes('<uuid>') || clean.includes('<hash>')) return
    const key = clean.toLowerCase()
    if (seen.has(key)) return
    seen.add(key)
    clues.push(clean)
  }
  for (const file of candidates) {
    if (clues.length >= 6) break
    let text = ''
    try { text = await readHeadText(file.path, filesystem) } catch { continue }
    if (!text || text.includes('\0')) continue
    for (const re of [CLUE_JSON_RE, CLUE_INI_RE, CLUE_XML_RE]) {
      re.lastIndex = 0
      let match
      while ((match = re.exec(text)) !== null) addClue(match[1])
    }
  }
  return clues
}

function accountNames(environment = process.env) {
  const names = new Set()
  if (environment.USERNAME) names.add(String(environment.USERNAME).toLowerCase())
  try {
    const homeParts = path.normalize(environment.USERPROFILE || os.homedir()).split('\\').filter(Boolean)
    if (homeParts.length) names.add(homeParts[homeParts.length - 1].toLowerCase())
  } catch {}
  return names
}

function scopeLabelForRoot(dirPath) {
  const lower = String(dirPath || '').toLowerCase()
  if (lower.includes('\\appdata\\roaming')) return 'AppData\\Roaming'
  if (lower.includes('\\appdata\\locallow')) return 'AppData\\LocalLow'
  if (lower.includes('\\appdata\\local')) return 'AppData\\Local'
  if (lower.includes('\\program files (x86)')) return 'Program Files (x86)'
  if (lower.includes('\\program files')) return 'Program Files'
  if (lower.includes('\\programdata')) return 'ProgramData'
  return 'Other'
}

function sanitizePublicSegment(name, hiddenNames) {
  let cleaned = String(name || '').replace(/[\0-\x1f\x7f<>:"/\\|?*]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 64)
  if (!cleaned) return '<目录>'
  if (hiddenNames.has(cleaned.toLowerCase())) return '<用户>'
  if (/^[a-z]:\\/i.test(cleaned)) return '<目录>'
  for (const hidden of hiddenNames) {
    if (hidden.length >= 3 && cleaned.toLowerCase().includes(hidden)) {
      cleaned = cleaned.replace(new RegExp(hidden.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'ig'), '<用户>')
    }
  }
  cleaned = cleaned
    .replace(/[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/ig, '<email>')
    .replace(/(?<![0-9a-f])[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(?![0-9a-f])/ig, '<uuid>')
    .replace(/(?<![0-9a-f])[0-9a-f]{24,}(?![0-9a-f])/ig, '<hash>')
    .replace(/(?<!\d)\d{8,}(?!\d)/g, '<id>')
  return cleaned || '<目录>'
}

async function scanUnknownLeftoverCandidates({
  registered,
  tracked = [],
  exclusions = [],
  environment = process.env,
  filesystem = fs,
  catalogue = software,
  storageProbe = inspectStoragePath,
  roots: explicitRoots,
  drives = [],
  now = Date.now,
  minBytes = DEFAULT_MIN_BYTES,
  maxCandidates = DEFAULT_MAX_CANDIDATES,
  maxDirectories = 4000,
  maxMs = 6000,
  signal
} = {}) {
  const check = () => { if (signal?.aborted) throw Object.assign(Error('AI 识别未知残留已取消。'), { code: 'ABORT_ERR' }) }
  check()
  if (!Array.isArray(registered)) throw new Error('安装清单未完整读取，无法安全扫描未知残留。')

  const baseInput = explicitRoots?.length
    ? explicitRoots
    : [
        environment.APPDATA,
        environment.LOCALAPPDATA,
        ...(environment.USERPROFILE ? [path.join(environment.USERPROFILE, 'AppData', 'LocalLow')] : []),
        environment.PROGRAMDATA,
        ...(environment.SYSTEMDRIVE ? [`${environment.SYSTEMDRIVE}\\`] : [])
      ].filter(Boolean)

  const roots = explicitRoots?.length
    ? [...new Set(baseInput.map(rootPath).filter(Boolean))]
    : multiDriveStandardRoots(baseInput, drives, environment)

  const rules = [...catalogue].sort((a, b) => b[0].length - a[0].length)
  const registeredLocations = registered.map(app => app.location).filter(Boolean)
  const excluded = dir => exclusions.some(rule => inside(dir, rule.path))
  const fromHistory = dir => tracked.some(record => record?.record?.location && inside(dir, record.record.location))
  const installedHere = dir => registeredLocations.some(loc => inside(dir, loc))
  const enclosesInstalled = dir => registeredLocations.some(loc => inside(loc, dir))

  const startedAt = now()
  const hiddenNames = accountNames(environment)
  const seen = new Set()
  const found = []
  let checked = 0
  let partial = false

  const queue = roots.map(root => ({ target: root, root, depth: 0 }))
  while (queue.length && checked < maxDirectories && now() - startedAt < maxMs) {
    check()
    const { target, root, depth } = queue.shift()
    if (excluded(target) || storageContext(target)) continue
    try {
      const st = await filesystem.lstat(target)
      if (!st.isDirectory() || st.isSymbolicLink()) continue
    } catch {
      continue
    }
    if (!await noLinks(target, { filesystem, storageProbe })) { partial = true; continue }

    let entries
    try {
      entries = await filesystem.readdir(target, { withFileTypes: true })
    } catch {
      partial = true
      continue
    }

    for (const entry of entries) {
      check()
      if (checked >= maxDirectories || now() - startedAt >= maxMs) { partial = true; break }
      checked++
      if (!entry.isDirectory() || entry.isSymbolicLink()) continue
      if (SKIP_GENERIC_DIRS.test(entry.name)) {
        // Multi-app vendors under skipped Microsoft/etc. stay skipped; expand known multi-app vendor folders only below.
        continue
      }
      const directory = path.join(target, entry.name)
      const normDir = normalize(directory)
      if (seen.has(normDir) || excluded(directory) || storageContext(directory)) continue
      if (fromHistory(directory) || installedHere(directory) || enclosesInstalled(directory)) continue

      let stat
      try { stat = await filesystem.lstat(directory) } catch { partial = true; continue }
      if (!stat.isDirectory() || stat.isSymbolicLink()) continue

      const relative = path.relative(root, directory).toLowerCase()
      const knownMatch = rules.find(([token]) => relative === token.toLowerCase() || relative.endsWith('\\' + token.toLowerCase()))
      if (knownMatch) continue
      if (tracked.some(record => record?.record?.name && sameProduct(entry.name, record.record.name))) continue

      // Check vendor/product match against registered apps directly
      if (ownerInstalled(entry.name, registered, catalogue)) continue

      // For known umbrella vendor directories (like Tencent, Adobe, Netease), inspect child app folders at depth 1
      if (depth === 0 && MULTI_APP_VENDORS.has(entry.name.toLowerCase())) {
        queue.push({ target: directory, root, depth: 1 })
        continue
      }

      if (/\\appdata\\/i.test(directory) && Number(stat.mtimeMs || 0) > now() - RECENT_UNKNOWN_MS) continue
      if (/\\program files(?: \(x86\))?$/i.test(path.dirname(directory)) && await holdsProgramFiles(directory, filesystem)) continue

      seen.add(normDir)
      const remainingMs = maxMs - (now() - startedAt)
      if (remainingMs <= 80) { partial = true; break }

      const measured = await scanTree(directory, {
        filesystem,
        storageProbe,
        useSharedIndex: false,
        maxEntries: 1500,
        maxMs: Math.min(200, remainingMs),
        now,
        signal
      })
      if (measured.missing || !measured.rootStamp) { partial ||= measured.partial; continue }
      const bytes = measured.files.reduce((sum, f) => sum + (Number(f.bytes) || 0), 0)
      if (bytes < minBytes || measured.files.length === 0) continue

      let latestMtimeMs = Number(stat.mtimeMs || 0)
      let hasDatabaseOrSaves = false
      const extCounts = new Map()
      for (const file of measured.files) {
        if (Number(file.mtimeMs) > latestMtimeMs) latestMtimeMs = Number(file.mtimeMs)
        const ext = path.extname(file.path || '').toLowerCase() || '(无后缀)'
        if (SAVE_OR_DB_EXT.test(ext)) hasDatabaseOrSaves = true
        extCounts.set(ext, (extCounts.get(ext) || 0) + 1)
      }
      if (/\\appdata\\/i.test(directory) && latestMtimeMs > now() - RECENT_UNKNOWN_MS) continue

      const childDirs = await filesystem.readdir(directory, { withFileTypes: true })
        .then(rows => rows.filter(r => r.isDirectory() && !r.isSymbolicLink()).slice(0, 8).map(r => r.name))
        .catch(() => [])
      if (childDirs.some(name => SAVE_OR_DB_SUBDIR.test(name))) hasDatabaseOrSaves = true

      const topExtensions = [...extCounts.entries()]
        .sort((a, b) => b[1] - a[1])
        .slice(0, 8)
        .map(([ext]) => ext)
        .filter(ext => ext === '(无后缀)' || (SAFE_EXTENSION_RE.test(ext) && ![...hiddenNames].some(h => h.length >= 3 && ext.includes(h))))

      const subfolderSet = new Set(childDirs.slice(0, 8).map(n => sanitizePublicSegment(n, hiddenNames)))
      const fileSamples = []
      const seenSamples = new Set()
      const scoredFiles = measured.files.map(file => {
        const rel = path.relative(directory, file.path || '')
        const parts = rel.split('\\').filter(Boolean)
        if (parts.length >= 3 && subfolderSet.size < 12) {
          subfolderSet.add(`${sanitizePublicSegment(parts[0], hiddenNames)}\\${sanitizePublicSegment(parts[1], hiddenNames)}`)
        }
        const base = parts[parts.length - 1] || ''
        const depthScore = parts.length <= 2 ? 20 : 0
        const extScore = HIGH_SIGNAL_EXT.test(base) ? 30 : 0
        return { base, depth: parts.length, bytes: Number(file.bytes) || 0, score: depthScore + extScore }
      }).sort((a, b) => b.score - a.score || a.depth - b.depth || b.bytes - a.bytes)
      for (const item of scoredFiles) {
        if (fileSamples.length >= 8) break
        const clean = sanitizePublicSegment(item.base, hiddenNames)
        if (!clean || clean === '<目录>' || clean === '<用户>' || seenSamples.has(clean.toLowerCase())) continue
        seenSamples.add(clean.toLowerCase())
        fileSamples.push(clean)
      }

      const folderLabel = depth > 0
        ? `${sanitizePublicSegment(path.basename(target), hiddenNames)}\\${sanitizePublicSegment(entry.name, hiddenNames)}`
        : sanitizePublicSegment(entry.name, hiddenNames)

      const productClues = await extractProductClues(directory, measured.files, filesystem, hiddenNames)

      found.push({
        path: directory,
        name: path.basename(directory),
        scope: scopeLabelForRoot(root),
        folderName: folderLabel,
        subfolders: [...subfolderSet].slice(0, 10),
        sampleFiles: fileSamples,
        productClues,
        topExtensions,
        hasDatabaseOrSaves,
        bytes,
        fileCount: measured.files.length,
        partial: measured.partial,
        idleDays: Math.max(1, Math.floor((now() - latestMtimeMs) / (24 * 3600 * 1000)))
      })
    }
  }

  found.sort((a, b) => b.bytes - a.bytes)
  const limited = found.slice(0, maxCandidates).map((item, idx) => ({ id: `u${idx + 1}`, ...item }))
  return { candidates: limited, totalMatched: found.length, checked, partial }
}

function buildLeftoverDiscoveryPrompt(candidates = []) {
  const sanitized = candidates.map(c => ({
    id: c.id,
    scope: c.scope,
    folderName: c.folderName,
    sizeMB: Number((c.bytes / (1024 * 1024)).toFixed(1)),
    fileCount: c.fileCount,
    idleDays: c.idleDays,
    subfolders: c.subfolders || [],
    sampleFiles: c.sampleFiles || [],
    productClues: c.productClues || [],
    topExtensions: c.topExtensions || [],
    hasDatabaseOrSaves: Boolean(c.hasDatabaseOrSaves)
  }))

  return [
    '你是 Windows 软件残留识别助手。以下是 TrashVoid 在本机标准应用数据/程序目录（AppData、ProgramData、Program Files）下初筛出的“未在已安装清单中找到、也不在已知规则库中”的陌生旧目录摘要。输入不包含真实磁盘盘符、用户名或完整文件路径。',
    '请综合 productClues（从目录配置文件提取的公开产品/厂商字段）、folderName、subfolders（含二级目录）、sampleFiles（脱敏后的代表性文件名）和 topExtensions，逐项判断它们大概率是什么软件/游戏留下的目录、包含什么内容、以及误删风险（low / medium / high）：',
    '- low：明显是网页/界面缓存、更新包残留或日志，即使删掉也不影响重要数据；',
    '- medium：常见桌面软件/游戏的数据目录，可能含设置、账号配置或缓存，需用户确认已卸载后再手动处理；',
    '- high：包含数据库/存档（hasDatabaseOrSaves=true），或者目录名不明确、不确定是不是便携版软件或重要个人数据。',
    '如果无法 100% 确定具体软件，但能根据目录结构、文件名或后缀判断最可能的软件或用途类型（例如游戏资源/大厅、Electron 缓存、某引擎数据），请在 owner 和 what 中给出最可能的推测并明确标注“推测”，同时将 riskLevel 设为 "high"；完全无任何线索时 owner 填 "未确认来源"、riskLevel 设为 "high"，严禁编造功能或保证安全。',
    '请只输出一个合法 JSON 数组，不要输出多余文字或 Markdown。格式：',
    '[{"id":"u1","owner":"软件名","category":"纯缓存|客户端残留|运行日志|数据配置|未确认目录","riskLevel":"low|medium|high","likelyUninstalled":true,"what":"一句话通俗说明这是什么软件留下的目录","reason":"一句话说明删了会怎样及建议"}]',
    '注意：id 必须严格来自输入列表，owner/what/reason 请使用简洁中文，不超过 60 字。',
    JSON.stringify(sanitized)
  ].join('\n')
}

function parseAiLeftoverReply(rawText, candidates = []) {
  const byId = new Map(candidates.map(c => [c.id, c]))
  const extracted = extractJsonArray(rawText)
  if (candidates.length > 0 && !extracted.ok) {
    throw new Error('AI 助手返回的残留识别结果格式无法解析，请重试或切换其他 AI 助手。')
  }

  const seen = new Set()
  const items = []
  for (const verdict of extracted.items) {
    if (!verdict || typeof verdict !== 'object') continue
    const id = typeof verdict.id === 'string' ? verdict.id.trim() : ''
    if (!id || seen.has(id) || !byId.has(id)) continue
    seen.add(id)
    const candidate = byId.get(id)

    let riskLevel = ['low', 'medium', 'high'].includes(verdict.riskLevel) ? verdict.riskLevel : 'medium'
    if (candidate.hasDatabaseOrSaves && riskLevel === 'low') riskLevel = 'medium'

    const owner = String(verdict.owner || '').replace(/[\r\n\0]/g, ' ').trim().slice(0, 48) || '未确认来源'
    const category = String(verdict.category || '').replace(/[\r\n\0]/g, ' ').trim().slice(0, 24) || 'AI 识别旧目录'
    const what = String(verdict.what || '').replace(/[\r\n\0]/g, ' ').trim().slice(0, 140)
      || `${owner} 可能留下的数据目录。`
    const reason = String(verdict.reason || '').replace(/[\r\n\0]/g, ' ').trim().slice(0, 160)
      || '本机未检测到对应安装记录；请先打开位置确认是否仍在用，再决定是否移入回收站。'

    const hashId = 'ai-leftover-' + createHash('sha256').update(normalize(candidate.path)).digest('hex').slice(0, 24)
    const riskHint = riskLevel === 'low'
      ? 'AI 评估风险较低（偏缓存或旧日志），仍请先打开目录确认后再手动处理。'
      : riskLevel === 'high'
        ? 'AI 提示风险较高或含存档/数据库，请务必打开核对后再决定。'
        : 'AI 提示需先确认已不再使用该软件，再决定是否手动清理。'

    items.push({
      id: hashId,
      name: candidate.name,
      owner,
      category,
      riskLevel,
      aiDiscovered: true,
      path: candidate.path,
      bytes: candidate.bytes,
      fileCount: candidate.fileCount,
      idleDays: candidate.idleDays,
      sizeUnknown: false,
      partial: candidate.partial,
      selectable: false,
      what,
      reason,
      evidence: [
        `AI 识别为「${owner}」· 分类：${category}`,
        `已超过 ${candidate.idleDays} 天无文件改动，且当前安装清单未找到对应应用`,
        ...(candidate.subfolders?.length ? [`子目录线索：${candidate.subfolders.slice(0, 4).join('、')}`] : [])
      ],
      handling: `默认保留 · ${riskHint}`
    })
  }

  if (candidates.length > 0 && extracted.items.length > 0 && seen.size === 0) {
    throw new Error('AI 返回的结果未能匹配到本次扫描的旧目录，请重试。')
  }

  items.sort((a, b) => b.bytes - a.bytes)
  return items
}

module.exports = {
  DEFAULT_MIN_BYTES,
  DEFAULT_MAX_CANDIDATES,
  scanUnknownLeftoverCandidates,
  buildLeftoverDiscoveryPrompt,
  parseAiLeftoverReply,
  extractProductClues,
  accountNames,
  scopeLabelForRoot,
  sanitizePublicSegment
}
