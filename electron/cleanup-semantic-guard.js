const fsp = require('node:fs/promises')
const path = require('node:path')
const { isPermissionDenied, PERMISSION_SKIP_REASON } = require('./cleanup-skips')

const REVIEW_KINDS = new Set([
  'account-data', 'archive', 'backup-file', 'chat-data', 'cloud-data', 'database',
  'design-project', 'development-dependency', 'disk-image', 'document', 'executable',
  'game-save', 'installer', 'mail-data', 'media-file', 'partial-download', 'personal-data', 'program-resource',
  'security-data', 'software-config', 'software-plugin', 'system-data', 'unknown', 'virtual-disk', 'development-data'
])

const REVIEW_EXTENSIONS = new Set([
  '.1pif', '.1pux', '.7z', '.aep', '.agilekeychain', '.blend', '.cer', '.csproj',
  '.dat', '.db', '.dbx', '.doc', '.docx', '.dwg', '.kdb', '.key', '.keychain',
  '.keychain-db', '.mdb', '.msf', '.olk', '.olm', '.opvault', '.ovpn', '.pdf',
  '.pem', '.pfx', '.ppk', '.ppt', '.pptx', '.prproj', '.psafe3', '.psd', '.rar',
  '.sav', '.save', '.sln', '.sqlite', '.sqlite3', '.tblk', '.uproject', '.vcxproj',
  '.vdi', '.vmdk', '.wallet', '.wps', '.xls', '.xlsx', '.zip'
])

const AUDITED_PACKAGE_CACHE_RULES = new Set([
  'netease.music.song-cache', 'netease.music.update-cache',
  'spotify.data-cache', 'qqmusic.web-cache',
  'baidu-netdisk.update-cache', 'baidu-netdisk.web-cache', 'baidu-netdisk.code-cache', 'baidu-netdisk.gpu-cache',
  'quark-cloud-drive.web-cache', 'quark-cloud-drive.code-cache', 'quark-cloud-drive.gpu-cache',
  'adrive.web-cache', 'adrive.code-cache', 'adrive.gpu-cache',
  'wxwork.desktop-web-cache',
  'douyin.web-cache', 'douyin.code-cache', 'douyin.gpu-cache', 'douyin.ttnet-cache',
  'jianying.effect-cache', 'jianying.downloader-cache', 'jianying.prerender-cache', 'jianying.image-cache',
  'kook.web-cache', 'kook.code-cache', 'kook.gpu-cache',
  'coze.web-cache', 'coze.code-cache', 'coze.gpu-cache',
  'lenovo-pcmanager.web-cache', 'lenovo-pcmanager.code-cache',
  'cursor.web-cache', 'cursor.code-cache', 'cursor.gpu-cache',
  'windsurf.web-cache', 'windsurf.code-cache', 'windsurf.gpu-cache',
  'claude.web-cache', 'claude.code-cache', 'claude.gpu-cache',
  'obsidian.web-cache', 'obsidian.code-cache', 'obsidian.gpu-cache',
  'figma.web-cache', 'figma.code-cache', 'figma.gpu-cache',
  'postman.web-cache', 'postman.code-cache', 'postman.gpu-cache',
  'slack.web-cache', 'slack.code-cache', 'slack.gpu-cache',
  'github-desktop.web-cache', 'github-desktop.code-cache', 'github-desktop.gpu-cache',
  'epic.web-cache', 'epic.web-cache-4430', 'battlenet.browser-cache', 'riot.web-cache',
  'office.wef-cache', 'wps.office-cache', 'adobe.media-cache',
  'bilibili.web-cache', 'bilibili.code-cache', 'bilibili.gpu-cache',
  'dingtalk.web-cache', 'dingtalk.code-cache',
  'feishu.web-cache', 'feishu.code-cache',
  'windows.inet-cache', 'windows.delivery-optimization-cache',
  'edge.component-crx-cache', 'chrome.component-crx-cache',
  'vscode.cached-data',
  'electron.download-cache', 'electron-builder.download-cache',
  'pnpm.metadata-cache', 'yarn.download-cache', 'uv.download-cache', 'nuget.download-cache',
  'go.build-cache', 'poetry.download-cache', 'bun.download-cache', 'composer.download-cache',
  'jetbrains.ide-cache', 'android-studio.ide-cache'
])
const AUDITED_CACHE_ALLOWED_KINDS = new Set([
  'application-cache', 'browser-cache', 'shader-cache', 'update-package', 'windows-update-cache'
])
const AUDITED_CACHE_EXTENSIONS = new Set(['.zip', '.7z', '.dat', '.db', '.sqlite', '.sqlite3'])
const AI_SAFE_CACHE_EXTENSIONS = new Set(['', '.bin', '.cache', '.css', '.dat', '.db', '.gif', '.html', '.idx', '.jpeg', '.jpg', '.js', '.json', '.log', '.pak', '.png', '.sqlite', '.sqlite3', '.svg', '.tmp', '.ts', '.uc', '.webp', '.woff2', '.zip', '.7z'])

const isUserTempRule = item => item?.ruleId === 'windows.user-temp'

function ordinaryReviewReason(item) {
  const kind = String(item?.explanationKind || '').toLowerCase()
  const extension = path.extname(String(item?.path || '')).toLowerCase()
  const isAiCustomRule = typeof item?.ruleId === 'string' && item.ruleId.startsWith('ai.') && item.ruleId !== 'ai.discovery-probe'
  if (isAiCustomRule && (!kind || kind === 'unknown' || AUDITED_CACHE_ALLOWED_KINDS.has(kind)) && AI_SAFE_CACHE_EXTENSIONS.has(extension)) {
    return ''
  }
  if (!kind || kind === 'unknown') return '用途仍不明确，需要先查看文件。'
  if (kind === 'system-data') return '这是系统组件或维护数据，先保留，不当作普通缓存清理。'
  if (REVIEW_KINDS.has(kind)) return '本地识别为个人资料、项目、配置或其他需保留内容。'
  const verifiedExtensionException = (extension === '.db' && kind === 'thumbnail-cache')
    || (AUDITED_PACKAGE_CACHE_RULES.has(item?.ruleId)
      && AUDITED_CACHE_ALLOWED_KINDS.has(kind)
      && AUDITED_CACHE_EXTENSIONS.has(extension))
  if (REVIEW_EXTENSIONS.has(extension) && !verifiedExtensionException) {
    return `扩展名 ${extension} 可能属于文档、项目、密钥、数据库或压缩资料。`
  }
  return ''
}

function systemTempFile(item) {
  const target = String(item?.path || item?.root || '')
  return item?.explanationKind === 'system-data' ||
    /(?:^|[\\/])(?:WinSxS|System32|SysWOW64|System Volume Information|\$WINDOWS\.~BT|\$WinREAgent)(?:[\\/]|$)/i.test(target) ||
    /\.(?:sys|efi|cat|mui)$/i.test(target) ||
    /^(?:ntuser\.dat(?:\.log\d*)?|usrclass\.dat(?:\.log\d*)?|bootmgr|pagefile\.sys|hiberfil\.sys)$/i.test(path.basename(target))
}

function tempCleanupRisk(item, now = Date.now()) {
  if (!isUserTempRule(item) || item.risk === 'forbidden') return item.risk
  if (systemTempFile(item)) return 'forbidden'
  const tooNew = item.ruleMinAgeHours > 0 && now - item.mtimeMs < item.ruleMinAgeHours * 3600000
  return tooNew || ordinaryReviewReason(item) ? 'caution' : item.risk
}

function localReviewReason(item) {
  if (isUserTempRule(item) && item.risk === 'caution' && !systemTempFile(item)) return ''
  return ordinaryReviewReason(item)
}

async function isProtectedTempBinary(item) {
  if (!isUserTempRule(item)) return false
  if (systemTempFile(item)) return true
  const target = item.path || item.root
  if (!/\.(?:exe|dll|ocx|cpl|scr)$/i.test(target)) return false
  const signature = await require('./file-signature').readFileSignature(target)
  if (signature.status === 'unreadable' || signature.status === 'skipped' || signature.status === 'changed') return true
  if (!['executable', 'program-resource'].includes(signature.formatKind)) return false
  const identity = signature.programIdentity
  if (!identity) return true
  const product = identity.productName || ''
  return /\bwindows\b.*\boperating system\b/i.test(product) ||
    /^(?:microsoft[®™]?\s+)?windows[®™]?$/i.test(product)
}

async function reviewCleanupCandidates(items, { lstat = fsp.lstat, maxItems = 2000, concurrency = 8, onProgress = null } = {}) {
  const allowedIds = []
  const reviewIds = []
  const permissionIds = []
  const reasons = {}
  const rows = Array.isArray(items) ? items : []

  async function check(index) {
    const item = rows[index]
    if (!item?.id) return null
    // Confirmation permits an audited caution rule, not bypassing file-use checks.
    if (!['safe', 'caution'].includes(String(item.risk || '').toLowerCase())) {
      return { id: item.id }
    }
    if (index >= maxItems) {
      return { id: item.id, reason: '超过本次语义检查上限，需要单独确认。' }
    }
    if (item.itemKind !== 'file') {
      return { id: item.id, reason: '不是已核对的单个普通文件，需要单独确认。' }
    }
    const reason = localReviewReason(item)
    if (reason) {
      return { id: item.id, reason }
    }
    try {
      if (await isProtectedTempBinary(item)) return { id: item.id, reason: '系统组件或无法核实的程序文件，本次保留。' }
      const stat = await lstat(item.path)
      if (!stat.isFile() || stat.isSymbolicLink()) {
        return { id: item.id, reason: '文件类型或路径状态发生变化，需要重新扫描。' }
      }
    } catch (error) {
      if (isPermissionDenied(error)) return { id: item.id, reason: PERMISSION_SKIP_REASON, permission: true }
      return { id: item.id, reason: '当前无法重新读取文件，需要重新扫描。' }
    }
    return { id: item.id }
  }
  const step = Math.max(1, Number(concurrency) || 64)
  for (let start = 0; start < rows.length; start += step) {
    const checked = await Promise.all(rows.slice(start, start + step).map((_, offset) => check(start + offset)))
    for (const result of checked) {
      if (!result) continue
      if (result.reason) { reviewIds.push(result.id); reasons[result.id] = result.reason; if (result.permission) permissionIds.push(result.id) }
      else allowedIds.push(result.id)
    }
    onProgress?.(Math.min(start + step, rows.length), rows.length)
  }

  return { allowedIds, reviewIds, reasons, ...(permissionIds.length ? { permissionIds } : {}) }
}

function partitionCleanupCandidates(items, review) {
  const allowed = new Set(review?.allowedIds || [])
  const needsReview = new Set(review?.reviewIds || [])
  const permission = new Set(review?.permissionIds || [])
  return {
    allowedItems: items.filter(item => allowed.has(item.id) && !needsReview.has(item.id)),
    reviewResults: items.filter(item => needsReview.has(item.id)).map(item => ({
      id: item.id,
      name: item.name || path.basename(item.path),
      path: item.path,
      status: permission.has(item.id) ? 'skipped' : 'needs-review',
      count: 0,
      bytes: 0,
      reason: review.reasons?.[item.id] || '需要先确认文件用途。'
    }))
  }
}

module.exports = { reviewCleanupCandidates, partitionCleanupCandidates, localReviewReason, isUserTempRule, tempCleanupRisk, isProtectedTempBinary }
