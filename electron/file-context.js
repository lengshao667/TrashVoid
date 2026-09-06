const path = require('node:path').win32
const owners = [
  ['hogwarts legacy', '《霍格沃茨之遗》'], ['steam', 'Steam'], ['epic games', 'Epic Games'],
  ['weixin', '微信'], ['wechat', '微信'], ['qq', 'QQ'], ['discord', 'Discord'],
  ['chrome', 'Chrome'], ['msedge', 'Edge'], ['firefox', 'Firefox'], ['code', 'Visual Studio Code'],
  ['trae', 'TRAE'], ['codex', 'Codex'], ['obs-studio', 'OBS Studio'], ['blender foundation', 'Blender']
]
const roles = [
  { kind: 'account-data', pattern: /\\(cookies|login data|local storage|indexeddb|session storage|sessions)(\\|$)/i, what: '账号、会话或网站本地数据', result: '建议保留，删除可能丢失登录状态或本地资料。' },
  { kind: 'game-save', pattern: /\\(savegames|saves|saved games)(\\|$)/i, extensions: ['.sav', '.save'], what: '存档数据', result: '建议保留，删除可能丢失游戏进度。' },
  { kind: 'software-config', pattern: /\\(config|configs|settings|preferences)(\\|$)/i, extensions: ['.ini', '.cfg', '.conf'], what: '设置或配置文件', result: '建议保留，删除可能重置设置或影响软件启动。' },
  { kind: 'software-plugin', pattern: /\\(plugins|extensions|mods)(\\|$)/i, what: '插件、扩展或模组内容', result: '建议通过所属软件管理，直接删除可能让附加功能失效。' },
  { kind: 'development-dependency', pattern: /\\(node_modules|site-packages|\.git)(\\|$)/i, what: '开发项目的依赖或版本管理数据', result: '建议保留，直接删除可能影响项目运行或丢失版本记录。' },
  { kind: 'database', extensions: ['.db', '.sqlite', '.sqlite3', '.mdb'], what: '数据库文件', result: '建议保留，可能包含业务资料、聊天内容或软件状态。' },
  { kind: 'program-resource', extensions: ['.dll', '.pak', '.ucas', '.utoc', '.asar', '.bundle'], what: '程序组件或资源包', result: '建议保留，删除可能导致软件缺少功能或无法启动。' },
  { kind: 'virtual-disk', extensions: ['.vmdk', '.qcow2', '.vdi'], what: '虚拟机磁盘文件', result: '建议保留，其中可能包含完整系统及个人资料。' },
  { kind: 'design-project', extensions: ['.psd', '.blend', '.aep', '.prproj', '.dwg', '.sln'], what: '设计或开发项目文件', result: '建议保留，删除会丢失可编辑的项目内容。' }
]
function contextFor(target = '') {
  const normalized = path.normalize(String(target))
  const segments = normalized.toLowerCase().split('\\')
  const owner = owners.find(([token]) => segments.includes(token))?.[1] || ''
  const extension = path.extname(normalized).toLowerCase()
  const role = roles.find(r => r.pattern?.test(normalized) || r.extensions?.includes(extension))
  return { owner, extension, role }
}
function enrichExplanation(input, original) {
  const context = contextFor(input?.path || input?.name)
  if (context.role?.kind === 'database' && original.kind === 'thumbnail-cache' && /\\microsoft\\windows\\explorer\\thumbcache_[^\\]+\.db$/i.test(input?.path || '')) return original
  if (context.role) {
    return { kind: context.role.kind, what: `${context.owner ? context.owner + '的' : ''}${context.role.what}。`,
      result: context.role.result, source: 'context-rule', confidence: 0.85,
      evidence: [context.owner && `路径包含已知软件名称：${context.owner}`, `目录或格式特征：${context.role.kind}`].filter(Boolean) }
  }
  if (!context.owner) return original
  return { ...original, owner: context.owner, what: original.kind === 'unknown'
    ? `位于${context.owner}相关目录中的文件，具体用途尚未确认。`
    : `${context.owner}相关目录中的${original.what}`,
    evidence: [...original.evidence, `路径包含已知软件名称：${context.owner}`] }
}
function publicFeatures(target) {
  const { owner, extension, role } = contextFor(target)
  return { software: owner || '未确定', extension: /^\.[a-z0-9]{1,16}$/i.test(extension) ? extension : '未知', category: role?.what || '未确定' }
}
module.exports = { contextFor, enrichExplanation, publicFeatures }
