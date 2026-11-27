const path = require('node:path').win32
const { software, formats, advice } = require('./file-knowledge')
const { folderContext } = require('./folder-knowledge')
const { compoundFormats, contextualFormat } = require('./domain-knowledge')
const { translateTechnicalName, localFolderRole } = require('./local-terms')
const { isSystemContentPath, isWindowsDirectoryPath } = require('./system-content')
const { storageFileContext } = require('./storage-file-context')
const { lookupInstalledSoftwareOwner } = require('./installed-software-index')
const { storageContext } = require('./cloud-storage')
const owners = [...software].sort((a, b) => b[0].length - a[0].length)
function mentionsOwner(description, owner) {
  const text = String(description || '').toLowerCase()
  return Boolean(owner) && [owner, ...owners.filter(([, name]) => name === owner).map(([token]) => token.split('\\').at(-1))]
    .some(name => name.length >= 2 && text.includes(name.toLowerCase()))
}
const ownerEvidenceFor = context => context.ownerEvidence || (context.owner ? `路径包含已知软件名称：${context.owner}` : '')
const roles = [
  { kind: 'log-file', owner: 'Windows', ownerSpecific: true, fileOnly: true, pattern: /^[a-z]:\\windows\\logs\\cbs\\cbspersist_\d{14}\.(?:log|cab)$/i,
    what: '更新或系统修复留下的历史日志，cab 是这些日志的压缩副本',
    result: '不再排查对应的旧故障时，可以在日常清理中确认清理。正在更新或修复系统时保留，删除后会失去这份历史记录。', confidence: 0.97, cleanupRoute: 'daily' },
  { kind: 'log-file', owner: 'Windows', ownerSpecific: true, fileOnly: true, pattern: /^[a-z]:\\programdata\\microsoft\\windows\\wer\\reportarchive\\(?:appcrash|apphang|critical|noncritical|kernel|bex(?:64)?|bluescreen|clr20r3)_[^\\]+\\report\.wer$/i,
    what: '已归档的错误报告，记录某次软件或系统故障的信息',
    result: '不再排查对应的旧故障时，可以在日常清理中确认清理。删除后会失去这份历史故障记录，等待上报的报告不在此范围内。', confidence: 0.97, cleanupRoute: 'daily' },
  { kind: 'crash-dump', owner: 'Windows', ownerSpecific: true, fileOnly: true, pattern: /^[a-z]:\\programdata\\microsoft\\windows\\wer\\reportarchive\\(?:appcrash|apphang|critical|noncritical|kernel|bex(?:64)?|bluescreen|clr20r3)_[^\\]+\\[^\\]+\.(?:dmp|mdmp|hdmp)$/i,
    what: '已归档错误报告中的内存记录，用于分析当时的故障',
    result: '不再排查对应的旧故障时，可以在日常清理中确认清理。删除后不能再用这份内存记录分析故障。', confidence: 0.97, cleanupRoute: 'daily' },
  { kind: 'program-resource', owner: 'Blender', ownerSpecific: true, pattern: /\\scripts\\startup\\__pycache__\\nodeitems_builtins(?:\.cpython-\d+)?\.pyc$/i, what: '内置节点分类模块的 Python 字节码缓存，用于加载节点编辑器中的内置分类', result: '这是 Blender 运行资源，建议保留；不要仅因它位于 __pycache__ 中就手动删除。', preserve: true, confidence: 0.98 },
  { kind: 'system-data', owner: 'Windows', pattern: /^[a-z]:\\windows\\cursors(\\|$)/i, what: 'Windows 鼠标指针资源，用于显示普通、忙碌等鼠标指针及其动画', result: '不建议手动删除，缺少资源可能导致指针外观异常；请通过 Windows 鼠标指针设置管理。', preserve: true, confidence: 0.99 },
  { kind: 'system-data', owner: 'Windows', pattern: /^[a-z]:\\windows\\fonts(\\|$)/i, what: 'Windows 字体资源，用于系统界面和应用中的文字显示', result: '不建议直接删除，请通过 Windows 字体设置管理。', preserve: true, confidence: 0.99 },
  { kind: 'system-data', owner: 'Windows', pattern: /^[a-z]:\\windows\\media(\\|$)/i, what: 'Windows 系统声音资源，用于提示音和事件音效', result: '不建议直接删除，可能影响系统提示音；请通过声音设置管理。', preserve: true, confidence: 0.99 },
  { kind: 'system-data', owner: 'Windows', pattern: /^[a-z]:\\windows\\web\\wallpaper(\\|$)/i, what: 'Windows 桌面壁纸资源，用于系统提供的背景图片', result: '不建议直接删除，请通过 Windows 个性化设置管理壁纸。', preserve: true, confidence: 0.99 },
  { kind: 'system-data', owner: 'Windows', pattern: /^[a-z]:\\windows\\resources\\themes(\\|$)/i, what: 'Windows 主题资源，用于系统外观和主题样式', result: '不建议直接删除，请通过 Windows 个性化设置管理主题。', preserve: true, confidence: 0.99 },
  { kind: 'system-data', pattern: /^[a-z]:\\windows\\(winsxs|installer|system32|syswow64|servicing|assembly|prefetch)(\\|$)/i, what: 'Windows 系统组件或维护数据', result: advice['system-data'] },
  { kind: 'system-data', pattern: /\\(system volume information|\$recycle\.bin|windows defender\\quarantine)(\\|$)|^[a-z]:\\(pagefile\.sys|swapfile\.sys|hiberfil\.sys)$/i, what: '系统管理的数据', result: advice['system-data'] },
  { kind: 'security-data', pattern: /\\(\.ssh|\.gnupg|\.aws|\.azure|\.kube)(\\|$)|\\(id_rsa|id_ed25519|\.netrc|_netrc|\.git-credentials|\.env(?:\.[^\\]+)?)$/i, what: '凭据、密钥或私密环境配置', result: advice['security-data'] },
  { kind: 'security-data', pattern: /\\[^\\]+\.(opvault|agilekeychain)(\\|$)/i, what: '密码库目录或其中的数据', result: advice['security-data'] },
  { kind: 'account-data', pattern: /\\(cookies|login data|local storage|indexeddb|session storage|sessions)(\\|$)/i, what: '账号、会话或网站本地数据', result: '建议保留，删除可能丢失登录状态或本地资料。' },
  { kind: 'account-data', pattern: /\\(service worker|webstorage|network\\cookies)(\\|$)/i, what: '网站离线功能或账号数据', result: '建议保留，删除可能影响登录、离线功能或本地资料。' },
  { kind: 'chat-data', pattern: /\\(wechat files|xwechat_files|tencent files|telegram desktop\\tdata)(\\|$)/i, what: '聊天软件的本地资料，可能包含聊天记录和附件', result: '不建议直接删除，请在聊天软件内查看和管理。' },
  { kind: 'cloud-data', pattern: /\\(onedrive(?: - [^\\]+)?|dropbox)(\\|$)/i, what: '同步盘中的资料或占位文件', result: '不建议在这里删除，删除可能同步到云端及其他设备；释放本机空间请用网盘自带功能。' },
  { kind: 'game-save', pattern: /\\(savegames|saves|saved games)(\\|$)/i, extensions: ['.sav', '.save'], what: '存档数据', result: '建议保留，删除可能丢失游戏进度。' },
  { kind: 'software-config', pattern: /\\(config|configs|settings|preferences)(\\|$)/i, extensions: ['.ini', '.cfg', '.conf'], what: '设置或配置文件', result: '建议保留，删除可能重置设置或影响软件启动。' },
  { kind: 'software-plugin', pattern: /\\(plugins|extensions|mods)(\\|$)/i, what: '插件、扩展或模组内容', result: '建议通过所属软件管理，直接删除可能让附加功能失效。' },
  { kind: 'development-dependency', pattern: /\\(node_modules|site-packages|\.git|\.svn|\.hg|\.venv|venv)(\\|$)/i, what: '开发项目的依赖、环境或版本管理数据', result: '建议保留，直接删除可能影响项目运行或丢失版本记录。' },
  { kind: 'software-config', pattern: /\\(\.vscode|\.idea|\.obsidian)(\\|$)/i, what: '编辑器或笔记库的项目设置', result: '建议保留，删除可能丢失工作区设置或插件配置。' },
  { kind: 'shader-cache', owner: 'NVIDIA', ownerSpecific: true, pattern: /^[a-z]:\\users\\[^\\]+\\appdata\\local\\nvidia\\(?:dxcache|glcache)\\(?:[^\\]+\\)*[^\\]+\.(?:nvph|nvv|bin)$/i,
    what: '显卡为游戏和图形软件保存的着色器编译缓存', result: '可以在日常清理中按缓存规则处理；关闭游戏后清理，之后可能重新编译并短暂卡顿。', confidence: 0.97, cleanupRoute: 'daily' },
  { kind: 'application-cache', pattern: /^[a-z]:\\users\\[^\\]+\\appdata\\(?:local|roaming)\\[^\\]+\\scan-cache\\scan_[a-f0-9]{16,64}\.json$/i,
    what: '按目录与文件名识别的扫描结果缓存，用来保存以前扫描得到的文件列表和空间统计', result: '清理会失去保存的扫描结果，需要重新扫描；先确认所属应用已经退出且不再需要历史结果。', confidence: 0.9, preserve: true },
  { kind: 'update-package', pattern: /^[a-z]:\\users\\[^\\]+\\appdata\\local\\[^\\]+-updater\\(?:pending\\)?(?:installer|setup|update)(?:[-_.][^\\]*)?\.exe$/i,
    what: '应用自动更新下载的安装包，用于安装新版本', result: '可能仍在等待安装；请先让应用完成更新并退出，再通过应用清理更新文件。', confidence: 0.93, preserve: true },
  { kind: 'database', owner: '网易云音乐', ownerSpecific: true, pattern: /\\netease\\cloudmusic\\library\\webdb\.dat$/i,
    what: '本地数据库文件，用于保存应用数据，具体记录内容尚未核实', result: '建议通过网易云音乐管理；直接删除可能重置部分应用数据，不能按普通缓存处理。', confidence: 0.9, preserve: true },
  { kind: 'database', extensions: ['.db', '.sqlite', '.sqlite3', '.mdb'], what: '数据库文件', result: '建议保留，可能包含业务资料、聊天内容或软件状态。' },
  { kind: 'program-resource', extensions: ['.dll', '.pak', '.ucas', '.utoc', '.asar', '.bundle'], what: '程序组件或资源包', result: '建议保留，删除可能导致软件缺少功能或无法启动。' },
  { kind: 'virtual-disk', extensions: ['.vmdk', '.qcow2', '.vdi'], what: '虚拟机的硬盘文件，以文件保存虚拟机的系统或数据', result: '建议保留，其中可能包含虚拟机里的应用和个人资料；请通过虚拟机软件管理。', preserve: true },
  { kind: 'design-project', extensions: ['.psd', '.blend', '.aep', '.prproj', '.dwg', '.sln'], what: '设计或开发项目文件', result: '建议保留，删除会丢失可编辑的项目内容。' }
]
const extensionRoles = new Map()
for (const [kind, what, extensions, metadata = {}] of formats) {
  for (const extension of extensions.split(' ')) {
    extensionRoles.set('.' + extension, { kind, what, ...metadata, ...(kind === 'virtual-disk' ? { preserve: true } : {}), result: advice[kind] || roles.find(r => r.kind === kind && !r.pattern)?.result || '建议保留，先确认所属软件和用途再处理。' })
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
  ['desktop.ini', ['software-config', 'Windows 文件夹显示设置']],
  ['wallet.dat', ['security-data', '加密钱包数据文件，删除可能永久失去其中的资产']]
])
for (const [name, kind, what] of [
  ['containerfile', 'development-source', '容器镜像构建说明'],
  ['cmakelists.txt', 'software-config', 'CMake 工程构建配置'],
  ['go.mod', 'software-config', 'Go 模块和依赖配置'], ['go.sum', 'development-dependency', 'Go 依赖校验记录'],
  ['cargo.toml', 'software-config', 'Rust 工程与依赖配置'], ['pom.xml', 'software-config', 'Maven 项目配置'],
  ['build.gradle', 'software-config', 'Gradle 构建脚本'], ['build.gradle.kts', 'software-config', 'Gradle Kotlin 构建脚本'],
  ['docker-compose.yml', 'software-config', 'Docker Compose 服务编排配置'],
  ['compose.yaml', 'software-config', '容器服务编排配置'],
  ['environment.yml', 'software-config', 'Conda 环境配置'], ['tsconfig.json', 'software-config', 'TypeScript 编译配置'],
  ['.gitignore', 'software-config', 'Git 忽略文件规则'], ['.gitattributes', 'software-config', 'Git 文件属性规则'],
  ['.editorconfig', 'software-config', '编辑器格式设置'], ['.npmrc', 'software-config', 'npm 软件包管理设置，可能包含认证信息']
]) namedRoles.set(name, [kind, what])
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
  const combinedWins = combined.owner && (!known || combined.depth < known.depth)
  let owner = combinedWins ? combined.owner : known?.owner || combined.owner || ''
  const ownerDepth = combinedWins ? combined.depth : known?.depth ?? combined.depth ?? Infinity
  // An exact curated match wins ties; a verified game root can beat its launcher ancestor.
  // Protected roles below still take precedence over both forms of ownership evidence.
  let ownerFromInstallRecord = false
  let installedOwnerEvidence = ''
  const installed = lookupInstalledSoftwareOwner(directory)
  const installedDepth = installed ? directory.split('\\').filter(Boolean).length - installed.directory.split('\\').filter(Boolean).length : Infinity
  if (installed && (!owner || installedDepth < ownerDepth)) {
    owner = installed.name
    ownerFromInstallRecord = !!installed.name
    installedOwnerEvidence = installed.evidence
  }
  const extension = type === 'folder' ? '' : path.extname(normalized).toLowerCase()
  let role = storageContext(normalized) || roles.find(r => (!r.fileOnly || type !== 'folder') && r.pattern?.test(normalized))
  if (!role && isSystemContentPath(normalized)) role = {
    kind: 'system-data', owner: 'Windows', what: 'Windows 系统组件、维护数据或用户注册表', result: advice['system-data'], preserve: true
  }
  if (!role) role = storageFileContext(normalized, type)?.role
  if (!role && /\\\.ipynb_checkpoints\\/i.test(boundedDirectory)) {
    role = { kind: 'development-data', owner: 'Jupyter', ownerSpecific: true, preserve: true, confidence: 0.9,
      what: '按目录名称看，这是 Jupyter 笔记本保存的历史副本，用来找回较早保存的代码和笔记',
      result: '删除会失去这些历史副本；先确认当前笔记本和备份正常，不要当作模型训练缓存清理。',
      contextEvidence: '完整目录名匹配 Jupyter 的 .ipynb_checkpoints 约定，未验证文件正文' }
  }
  let evidence = role ? role.contextEvidence || `目录特征：${role.kind}` : ''
  if (role?.owner === 'Windows' && type !== 'folder' &&
      /^[a-z]:\\windows\\cursors\\/i.test(normalized) && !/\.(cur|ani|svg)$/i.test(normalized)) {
    role = { ...role, what: 'Windows 鼠标指针目录中的文件，具体作用仍需结合文件格式确认', confidence: 0.85 }
  }
  if (role?.owner) { owner = role.owner; ownerFromInstallRecord = false }
  if (!role && type === 'folder' && path.basename(normalized).toLowerCase() === 'logs' && owner === 'GitHub Copilot 应用现代化') {
    role = { kind: 'development-data', ownerSpecific: true,
      what: 'GitHub Copilot 应用现代化工具的诊断日志文件夹，用于记录 TypeScript Modernizer 的运行信息',
      result: '这些日志用于排查现代化任务问题；确认不再需要后才清理。', preserve: true, confidence: 0.97 }
    evidence = '已知 GitHub Copilot 应用现代化工作目录中的 logs 子目录'
  }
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
    evidence = role.evidence || '匹配公开软件别名与下载、备份、临时或缓存目录组合；未验证具体内容'
  }
  if (!role && type === 'folder') {
    const local = localFolderRole(normalized)
    if (local) {
      role = { ...local, result: advice[local.kind] || '建议保留，通过所属软件查看内容，不要整夹删除。' }
      evidence = '本地专业目录名称词典'
    }
  }
  if (!role && type !== 'folder') {
    const named = namedRoles.get(path.basename(normalized).toLowerCase())
    if (named) {
      const [kind, what] = named
      // A project manifest identifies its ecosystem, not an application named in an ancestor folder.
      if (['software-config', 'development-source', 'development-dependency'].includes(kind) &&
          !/\\(?:appdata|program files(?: \(x86\))?|steamapps)\\/i.test(normalized)) owner = ''
      role = { kind, what, result: advice[kind] || roles.find(r => r.kind === kind && !r.pattern)?.result || '建议保留，先确认所属软件和用途再处理。' }
      evidence = '已知项目或配置文件名'
    } else {
      const compound = compoundFormats.find(([suffix]) => normalized.toLowerCase().endsWith(suffix))
      const contextual = contextualFormat(extension, owner, normalized)
      role = compound ? { kind: compound[1], what: compound[2], domain: compound[3], preserve: true, result: advice[compound[1]], confidence: 0.85 } :
        contextual ? { ...contextual, result: advice[contextual.kind] || '建议保留，先通过所属软件查看和管理。' } : extensionRoles.get(extension) || roles.find(r => r.extensions?.includes(extension))
      if (role) evidence = `文件格式：${extension}`
    }
  }
  const ownerEvidence = ownerFromInstallRecord ? installedOwnerEvidence : owner ? `路径包含已知软件名称：${owner}` : installedOwnerEvidence
  return { owner, ownerEvidence, extension, role, evidence, translation: !role ? translateTechnicalName(normalized, type) : null }
}
function enrichExplanation(input, original) {
  const context = contextFor(input?.path || input?.name, input?.type)
  const normalized = path.normalize(String(input?.path || input?.name || ''))
  if (!context.role && original.kind === 'unknown' && isWindowsDirectoryPath(normalized)) {
    return { ...original, kind: 'unknown', owner: context.owner || '',
      what: context.owner ? `${context.owner}相关内容，位于 Windows 目录，具体作用尚未确认。` : '位于 Windows 目录，具体归属尚未确认；此位置也可能包含第三方应用。',
      result: '先核实所属应用和具体用途；若属于已安装应用，请使用它的卸载或管理功能。',
      source: 'protected-location', preserve: true, confidence: 0.3,
      evidence: ['Windows 目录位置本身不能证明文件属于系统组件'] }
  }
  if (context.role?.kind === 'database' && original.kind === 'thumbnail-cache' && /\\microsoft\\windows\\explorer\\thumbcache_[^\\]+\.db$/i.test(input?.path || '')) return original
  // A generic archive format must not hide a more precise update-cache rule.
  if (context.role?.kind === 'archive' && original.kind === 'windows-update-cache') return original
  if (original.source === 'audited-cache-rule' && context.evidence.startsWith('文件格式：')
    && !['document', 'security-data', 'design-project', 'virtual-disk', 'game-save'].includes(context.role?.kind)) {
    return original
  }
  if (original.kind === 'application-folder' && !context.role) return context.owner ? { ...original, owner: context.owner } : original
  if (context.role && context.evidence.startsWith('文件格式：') && original.source === 'local-rule' &&
    ['executable', 'program-resource'].includes(original.kind) && original.confidence >= 0.9) {
    return { ...original, owner: context.owner, evidence: [...(original.evidence || []), ownerEvidenceFor(context)] }
  }
  if (context.role) {
    const ownerPrefix = context.owner && !mentionsOwner(context.role.what, context.owner) ? context.owner + (context.role.ownerSpecific ? '的' : '相关目录中的') : ''
    const keepNarrowDownloadWording = original.source === 'narrow-folder-rule' && context.role.kind === 'personal-data'
    // A bare type name is not enough for someone who does not repair PCs: say how to look inside.
    const openableDetail = context.role.kind === 'document' ? '，打开能看到具体内容'
      : context.role.kind === 'media-file' ? (/音频|音乐|视频/.test(context.role.what) ? '，打开就能播放' : '，打开就能查看内容') : ''
    // Spread the local explanation first so recognitionTier / recognitionConfidence /
    // recognitionBasis survive; the explicit keys below still override semantics.
    return { ...original, kind: context.role.kind, owner: context.owner, what: keepNarrowDownloadWording ? original.what : context.role.completeDescription ? context.role.what : `${ownerPrefix}${context.role.what}${openableDetail}。`,
      result: keepNarrowDownloadWording ? original.result : context.role.result, source: 'context-rule', domain: context.role.domain, preserve: context.role.preserve === true,
      ...(context.role.cleanupRoute ? { cleanupRoute: context.role.cleanupRoute } : {}),
      ...(context.role.contextFormatKinds ? { contextFormatKinds: context.role.contextFormatKinds } : {}),
      confidence: context.role.confidence ?? (original.kind === context.role.kind ? Math.max(0.85, original.confidence || 0) : 0.85),
      evidence: [ownerEvidenceFor(context), context.evidence].filter(Boolean) }
  }
  if (context.translation && (original.kind === 'unknown' || (input?.type === 'folder' && !['known-directory', 'parent-context', 'application-folder'].includes(original.kind)))) return {
    ...original, kind: 'unknown', result: '具体内容需结合所属软件确认，建议先保留。', owner: context.owner, what: `${context.translation.text}相关${input?.type === 'folder' ? '文件夹' : '文件'}，具体内容需结合所属软件确认。`,
    localTranslation: context.translation.text, preserve: true, source: 'local-translation', confidence: 0.45,
    evidence: ['本地英文术语翻译，不代表已验证内容']
  }
  if (input?.type === 'folder' && !['known-directory', 'parent-context', 'unknown', 'application-folder'].includes(original.kind)) {
    return { kind: 'unknown', what: '一个文件夹，看不出里面装了什么。', result: '删掉的话，里面的东西会一起没，现在还说不准有多重要。', source: 'context-rule', confidence: 0.3, evidence: ['对象类型为文件夹'] }
  }
  if (!context.owner) return original
  if (original.source === 'local-rule' &&
    ['executable', 'program-resource'].includes(original.kind) && original.confidence >= 0.9) {
    return { ...original, owner: context.owner, evidence: [...(original.evidence || []), ownerEvidenceFor(context)] }
  }
  return { ...original, owner: context.owner, what: original.kind === 'unknown'
    ? `位于${context.owner}相关目录中的文件，具体用途尚未确认。`
    : mentionsOwner(original.what, context.owner) ? original.what : `${context.owner}相关目录中的${original.what.replace(/^这是/u, '')}`,
    evidence: [...(original.evidence || []), ownerEvidenceFor(context)] }
}
function publicFeatures(target, options) {
  // Lazy import keeps the shared explainer/context dependency acyclic at initialization.
  return require('./ai-features').publicFeatures(target, options)
}
module.exports = { contextFor, enrichExplanation, publicFeatures }
