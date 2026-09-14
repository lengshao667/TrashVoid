const path = require('node:path').win32
const { software, formats, advice } = require('./file-knowledge')
const { folderContext } = require('./folder-knowledge')
const owners = [...software].sort((a, b) => b[0].length - a[0].length)
const roles = [
  { kind: 'system-data', pattern: /^[a-z]:\\windows\\(winsxs|installer|system32|syswow64|servicing|assembly|prefetch)(\\|$)/i, what: 'Windows 系统组件或维护数据', result: advice['system-data'] },
  { kind: 'system-data', pattern: /\\(system volume information|\$recycle\.bin|windows defender\\quarantine)(\\|$)|^[a-z]:\\(pagefile\.sys|swapfile\.sys|hiberfil\.sys)$/i, what: '系统管理的数据', result: advice['system-data'] },
  { kind: 'security-data', pattern: /\\(\.ssh|\.gnupg|\.aws|\.azure)(\\|$)|\\(id_rsa|id_ed25519|\.env(?:\.[^\\]+)?)$/i, what: '凭据、密钥或私密环境配置', result: advice['security-data'] },
  { kind: 'account-data', pattern: /\\(cookies|login data|local storage|indexeddb|session storage|sessions)(\\|$)/i, what: '账号、会话或网站本地数据', result: '建议保留，删除可能丢失登录状态或本地资料。' },
  { kind: 'account-data', pattern: /\\(service worker|webstorage|network\\cookies)(\\|$)/i, what: '网站离线功能或账号数据', result: '建议保留，删除可能影响登录、离线功能或本地资料。' },
  { kind: 'chat-data', pattern: /\\(wechat files|xwechat_files|tencent files|telegram desktop\\tdata)(\\|$)/i, what: '聊天软件的本地资料，可能包含聊天记录和附件', result: '不建议直接删除，请在聊天软件内查看和管理。' },
  { kind: 'cloud-data', pattern: /\\(onedrive(?: - [^\\]+)?|dropbox)(\\|$)/i, what: '同步盘中的资料或占位文件', result: '不建议在这里删除，删除可能同步到云端及其他设备；释放本机空间请用网盘自带功能。' },
  { kind: 'game-save', pattern: /\\(savegames|saves|saved games)(\\|$)/i, extensions: ['.sav', '.save'], what: '存档数据', result: '建议保留，删除可能丢失游戏进度。' },
  { kind: 'software-config', pattern: /\\(config|configs|settings|preferences)(\\|$)/i, extensions: ['.ini', '.cfg', '.conf'], what: '设置或配置文件', result: '建议保留，删除可能重置设置或影响软件启动。' },
  { kind: 'software-plugin', pattern: /\\(plugins|extensions|mods)(\\|$)/i, what: '插件、扩展或模组内容', result: '建议通过所属软件管理，直接删除可能让附加功能失效。' },
  { kind: 'development-dependency', pattern: /\\(node_modules|site-packages|\.git|\.svn|\.hg|\.venv|venv)(\\|$)/i, what: '开发项目的依赖、环境或版本管理数据', result: '建议保留，直接删除可能影响项目运行或丢失版本记录。' },
  { kind: 'software-config', pattern: /\\(\.vscode|\.idea|\.obsidian)(\\|$)/i, what: '编辑器或笔记库的项目设置', result: '建议保留，删除可能丢失工作区设置或插件配置。' },
  { kind: 'database', extensions: ['.db', '.sqlite', '.sqlite3', '.mdb'], what: '数据库文件', result: '建议保留，可能包含业务资料、聊天内容或软件状态。' },
  { kind: 'program-resource', extensions: ['.dll', '.pak', '.ucas', '.utoc', '.asar', '.bundle'], what: '程序组件或资源包', result: '建议保留，删除可能导致软件缺少功能或无法启动。' },
  { kind: 'virtual-disk', extensions: ['.vmdk', '.qcow2', '.vdi'], what: '虚拟机磁盘文件', result: '建议保留，其中可能包含完整系统及个人资料。' },
  { kind: 'design-project', extensions: ['.psd', '.blend', '.aep', '.prproj', '.dwg', '.sln'], what: '设计或开发项目文件', result: '建议保留，删除会丢失可编辑的项目内容。' }
]
const extensionRoles = new Map()
for (const [kind, what, extensions] of formats) {
  for (const extension of extensions.split(' ')) {
    extensionRoles.set('.' + extension, { kind, what, result: advice[kind] || roles.find(r => r.kind === kind)?.result || '建议保留，先确认所属软件和用途再处理。' })
  }
}
const namedRoles = new Map([
  ['package.json', ['software-config', 'Node.js 项目清单']],
  ['package-lock.json', ['development-dependency', 'npm 依赖版本锁定文件']],
  ['pnpm-lock.yaml', ['development-dependency', 'pnpm 依赖版本锁定文件']],
  ['yarn.lock', ['development-dependency', 'Yarn 依赖版本锁定文件']],
  ['requirements.txt', ['development-dependency', 'Python 项目依赖清单']],
  ['pyproject.toml', ['software-config', 'Python 项目配置']],
  ['cargo.lock', ['development-dependency', 'Rust 依赖版本锁定文件']],
  ['dockerfile', ['development-source', 'Docker 镜像构建说明']],
  ['makefile', ['development-source', '项目构建说明']],
  ['ntuser.dat', ['system-data', 'Windows 用户设置数据库']],
  ['usrclass.dat', ['system-data', 'Windows 用户文件关联和界面设置']],
  ['desktop.ini', ['software-config', 'Windows 文件夹显示设置']]
])
const folderPurposes = new Map([
  ['documents', '文档文件夹'], ['文档', '文档文件夹'],
  ['downloads', '下载文件夹'], ['下载', '下载文件夹'],
  ['desktop', '桌面文件夹'], ['桌面', '桌面文件夹'],
  ['pictures', '图片文件夹'], ['图片', '图片文件夹'],
  ['videos', '视频文件夹'], ['视频', '视频文件夹'],
  ['music', '音乐文件夹'], ['音乐', '音乐文件夹'],
  ['screenshots', '截图文件夹'], ['backup', '备份文件夹'], ['backups', '备份文件夹']
])
function contextFor(target = '', type) {
  const normalized = path.normalize(String(target))
  const directory = type === 'folder' ? normalized : path.dirname(normalized)
  const boundedDirectory = '\\' + directory.toLowerCase() + '\\'
  // Prefer the most specific (longest) known path, never substring-match a filename.
  const combined = folderContext(directory)
  const knownOwners = owners.map(([token, owner]) => {
    const at = boundedDirectory.lastIndexOf('\\' + token + '\\')
    return { owner, depth: at < 0 ? Infinity : boundedDirectory.slice(at + token.length + 1).split('\\').filter(Boolean).length }
  }).filter(match => Number.isFinite(match.depth)).sort((a, b) => a.depth - b.depth)
  const known = knownOwners[0]
  const owner = combined.owner && (!known || combined.depth < known.depth) ? combined.owner : known?.owner || combined.owner || ''
  const extension = type === 'folder' ? '' : path.extname(normalized).toLowerCase()
  let role = roles.find(r => r.pattern?.test(normalized))
  let evidence = role ? `目录特征：${role.kind}` : ''
  if (!role && /\\(chrome|edge|firefox|bravesoftware|vivaldi|chromium|opera software)\\/i.test(boundedDirectory) &&
      /^(history|bookmarks|favicons|web data|preferences|secure preferences|local state|places\.sqlite|logins\.json|key4\.db)$/i.test(path.basename(normalized))) {
    role = { kind: 'account-data', what: '浏览器的历史、书签或个人资料', result: '建议保留，请在浏览器内管理，不要当作普通缓存删除。' }
    evidence = '浏览器目录与个人资料文件名同时匹配'
  }
  if (!role && type === 'folder' && folderPurposes.has(path.basename(normalized).toLowerCase())) {
    role = { kind: 'personal-data', what: `按名称识别的${folderPurposes.get(path.basename(normalized).toLowerCase())}`,
      result: '不建议整夹删除，请展开查看里面的内容，再选择不需要的文件。' }
    evidence = '常见文件夹名称，未读取文件内容'
  }
  if (!role && type === 'folder' && combined.role) {
    role = combined.role
    evidence = '匹配公开软件别名与下载、备份、临时或缓存目录组合；未验证具体内容'
  }
  if (!role && type !== 'folder') {
    const named = namedRoles.get(path.basename(normalized).toLowerCase())
    if (named) {
      const [kind, what] = named
      role = { kind, what, result: advice[kind] || roles.find(r => r.kind === kind)?.result }
      evidence = '已知项目或配置文件名'
    } else {
      role = extensionRoles.get(extension) || roles.find(r => r.extensions?.includes(extension))
      if (role) evidence = `文件格式：${extension}`
    }
  }
  return { owner, extension, role, evidence }
}
function enrichExplanation(input, original) {
  const context = contextFor(input?.path || input?.name, input?.type)
  if (context.role?.kind === 'database' && original.kind === 'thumbnail-cache' && /\\microsoft\\windows\\explorer\\thumbcache_[^\\]+\.db$/i.test(input?.path || '')) return original
  // A generic archive format must not hide a more precise update-cache rule.
  if (context.role?.kind === 'archive' && original.kind === 'windows-update-cache') return original
  if (context.role) {
    return { kind: context.role.kind, owner: context.owner, what: `${context.owner ? context.owner + (context.role.ownerSpecific ? '的' : '相关目录中的') : ''}${context.role.what}。`,
      result: context.role.result, source: 'context-rule', confidence: original.kind === context.role.kind ? Math.max(0.85, original.confidence || 0) : 0.85,
      evidence: [context.owner && `路径包含已知软件名称：${context.owner}`, context.evidence].filter(Boolean) }
  }
  if (input?.type === 'folder' && !['known-directory', 'parent-context', 'unknown'].includes(original.kind)) {
    return { kind: 'unknown', what: '文件夹，不能仅凭文件夹名称确定其中内容。', result: '不建议直接删除，请先查看里面的文件。', source: 'context-rule', confidence: 0.3, evidence: ['对象类型为文件夹'] }
  }
  if (!context.owner) return original
  return { ...original, owner: context.owner, what: original.kind === 'unknown'
    ? `位于${context.owner}相关目录中的文件，具体用途尚未确认。`
    : `${context.owner}相关目录中的${original.what}`,
    evidence: [...(original.evidence || []), `路径包含已知软件名称：${context.owner}`] }
}
function publicFeatures(target, options) {
  // Lazy import keeps the shared explainer/context dependency acyclic at initialization.
  return require('./ai-features').publicFeatures(target, options)
}
module.exports = { contextFor, enrichExplanation, publicFeatures }
