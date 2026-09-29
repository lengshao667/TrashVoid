const path = require('node:path').win32
// Exact public aliases plus an exact functional suffix, never arbitrary substrings.
const products = [
  ['百度网盘', ['baidunetdisk', 'baiduyunguanjia', '百度网盘']],
  ['迅雷', ['thunder', 'xunlei', 'td', '迅雷']],
  ['夸克网盘', ['quark', 'quarkcloud', '夸克网盘']],
  ['阿里云盘', ['aliyundrive', 'alipan', '阿里云盘']],
  ['QQ 旋风', ['qqdownload', 'qq旋风']],
  ['Internet Download Manager', ['idm', 'internetdownloadmanager']],
  ['网易云音乐', ['cloudmusic', 'neteasecloudmusic', '网易云音乐']],
  ['QQ 音乐', ['qqmusic', 'qq音乐']],
  ['剪映专业版', ['jianyingpro', 'capcut', '剪映']],
  ['Steam', ['steam']], ['Epic Games', ['epicgames']], ['Flash中心', ['flashcenter', 'flash center']],
  ['GitHub Copilot 应用现代化', ['.ghcpappmod', 'ghcpappmod', 'appmodernizationfortypescript']]
]
const folderRoles = new Map([
  ['.ghcpappmod', {
    kind: 'development-data',
    what: 'GitHub Copilot 应用现代化扩展的本机工作目录，用于保存现代化任务数据和诊断日志',
    result: '这是开发工具的工作记录。需要释放空间时先确认相关任务结束，并确认日志不再需要。',
    preserve: true, confidence: 0.98, ownerSpecific: true, evidence: '公开文档记录的 GitHub Copilot AppMod 本地工作目录'
  }],
  ['appmodernizationfortypescript', {
    kind: 'development-data',
    what: 'GitHub Copilot 应用现代化中的 JavaScript/TypeScript Modernizer 工作目录，其 logs 子目录保存运行诊断信息',
    result: '这是开发工具的工作记录。需要释放空间时先确认相关任务结束，并确认日志不再需要。',
    preserve: true, confidence: 0.98, ownerSpecific: true, evidence: '公开文档记录的 TypeScript Modernizer 工作目录'
  }]
])
const functions = [
  { suffixes: ['download', 'downloads', '下载'], kind: 'personal-data', what: '本地下载文件夹，用来保存下载到电脑的资料，不是普通缓存', result: '不建议整夹删除；先查看下载内容，只处理确认不再需要的文件。' },
  { suffixes: ['backup', 'backups', '备份'], kind: 'backup-file', what: '备份文件夹，用来保留资料或设置的恢复副本', result: '删除会失去这些恢复副本，请先确认原资料完整且不再需要备份。' },
  { suffixes: ['tmp', 'temp', '临时'], kind: 'temporary-directory-item', what: '临时工作目录，可能保存未完成的下载、解包或处理任务', result: '需要先确认相关任务已完成；不能把整个目录自动当作可清理垃圾。' },
  { suffixes: ['cache', '缓存'], kind: 'application-cache', what: '缓存目录，用来减少重复下载或加载', result: '具体缓存内容仍需核对；可否清理由本地安全规则决定，不建议直接整夹删除。' }
]
const normalize = value => value.toLowerCase().replace(/[ _-]/g, '')
function matchSegment(value) {
  const segment = normalize(value)
  for (const [owner, aliases] of products) {
    for (const alias of aliases) {
      // Short "td" is only meaningful together with its download suffix.
      if (segment === alias && alias !== 'td') return { owner, role: folderRoles.get(segment) }
      for (const role of functions) {
        if (role.suffixes.some(suffix => segment === alias + suffix)) return { owner, role: { ...role, ownerSpecific: true } }
      }
    }
  }
  return null
}
function folderContext(directory) {
  const parts = path.normalize(directory).split('\\').filter(Boolean)
  const matches = parts.map(matchSegment)
  const index = matches.findLastIndex(Boolean)
  const closest = matches[index]
  if (!closest) return {}
  const current = matches[matches.length - 1]
  const namedRole = functions.find(r => r.suffixes.includes(normalize(parts[parts.length - 1])))
  return { owner: closest.owner, depth: parts.length - index - 1, role: current?.role || (namedRole ? { ...namedRole, ownerSpecific: true } : undefined) }
}
module.exports = { folderContext }
