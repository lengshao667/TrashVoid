const fs = require('node:fs/promises')
const path = require('node:path')
const { formats } = require('./file-knowledge')
const { compoundFormats } = require('./domain-knowledge')
const { inspectStoragePath } = require('./file-storage-state')
const LIMIT = 200
const SKIP = new Set(['account-data', 'security-data', 'chat-data', 'cloud-data', 'remote-data', 'system-data', 'medical-data'])
const labels = { document: '文档或表格', 'media-file': '图片、音频或视频', archive: '压缩包',
  installer: '安装包', executable: '程序文件', 'program-resource': '程序组件', 'development-source': '源代码',
  'development-dependency': '开发依赖', 'software-config': '配置文件', database: '数据库',
  'ai-model': 'AI 模型', 'design-project': '工程文件', 'game-save': '游戏存档', 'backup-file': '备份文件',
  'cursor-resource': '鼠标指针资源',
  'virtual-disk': '虚拟磁盘', 'disk-image': '磁盘镜像', 'log-file': '日志', 'temporary-file': '临时文件',
  'partial-download': '未完成下载', 'mail-data': '邮件资料', 'personal-data': '个人资料', 'research-data': '科研或分析数据', 'medical-data': '医学或生物数据' }
const kinds = new Map(formats.flatMap(([kind, , extensions]) => extensions.split(' ').map(ext => ['.' + ext, kind])))
for (const [ext, kind] of [['.exe', 'executable'], ['.msi', 'installer'], ['.tmp', 'temporary-file'], ['.log', 'log-file'], ['.crdownload', 'partial-download'], ['.part', 'partial-download']]) kinds.set(ext, kind)
const identityMatches = (a, b) => ['dev', 'ino', 'mtimeMs', 'ctimeMs'].every(key => a[key] === b[key])
async function readFolderOverview(target, { role, expectedStat, maxEntries = LIMIT, maxDurationMs = 350, includeBytes = false } = {}) {
  const empty = status => ({ status, scope: '仅当前层，未递归、未读取文件正文', files: 0, folders: 0, skipped: 0, examined: 0, partial: false, types: [], summary: '', ...(includeBytes ? { bytes: null } : {}) })
  if (SKIP.has(role) || !path.isAbsolute(target) || /^\\\\/.test(target)) return empty('skipped')
  let handle
  try {
    const storage = await inspectStoragePath(target)
    if (!storage.allowed) return empty(storage.context ? 'skipped' : 'unreadable')
    const before = expectedStat || await fs.lstat(target)
    if (!before.isDirectory() || before.isSymbolicLink()) return empty('skipped')
    let parent = path.dirname(target)
    while (true) {
      if ((await fs.lstat(parent)).isSymbolicLink()) return empty('skipped')
      const next = path.dirname(parent); if (next === parent) break; parent = next
    }
    const result = empty('complete'), counts = new Map(), start = Date.now()
    if (includeBytes) result.bytes = 0
    handle = await fs.opendir(target)
    // Directory entry types suffice; no contents, filenames or recursive totals leave this function.
    while (true) {
      const entry = await handle.read()
      if (!entry) break
      if (result.examined >= Math.min(LIMIT, maxEntries) || Date.now() - start > maxDurationMs) { result.partial = true; break }
      result.examined++
      if (entry.isSymbolicLink()) { result.skipped++; if (includeBytes) result.partial = true; continue }
      if (entry.isDirectory()) { result.folders++; continue }
      if (!entry.isFile()) { result.skipped++; continue }
      if (includeBytes) {
        try {
          const child = await fs.lstat(path.join(target, entry.name))
          if (child.isSymbolicLink() || !child.isFile()) { result.skipped++; result.partial = true; continue }
          result.bytes += child.size
        } catch { result.skipped++; result.partial = true; continue }
      }
      result.files++
      const compound = compoundFormats.find(([suffix]) => entry.name.toLowerCase().endsWith(suffix))
      const label = labels[compound?.[1] || kinds.get(path.extname(entry.name).toLowerCase())] || '其他或未确定类型'
      counts.set(label, (counts.get(label) || 0) + 1)
    }
    if (!identityMatches(before, await fs.lstat(target))) return empty('changed')
    result.types = [...counts].map(([label, count]) => ({ label, count })).sort((a, b) => b.count - a.count || a.label.localeCompare(b.label))
    result.status = result.partial ? 'partial' : 'complete'
    result.summary = `当前层${result.partial ? '已查看部分条目：' : '：'}${result.files} 个文件、${result.folders} 个文件夹${result.skipped ? `，跳过 ${result.skipped} 个链接或特殊条目` : ''}。${result.types.length ? '按扩展名主要是' + result.types.slice(0, 3).map(t => `${t.label} ${t.count} 个`).join('、') + '。' : ''}未展开子文件夹，也未验证文件内容。`
    return result
  } catch { return empty('unreadable') }
  finally { await handle?.close().catch(() => {}) }
}
module.exports = { readFolderOverview, LIMIT }
