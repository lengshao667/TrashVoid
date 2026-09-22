const fs = require('node:fs/promises')
const path = require('node:path')
const blocked = new Set(['system-data', 'security-data', 'account-data', 'chat-data', 'cloud-data', 'medical-data'])
const resourceExtensions = new Set(['.pkg', '.pak', '.pck', '.vpk', '.bsa', '.ba2', '.rpf', '.ucas', '.utoc', '.bundle', '.asar', '.assets', '.ress', '.resource'])
const resourceDirectory = /^(pkg_assets|assets|resources|res|content|paks|data|streamingassets)$/i
const resourceMarker = /(^|[_-])(common|core|game|script|patch|shared|resource|asset|data|content)([_-]|\.|$)/i

async function safeParents(target) {
  let current = path.dirname(target)
  while (true) {
    if ((await fs.lstat(current)).isSymbolicLink()) return false
    const next = path.dirname(current)
    if (next === current) return true
    current = next
  }
}

async function siblingFacts(directory) {
  const names = new Set()
  let resourceCount = 0, markerCount = 0, inspected = 0
  const stream = await fs.opendir(directory)
  for await (const entry of stream) {
    if (++inspected > 256) break
    if (!entry.isFile() || entry.isSymbolicLink()) continue
    const name = entry.name.toLowerCase()
    names.add(name)
    if (resourceExtensions.has(path.extname(name))) resourceCount++
    if (resourceMarker.test(name)) markerCount++
  }
  return { names, resourceCount, markerCount, bounded: inspected <= 256 }
}

async function boundedText(filename, maxBytes = 16384) {
  const before = await fs.lstat(filename)
  if (!before.isFile() || before.isSymbolicLink() || before.size > maxBytes) return ''
  const handle = await fs.open(filename, 'r')
  try {
    const opened = await handle.stat()
    if (opened.ino !== before.ino || opened.size !== before.size) return ''
    const buffer = Buffer.alloc(maxBytes)
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0)
    const after = await handle.stat()
    if (after.mtimeMs !== before.mtimeMs || after.size !== before.size) return ''
    return buffer.subarray(0, bytesRead).toString('utf8')
  } finally { await handle.close() }
}

async function knownProductEvidence(target, directory, facts) {
  if (path.extname(target).toLowerCase() !== '.pkg' || path.basename(directory).toLowerCase() !== 'pkg_assets') return null
  if (!['common_res.pkg', 'core_res.pkg', 'game_script.pkg'].every(name => facts.names.has(name))) return null
  const text = await boundedText(path.join(path.dirname(directory), 'iworld.cfg')).catch(() => '')
  if (!/hello-miniworld/.test(text) || !/\b(?:[a-z]+\.)?mini1\.cn\b/.test(text)) return null
  return { owner: '迷你世界', kind: 'program-resource', source: 'verified-context', confidence: 0.95, preserve: true,
    what: '迷你世界的游戏资源包，用于加载游戏运行需要的资源。',
    result: '删除可能导致游戏资源缺失、无法运行或需要重新下载修复。',
    evidence: ['配套资源包结构与已知游戏一致', '本地配置匹配公开产品标识；未上传配置内容'] }
}

function genericResourceEvidence(target, explanation, directory, facts) {
  const extension = path.extname(target).toLowerCase()
  if (!resourceExtensions.has(extension) || !resourceDirectory.test(path.basename(directory))) return null
  if (/[\\/](documents|desktop|downloads|pictures|videos|music|文档|桌面|下载|图片|视频|音乐)[\\/]/i.test(target)) return null
  const applicationArea = /[\\/](appdata|program files(?: \(x86\))?|programdata|steamapps|games)[\\/]/i.test(target)
  if (!facts.bounded || (!applicationArea && !explanation.owner) || (facts.resourceCount < 2 && facts.markerCount < 2)) return null
  const owner = explanation.owner || ''
  return { owner, kind: 'program-resource', source: 'verified-context', confidence: owner ? 0.92 : 0.82, preserve: true,
    what: owner ? `${owner}的程序资源包，用于加载运行所需的素材或组件。` : '应用或游戏的程序资源包，用于加载运行所需的素材或组件。',
    result: '删除可能导致所属应用缺少资源、功能异常或需要重新下载修复。',
    evidence: ['资源目录与多个配套资源文件相互印证', owner ? '路径匹配本地已知应用' : '未确定具体所属应用'] }
}

// Bounded local probes. Only fixed public facts leave this module, never configuration text.
async function collectRecognitionEvidence(target, explanation, type = 'file') {
  if (type !== 'file' || blocked.has(explanation.kind)) return null
  const directory = path.dirname(target)
  try {
    if (!await safeParents(target)) return null
    const facts = await siblingFacts(directory)
    return await knownProductEvidence(target, directory, facts) || genericResourceEvidence(target, explanation, directory, facts)
  } catch { return null }
}

function resolveRecognition(explanation, signature, evidence) {
  if (blocked.has(explanation.kind)) return explanation
  if (evidence && signature?.status !== 'verified') return { ...explanation, ...evidence }
  if (evidence && signature?.formatKind === evidence.kind) return { ...explanation, ...evidence, confidence: Math.max(evidence.confidence, explanation.confidence || 0) }
  return explanation
}
function layeredDescription(explanation, signature) {
  if (signature.status !== 'verified') return { what: explanation.what, impact: explanation.result, roleKind: explanation.kind }
  const roleKind = explanation.kind
  const archive = signature.formatKind === 'archive'
  const protectedFormat = new Set(['database', 'ai-model', 'security-data', 'medical-data', 'program-resource'])
  if (protectedFormat.has(signature.formatKind) && ['unknown', 'temporary-file', 'temporary-directory-item', 'program-resource'].includes(roleKind)) {
    const impacts = {
      database: '删除可能丢失软件状态、记录或用户资料，需要先确认所属应用。',
      'ai-model': '删除后相关 AI 功能可能无法使用，并可能需要重新下载模型。',
      'security-data': '删除可能失去账号、解密或签名能力，建议保留。',
      'medical-data': '可能包含医学或生物资料，建议保留并确认来源。',
      'program-resource': '删除可能导致依赖它的软件功能失效，需要先确认所属软件。'
    }
    return { roleKind: signature.formatKind, what: `文件头显示这是 ${signature.formatLabel}；文件名或目录看似临时，也不能按普通临时文件处理。`, impact: impacts[signature.formatKind] }
  }
  if (roleKind === 'partial-download') return { roleKind, what: `这是标记为未完成下载的 ${signature.formatLabel}，下载状态和内部格式是两回事。`, impact: '继续下载可能会用到它；移除会丢失当前已下载的部分内容。' }
  if (archive && roleKind === 'temporary-file') return { roleKind, what: `这是以临时文件形式保存的 ${signature.formatLabel}，可能用于下载、安装或解包。`, impact: '如果任务仍在进行，移除可能中断任务；需要先确认所属软件和包内内容是否还需要。' }
  if (signature.formatKind === 'program-resource' && ['unknown', 'temporary-file', 'program-resource'].includes(roleKind)) return {
    roleKind: 'program-resource', what: '这是供软件加载的本地程序组件，用于提供软件功能，文件名里有 tmp 也不能当作普通临时垃圾。', impact: '移除可能导致依赖它的软件功能失效，需要先确认所属软件是否仍在使用。'
  }
  if (roleKind === 'temporary-file') return { roleKind, what: `这是以临时文件形式保存的 ${signature.formatLabel}，不能只凭临时文件名判断是否还需要。`, impact: '可能仍被下载、安装或软件工作过程使用；请先确认任务状态和内容。' }
  if (roleKind === 'unknown') return { roleKind: signature.formatKind, what: `文件头显示这是 ${signature.formatLabel}；具体来源和用途还需要确认。`, impact: '格式已识别，但尚未验证具体内容，建议先查看所属软件或资料。' }
  if (['media-file', 'document', 'archive', 'executable', 'installer', 'program-resource'].includes(roleKind) && roleKind !== signature.formatKind && !(roleKind === 'installer' && signature.formatKind === 'executable')) {
    return { roleKind: signature.formatKind, what: `文件头显示这是 ${signature.formatLabel}，与文件名称所示的类型不同；具体用途需要确认。`, impact: '不要仅凭文件名打开或处理它；请先核对来源和所属软件。' }
  }
  return { roleKind, what: explanation.what, impact: explanation.result }
}

module.exports = { collectRecognitionEvidence, resolveRecognition, layeredDescription }
