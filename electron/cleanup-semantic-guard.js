const fsp = require('node:fs/promises')
const path = require('node:path')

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

function localReviewReason(item) {
  const kind = String(item?.explanationKind || '').toLowerCase()
  const extension = path.extname(String(item?.path || '')).toLowerCase()
  if (!kind || kind === 'unknown') return '用途仍不明确，需要先查看文件。'
  if (kind === 'system-data') return '这是系统组件或维护数据，先保留，不当作普通缓存清理。'
  if (REVIEW_KINDS.has(kind)) return '本地识别为个人资料、项目、配置或其他需保留内容。'
  const verifiedExtensionException = extension === '.db' && kind === 'thumbnail-cache'
  if (REVIEW_EXTENSIONS.has(extension) && !verifiedExtensionException) {
    return `扩展名 ${extension} 可能属于文档、项目、密钥、数据库或压缩资料。`
  }
  return ''
}

async function reviewCleanupCandidates(items, { lstat = fsp.lstat, maxItems = 2000 } = {}) {
  const allowedIds = []
  const reviewIds = []
  const reasons = {}
  const rows = Array.isArray(items) ? items : []

  for (let index = 0; index < rows.length; index += 1) {
    const item = rows[index]
    if (!item?.id) continue
    // Confirmation permits an audited caution rule, not bypassing file-use checks.
    if (!['safe', 'caution'].includes(String(item.risk || '').toLowerCase())) {
      allowedIds.push(item.id)
      continue
    }
    if (index >= maxItems) {
      reviewIds.push(item.id)
      reasons[item.id] = '超过本次语义检查上限，需要单独确认。'
      continue
    }
    if (item.itemKind !== 'file') {
      reviewIds.push(item.id)
      reasons[item.id] = '不是已核对的单个普通文件，需要单独确认。'
      continue
    }
    const reason = localReviewReason(item)
    if (reason) {
      reviewIds.push(item.id)
      reasons[item.id] = reason
      continue
    }
    try {
      const stat = await lstat(item.path)
      if (!stat.isFile() || stat.isSymbolicLink()) {
        reviewIds.push(item.id)
        reasons[item.id] = '文件类型或路径状态发生变化，需要重新扫描。'
        continue
      }
    } catch {
      reviewIds.push(item.id)
      reasons[item.id] = '当前无法重新读取文件，需要重新扫描。'
      continue
    }
    allowedIds.push(item.id)
  }

  return { allowedIds, reviewIds, reasons }
}

function partitionCleanupCandidates(items, review) {
  const allowed = new Set(review?.allowedIds || [])
  const needsReview = new Set(review?.reviewIds || [])
  return {
    allowedItems: items.filter(item => allowed.has(item.id) && !needsReview.has(item.id)),
    reviewResults: items.filter(item => needsReview.has(item.id)).map(item => ({
      id: item.id,
      name: item.name || path.basename(item.path),
      path: item.path,
      status: 'needs-review',
      count: 0,
      bytes: 0,
      reason: review.reasons?.[item.id] || '需要先确认文件用途。'
    }))
  }
}

module.exports = { reviewCleanupCandidates, partitionCleanupCandidates, localReviewReason }
