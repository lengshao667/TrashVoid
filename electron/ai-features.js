const path = require('node:path').win32
const os = require('node:os')
const { contextFor } = require('./file-context')
const { explainFile } = require('./file-explainer')
const { describeSoftwarePurpose } = require('./software-purpose')
const { publicNameClues, publicContextClues } = require('./public-name-clues')
const { termMeanings } = require('./local-terms')
const { recognitionPolicy } = require('./recognition-policy')
const { resolveRecognition, layeredDescription } = require('./recognition-evidence')
const { publicIdentityText, redactFeaturePaths } = require('./ai-privacy')
const { PRESERVED_KINDS } = require('./file-action-policy')

const FEATURE_VERSION = 21
// Only canonical public product names may leave the machine, never a raw filename.
const EXECUTABLE_PRODUCTS = new Map([
  ['steam', 'Steam'], ['origin', 'EA Origin'], ['originpro', 'OriginPro'],
  ['obs64', 'OBS Studio'], ['obs32', 'OBS Studio'], ['obs', 'OBS Studio'],
  ['chrome', 'Google Chrome'], ['msedge', 'Microsoft Edge'], ['firefox', 'Firefox'],
  ['cloudmusic', '网易云音乐'], ['qqmusic', 'QQ 音乐'], ['spotify', 'Spotify'],
  ['jianyingpro', '剪映专业版'], ['capcut', 'CapCut'], ['code', 'Visual Studio Code'],
  ['weixin', '微信'], ['wechat', '微信'], ['qq', 'QQ'], ['discord', 'Discord'],
  ['hogwartslegacy', '《霍格沃茨之遗》'], ['blender', 'Blender'], ['trashvoid', 'TrashVoid']
])
const KIND_LABELS = {
  'shader-cache': '游戏或图形程序着色器缓存',
  'browser-gpu-cache': '浏览器图形渲染缓存',
  'browser-code-cache': '浏览器网页脚本编译缓存',
  'browser-cache': '浏览器网页缓存',
  'application-cache': '软件缓存数据',
  'thumbnail-cache': '图片或视频缩略图缓存',
  'temporary-file': '软件临时文件',
  'temporary-directory-item': '临时目录中的工作数据',
  'windows-update-cache': 'Windows 更新下载缓存',
  'update-package': '更新安装文件',
  'installer': '软件安装程序',
  'backup-file': '备份或旧版本文件',
  'crash-dump': '程序崩溃转储',
  'trace-log': '事件跟踪日志',
  'log-file': '软件日志',
  'executable': 'Windows 可执行程序',
  'system-data': 'Windows 系统资源',
  'cursor-resource': '鼠标指针资源',
  'program-resource': '程序组件或资源包',
  'database': '数据库文件',
  'ai-model': 'AI 模型文件',
  'archive': '压缩归档文件',
  'license-data': 'SPDX 许可证资料',
  'development-data': '开发工具工作数据',
  'unknown': '未确定'
}

// Where a file lives is the strongest evidence for explaining it, and the shape of a Windows
// path is the same on every machine. Only the parts that belong to this person are replaced:
// the drive letter, the account folder, and any folder the user named themselves. Public
// technical segments travel as they are, because "AppData\Local\<目录>\Cache" says nothing about
// who owns the computer, while "Documents\税务\2026" would. Raw file names never travel.
const ACCOUNT_FOLDER = '<用户>'
const PRIVATE_FOLDER = '<目录>'
const SYSTEM_DRIVE = '<系统盘>'
const DATA_DRIVE = '<数据盘>'
const PUBLIC_PATH_SEGMENTS = new Set([
  'users', 'appdata', 'local', 'locallow', 'roaming', 'programs', 'program files', 'program files (x86)',
  'programdata', 'windows', 'temp', 'tmp', 'cache', 'caches', 'logs', 'log', 'config', 'configs',
  'settings', 'plugins', 'plugin', 'extensions', 'extension', 'update', 'updates', 'backup', 'backups',
  'user data', 'data', 'crashdumps', 'packages', 'common', 'steamapps', 'resources', 'bin', 'lib', 'libs',
  'shaders', 'shadercache', 'downloads', 'documents', 'desktop', 'pictures', 'videos', 'music',
  'saves', 'savegames', 'profiles', 'profile', 'assets', 'content', 'webcache', 'gpucache',
  'code cache', 'service worker', 'indexeddb', 'driver', 'drivers', 'system32', 'syswow64'
])
// An installer name is a statement about the file's role, not about its owner, so the conclusion
// may travel while the name stays home. "setup.exe" and "unins000.exe" are worth recognising;
// "MySecretProduct.exe" must never appear in the request.
const INSTALLER_STEM = /^(?:setup|install(?:er|ation)?|update|updater|patch|unins\d*|uninstall(?:er)?|remove|repair)(?:[ _-]?\d+)?(?:[ _-](?:x64|x86|amd64|arm64|all|web|offline|online|full|signed|latest))?$/i
const asciiOnly = value => /^[\x20-\x7e]+$/.test(value)

// Product words that are already public: the shipped catalogue of known software plus whatever
// identity was recognised on this machine. Such a segment adds no information beyond the
// `software` field, so it may stay in the path shape and keeps the structure readable.
let publicProductWords = null
function productWords() {
  if (publicProductWords) return publicProductWords
  const { software } = require('./file-knowledge')
  const words = new Set()
  for (const [token, owner] of software) {
    for (const word of `${token} ${owner}`.split(/[^\p{L}\p{N}]+/u)) {
      const lower = word.toLowerCase()
      if (lower.length >= 3 && asciiOnly(lower)) words.add(lower)
    }
  }
  publicProductWords = words
  return words
}

function accountFolderNames() {
  const names = new Set()
  try {
    const parts = path.normalize(os.homedir()).split('\\').filter(Boolean)
    if (parts.length) names.add(parts[parts.length - 1].toLowerCase())
  } catch {}
  if (process.env.USERNAME) names.add(String(process.env.USERNAME).toLowerCase())
  return names
}

function publicFileNameKind(fileName) {
  const stem = path.basename(String(fileName || ''), path.extname(String(fileName || '')))
  if (!stem || stem.length > 40 || !asciiOnly(stem)) return ''
  return INSTALLER_STEM.test(stem) ? '安装程序或卸载程序' : ''
}

function publicPathShape(targetPath, isFolder) {
  const normalized = path.normalize(String(targetPath || ''))
  if (!/^[a-z]:\\/i.test(normalized)) return ''
  const directory = isFolder ? normalized : path.dirname(normalized)
  const accounts = accountFolderNames()
  const products = productWords()
  const systemDrive = String(process.env.SystemRoot || 'C:\\').slice(0, 2).toLowerCase()
  const parts = directory.split('\\').filter(Boolean)
  const shaped = parts.map((part, index) => {
    if (index === 0) return part.toLowerCase() === systemDrive ? SYSTEM_DRIVE : DATA_DRIVE
    const lower = part.toLowerCase()
    if (parts[index - 1]?.toLowerCase() === 'users') return ACCOUNT_FOLDER
    if (accounts.has(lower)) return ACCOUNT_FOLDER
    if (lower.length <= 40 && PUBLIC_PATH_SEGMENTS.has(lower)) return part
    if (lower.length <= 40 && asciiOnly(part) && products.has(lower)) return part
    return PRIVATE_FOLDER
  })
  return `${shaped.slice(-7).join('\\')}\\`
}

function publicFeatures(target, { type = 'unknown', signature, folderOverview, recognitionEvidence, resolvedExplanation } = {}) {
  const normalized = path.normalize(String(target || ''))
  const isFolder = type === 'folder'
  const context = contextFor(normalized, isFolder ? 'folder' : undefined)
  let explanation = resolvedExplanation || resolveRecognition(explainFile({ path: normalized, type: isFolder ? 'folder' : 'file' }), signature, recognitionEvidence)
  const description = resolvedExplanation ? { roleKind: explanation.kind, what: explanation.what, impact: explanation.result } : layeredDescription(explanation, signature || { status: 'unknown' })
  const formatConflict = description.roleKind !== explanation.kind
  // Mirror recognition-engine: the description sharpens the statement only and must not inject
  // a `preserve` flag, which would change deletion permission from the recognition layer.
  explanation = { ...explanation, kind: description.roleKind, what: description.what, result: description.impact }
  const nameClues = ['medical-data', 'security-data', 'account-data', 'chat-data'].includes(explanation.kind) ? [] : publicNameClues(normalized, isFolder ? 'folder' : type)
  const extension = !isFolder && /^\.[a-z0-9]{1,16}$/i.test(context.extension) ? context.extension : '未知'
  const product = explanation.productIdentity
  if (product?.publicIdentity !== false && product?.name && product.nameStatus !== 'conflicting' &&
      (['executable', 'installer'].includes(explanation.kind) || (isFolder && /-directory$/.test(product.role || '')))) {
    nameClues.push(publicIdentityText(product.name))
  }
  let software = product?.publicIdentity === false ? '未确定' : publicIdentityText(explanation.owner || context.owner) || '未确定'
  if (!isFolder && extension === '.exe' && (!signature?.formatKind || signature.formatKind === 'executable')) {
    const product = EXECUTABLE_PRODUCTS.get(path.basename(normalized, path.extname(normalized)).toLowerCase())
    if (product) software = product
    if (normalized.split('\\').some(part => /^originlab$|^originpro(?:[ .-]\d.*)?$/i.test(part))) software = 'OriginPro'
  }
  const subjectName = isFolder
    ? path.basename(normalized)
    : path.basename(normalized, path.extname(normalized))
  const directPurpose = describeSoftwarePurpose({ name: subjectName })
  const ownerPurpose = software !== '未确定' ? describeSoftwarePurpose({ name: software }) : null
  const directRole = new Set(['system-component', 'software-update', 'background-service', 'launcher',
    'runtime-component', 'development-component', 'plugin-component', 'media-component'])
  const purpose = (isFolder && directPurpose.purposeConfidence > 0)
    ? directPurpose
    : directRole.has(directPurpose.purposeCategory) && directPurpose.purposeConfidence > 0
      ? directPurpose
      : ownerPurpose?.purposeConfidence > 0
        ? ownerPurpose
        : null
  const category = explanation.kind === 'executable' && purpose?.purposeConfidence > 0
    ? `${purpose.purposeLabel}程序`
    : KIND_LABELS[explanation.kind] || context.role?.what || '未确定'
  const policy = recognitionPolicy({ explanation, type: isFolder ? 'folder' : type, signature,
    contextRole: recognitionEvidence || (context.role?.pattern ? context.role : null), purpose: resolvedExplanation ? undefined : purpose })
  const basename = path.basename(normalized)
  const publicNames = new Set([software, ...nameClues].map(name => name.toLowerCase()))
  const publicDescription = text => {
    let value = String(text || '')
    if (product?.publicIdentity === false && product.name) value = value.split(product.name).join('这个应用')
    if (explanation.recycleIdentity?.originalName) value = value.split(explanation.recycleIdentity.originalName).join('原文件')
    return basename.length > 1 && !publicNames.has(basename.toLowerCase())
      ? value.split(basename).join(isFolder ? '这个文件夹' : '这个文件') : value
  }
  return redactFeaturePaths({
    schemaVersion: FEATURE_VERSION,
    objectType: isFolder ? '文件夹' : type === 'file' ? '文件' : '对象类型尚未核实',
    pathShape: publicPathShape(normalized, isFolder),
    pathShapeNote: '路径结构用于说明文件来自哪里。<系统盘>/<数据盘> 是盘符占位符，<用户> 是账号文件夹占位符，<目录> 是未列入公开名单的目录名；只保留公开名单中的通用目录名和产品词，登记过的安装目录也不例外。原始文件名、完整文件内容和目录清单不会发送；只补充少量产品名称、厂家、版本及关联结论。私人项目名称与回收站原名仅用于本地说明。',
    fileNameKind: isFolder ? '' : publicFileNameKind(basename),
    software,
    productIdentity: product ? {
      name: product.publicIdentity === false ? '' : publicIdentityText(product.name),
      publisher: product.publicIdentity === false ? '' : publicIdentityText(product.publisher),
      version: product.publicIdentity === false ? '' : /^[\w.+ -]{1,64}$/.test(product.version || '') ? product.version : '',
      componentProducer: product.publicIdentity === false ? '' : publicIdentityText(product.componentProducer),
      componentVersion: product.publicIdentity === false ? '' : /^[\w.+ -]{1,64}$/.test(product.componentVersion || '') ? product.componentVersion : '',
      nameStatus: product.nameStatus, publisherStatus: product.publisherStatus,
      source: product.source, engine: product.engine, role: product.role
    } : null,
    identityConflict: explanation.identityConflict === true,
    storageContext: explanation.recycleIdentity ? '回收站中的已删除内容' : '',
    softwarePurpose: purpose?.purposeLabel || '未确定',
    softwarePurposeSummary: publicDescription(purpose?.purposeSummary || '具体软件作用尚未确认'),
    softwarePurposeConfidence: purpose?.purposeConfidence || 0,
    extension: isFolder ? '不适用（文件夹）' : extension,
    category,
    localDescription: publicDescription(explanation.aiDescription || (resolvedExplanation || signature?.status === 'verified' || (!isFolder && !['unknown', 'executable'].includes(explanation.kind)) || explanation.kind === 'system-data' || explanation.source === 'verified-context' || formatConflict || (context.role && explanation.source === 'context-rule') || (isFolder && context.role?.ownerSpecific) ? explanation.what : purpose?.purposeSummary || (explanation.localTranslation ? explanation.what : context.role ? `${software !== '未确定' ? software + '相关的' : ''}${context.role.what}。` : category))),
    knownSystemDirectory: isFolder && context.role?.owner === 'Windows' && context.role?.confidence >= 0.99,
    publicNameClues: nameClues,
    publicContextClues: publicContextClues(normalized, isFolder ? 'folder' : type),
    translatedNameClues: nameClues.filter(word => termMeanings.has(word)).map(word => ({ word, meaning: termMeanings.get(word) })),
    domain: explanation.domain || null,
    kind: explanation.kind,
    verifiedFormat: isFolder ? '不适用（文件夹）' : signature?.status === 'verified' ? signature.formatLabel : '尚未核实',
    formatKind: signature?.status === 'verified' ? signature.formatKind : null,
    impact: publicDescription(explanation.result || '具体处理影响尚未确认。'),
    preserve: explanation.preserve === true || isFolder || PRESERVED_KINDS.has(explanation.kind) || signature?.formatKind === 'executable' || PRESERVED_KINDS.has(signature?.formatKind),
    preserveReason: isFolder ? '不提供整夹删除，不代表目录用途未知；可建议逐项检查内容' : '用途说明不会改变本地清理权限',
    recognitionTier: policy.tier,
    recognitionConfidence: policy.confidence,
    recognitionBasis: policy.localConclusion,
    recognitionAiInstruction: policy.aiInstruction,
    evidenceOrder: policy.evidenceOrder,
    folderOverview: isFolder && folderOverview ? folderOverview : null,
    evidence: [
      ...(product?.source ? [product.source, '产品字段是本地身份线索，不是安全认证；组件制作方与使用它的应用分开判断'] : []),
      ...(explanation.recycleIdentity ? ['已读取配对回收站记录；原始名称和位置仅用于本地说明，不发送'] : []),
      software !== '未确定' ? '匹配本地已知软件名称或目录特征' : '未确定软件归属',
      `本地用途分类：${category}`,
      isFolder ? (folderOverview?.summary ? '目录概览只统计当前层类型数量；没有读取正文或子目录内容' : '未展开目录内容；用途来自公开软件及目录命名线索') : signature?.status === 'verified' ? '本地有限文件头检查已识别格式；未验证完整内容，格式不等于用途或下载状态' : '格式尚未核实；目录和名称线索不等于内容验证'
    ]
  })
}

function publicApplicationFeatures(application) {
  if (!application?.identityVerified || !['installed-registry', 'appx'].includes(application.source)) {
    throw new Error('尚未确认这条应用登记，请刷新应用列表后再分析。')
  }
  const publicText = publicIdentityText
  const name = publicText(application.name)
  if (!name) throw new Error('应用名称无法用于公开资料检索。')
  const publisher = publicText(application.publisher)
  const purpose = describeSoftwarePurpose({ name, publisher, identityVerified: true })
  return redactFeaturePaths({
    schemaVersion: FEATURE_VERSION, objectType: '应用', kind: 'application',
    software: name, applicationVersion: publicText(application.version), applicationPublisher: publisher,
    identitySource: application.source === 'appx' ? 'Windows 应用包清单' : 'Windows 安装登记',
    category: '已登记应用', publicNameClues: [name], publicContextClues: publisher ? [publisher] : [],
    softwarePurpose: purpose.purposeLabel, softwarePurposeSummary: purpose.purposeSummary,
    softwarePurposeConfidence: purpose.purposeConfidence,
    localDescription: purpose.purposeConfidence > 0 ? purpose.purposeSummary : '应用身份已在本机登记，具体用途需要进一步核对。',
    preserve: true, recognitionTier: 'installed-application',
    recognitionAiInstruction: '安装登记确认应用名称与版本，不代表已验证程序安全性。按名称、发布者和版本核对公开用途；不要把它解释成匿名文件夹。'
  })
}

module.exports = { publicFeatures, publicApplicationFeatures, FEATURE_VERSION }
