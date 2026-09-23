const path = require('node:path').win32
const { contextFor } = require('./file-context')
const { explainFile } = require('./file-explainer')
const { describeSoftwarePurpose } = require('./software-purpose')
const { publicNameClues } = require('./public-name-clues')
const { termMeanings } = require('./local-terms')
const { recognitionPolicy } = require('./recognition-policy')
const { resolveRecognition, layeredDescription } = require('./recognition-evidence')

const FEATURE_VERSION = 13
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
  'unknown': '未确定'
}
const PRESERVED_KINDS = new Set(['system-data', 'security-data', 'account-data', 'chat-data',
  'cloud-data', 'game-save', 'software-config', 'software-plugin', 'development-dependency',
  'database', 'program-resource', 'license-data', 'executable', 'design-project', 'personal-data', 'mail-data', 'ai-model', 'unknown'])

function publicFeatures(target, { type = 'unknown', signature, folderOverview, recognitionEvidence, resolvedExplanation } = {}) {
  const normalized = path.normalize(String(target || ''))
  const isFolder = type === 'folder'
  const context = contextFor(normalized, isFolder ? 'folder' : undefined)
  let explanation = resolvedExplanation || resolveRecognition(explainFile({ path: normalized, type: isFolder ? 'folder' : 'file' }), signature, recognitionEvidence)
  const description = resolvedExplanation ? { roleKind: explanation.kind, what: explanation.what, impact: explanation.result } : layeredDescription(explanation, signature || { status: 'unknown' })
  const formatConflict = description.roleKind !== explanation.kind
  explanation = { ...explanation, kind: description.roleKind, what: description.what, result: description.impact }
  const nameClues = ['medical-data', 'security-data', 'account-data', 'chat-data'].includes(explanation.kind) ? [] : publicNameClues(normalized, isFolder ? 'folder' : type)
  const extension = !isFolder && /^\.[a-z0-9]{1,16}$/i.test(context.extension) ? context.extension : '未知'
  let software = explanation.owner || context.owner || '未确定'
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
    : ownerPurpose?.purposeConfidence > 0
      ? ownerPurpose
      : directRole.has(directPurpose.purposeCategory) && directPurpose.purposeConfidence > 0
        ? directPurpose
        : null
  const category = explanation.kind === 'executable' && purpose?.purposeConfidence > 0
    ? `${purpose.purposeLabel}程序`
    : KIND_LABELS[explanation.kind] || context.role?.what || '未确定'
  const policy = recognitionPolicy({ explanation, type: isFolder ? 'folder' : type, signature, contextRole: context.role, purpose })
  return {
    schemaVersion: FEATURE_VERSION,
    objectType: isFolder ? '文件夹' : type === 'file' ? '文件' : '对象类型尚未核实',
    software,
    softwarePurpose: purpose?.purposeLabel || '未确定',
    softwarePurposeSummary: purpose?.purposeSummary || '具体软件作用尚未确认',
    softwarePurposeConfidence: purpose?.purposeConfidence || 0,
    extension: isFolder ? '不适用（文件夹）' : extension,
    category,
    localDescription: explanation.kind === 'system-data' || explanation.source === 'verified-context' || formatConflict || (isFolder && context.role?.ownerSpecific) ? explanation.what : purpose?.purposeSummary || (explanation.localTranslation ? explanation.what : context.role ? `${software !== '未确定' ? software + '相关的' : ''}${context.role.what}。` : category),
    publicNameClues: nameClues,
    translatedNameClues: nameClues.filter(word => termMeanings.has(word)).map(word => ({ word, meaning: termMeanings.get(word) })),
    domain: explanation.domain || null,
    kind: explanation.kind,
    verifiedFormat: isFolder ? '不适用（文件夹）' : signature?.status === 'verified' ? signature.formatLabel : '尚未核实',
    formatKind: signature?.status === 'verified' ? signature.formatKind : null,
    impact: explanation.result || '具体处理影响尚未确认。',
    preserve: explanation.preserve === true || isFolder || PRESERVED_KINDS.has(explanation.kind) || signature?.formatKind === 'executable' || PRESERVED_KINDS.has(signature?.formatKind),
    preserveReason: isFolder ? '不提供整夹删除，不代表目录用途未知；可建议逐项检查内容' : '用途说明不会改变本地清理权限',
    recognitionTier: policy.tier,
    recognitionConfidence: policy.confidence,
    recognitionBasis: policy.localConclusion,
    recognitionAiInstruction: policy.aiInstruction,
    evidenceOrder: policy.evidenceOrder,
    folderOverview: isFolder && folderOverview ? folderOverview : null,
    evidence: [
      software !== '未确定' ? '匹配本地已知软件名称或目录特征' : '未确定软件归属',
      `本地用途分类：${category}`,
      isFolder ? (folderOverview?.summary ? '目录概览只统计当前层类型数量；没有读取正文或子目录内容' : '未展开目录内容；用途来自公开软件及目录命名线索') : signature?.status === 'verified' ? '本地有限文件头检查已识别格式；未验证完整内容，格式不等于用途或下载状态' : '格式尚未核实；目录和名称线索不等于内容验证'
    ]
  }
}

module.exports = { publicFeatures, FEATURE_VERSION }
