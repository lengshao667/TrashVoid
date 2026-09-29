const fs = require('node:fs/promises')
const path = require('node:path')
const blocked = new Set(['system-data', 'security-data', 'account-data', 'chat-data', 'cloud-data', 'medical-data'])
const resourceExtensions = new Set(['.pkg', '.pak', '.pck', '.vpk', '.bsa', '.ba2', '.rpf', '.ucas', '.utoc', '.bundle', '.asar', '.assets', '.ress', '.resource'])
const resourceDirectory = /^(pkg_assets|assets|resources|res|content|paks|data|streamingassets)$/i
const resourceMarker = /(^|[_-])(common|core|game|script|patch|shared|resource|asset|data|content)([_-]|\.|$)/i
const AGENT_ROOT_MARKERS = ['ja-netfilter.jar', 'config-jetbrains', 'plugins-jetbrains', 'scripts', 'vmoptions']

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

async function recognizeJetbrainsAgent(target, type) {
  const resolved = path.resolve(target)
  const volumeRoot = path.parse(resolved).root
  const parts = path.relative(volumeRoot, resolved).split(path.sep).filter(Boolean)
  const rootIndex = parts.findIndex(part => part.toLowerCase() === 'jetbra')
  if (rootIndex < 0) return null
  const root = path.join(volumeRoot, ...parts.slice(0, rootIndex + 1))
  if (!resolved.toLowerCase().startsWith(root.toLowerCase() + (resolved.toLowerCase() === root.toLowerCase() ? '' : path.sep))) return null
  if (!await safeParents(root)) return null
  const rootStat = await fs.lstat(root)
  if (!rootStat.isDirectory() || rootStat.isSymbolicLink()) return null
  const rootEntries = await fs.readdir(root, { withFileTypes: true })
  if (rootEntries.length > 128 || !AGENT_ROOT_MARKERS.every(name => rootEntries.some(entry => entry.name.toLowerCase() === name.toLowerCase()))) return null
  const nested = {}
  for (const dirname of ['config-jetbrains', 'plugins-jetbrains', 'scripts', 'vmoptions']) {
    const dir = path.join(root, dirname)
    const stat = await fs.lstat(dir)
    if (!stat.isDirectory() || stat.isSymbolicLink()) return null
    const entries = await fs.readdir(dir, { withFileTypes: true })
    if (entries.length > 128 || entries.some(entry => entry.isSymbolicLink())) return null
    nested[dirname] = entries.filter(entry => entry.isFile()).map(entry => entry.name.toLowerCase())
  }
  const confs = nested['config-jetbrains'].filter(name => name.endsWith('.conf')).length
  const plugins = nested['plugins-jetbrains'].filter(name => name.endsWith('.jar')).length
  const hasInstall = nested.scripts.some(name => name.startsWith('install'))
  const hasUninstall = nested.scripts.some(name => name.startsWith('uninstall'))
  const vmoptions = nested.vmoptions.filter(name => name.endsWith('.vmoptions')).length
  if (confs < 2 || plugins < 2 || !hasInstall || !hasUninstall || vmoptions < 4) return null

  const marker = path.relative(root, resolved).split(path.sep).filter(Boolean).map(part => part.toLowerCase())
  const basename = path.basename(resolved).toLowerCase()
  let what = '这是 JetBrains IDE 配套的第三方 Java Agent 工具包，包含网络规则插件、各 IDE 启动参数和安装脚本；可能改变 IDE 网络或授权校验行为。'
  let result = '如果不是你有意安装的开发工具，请勿运行其中脚本。仅删除此目录可能无法撤销已写入 IDE 的启动参数。'
  let kind = 'program-resource'
  let confidence = 0.99
  if (type !== 'folder' && basename === 'ja-netfilter.jar') {
    what = 'ja-netfilter Java Agent 主程序，配合 JetBrains 专用插件和启动参数运行，可拦截或修改 IDE 的网络请求及授权校验行为。'
    result = '不建议直接运行或删除；先确认哪些 IDE 启动参数引用了它，再通过可信方式清除关联配置。'
  } else if (marker.includes('vmoptions') && basename.endsWith('.vmoptions')) {
    what = 'JetBrains IDE 的 JVM 启动参数文件；此工具包中的版本可能配置 Java Agent，在 IDE 启动时加载。'
    result = '修改或删除可能影响 IDE 启动，也可能移除 Agent 加载项；请先备份并核对具体参数。'
    kind = 'software-config'
  } else if (marker.includes('config-jetbrains') && basename.endsWith('.conf')) {
    what = 'ja-netfilter 插件的规则配置文件，可能规定 IDE 网络请求的匹配和处理方式。'
    result = '删除或修改可能改变 Agent 行为；请勿把它当普通缓存处理。'
    kind = 'software-config'
  } else if (marker.includes('plugins-jetbrains') && basename.endsWith('.jar')) {
    what = 'JetBrains 专用 ja-netfilter 插件，配合 Agent 处理 IDE 网络请求或授权校验。'
    result = '移除可能改变 JetBrains IDE 的启动或校验行为；不要单独运行。'
    kind = 'program-resource'
  } else if (marker.includes('scripts')) {
    what = 'JetBrains Agent 的安装或卸载脚本，可能修改 IDE 的 JVM 启动参数。'
    result = '不要运行来历不明的脚本；先查看并核对它将修改的 IDE 配置。'
    kind = 'development-source'
  }
  return { owner: 'JetBrains IDE 第三方 Agent 工具', kind, source: 'verified-context', confidence, preserve: true, what, result,
    evidence: ['目录名、Agent 主程序、插件、配置、安装脚本和多款 IDE 启动参数相互印证', '仅依据文件名与目录结构，未读取脚本或配置正文'] }
}

async function recognizeSpdxCatalog(target, type) {
  const resolved = path.resolve(target)
  const candidates = []
  let current = type === 'folder' ? resolved : path.dirname(resolved)
  for (let depth = 0; depth < 3; depth++) {
    candidates.push(current)
    const parent = path.dirname(current)
    if (parent === current) break
    current = parent
  }
  for (const root of candidates) {
    if (!await safeParents(root)) continue
    const stat = await fs.lstat(root).catch(() => null)
    if (!stat?.isDirectory() || stat.isSymbolicLink()) continue
    const entries = await fs.readdir(root, { withFileTypes: true }).catch(() => [])
    if (entries.length > 128) continue
    const hasLicenseText = entries.some(entry => entry.name.toLowerCase() === 'license.md' && entry.isFile())
    const hasJsonList = entries.some(entry => entry.name.toLowerCase() === 'licenses.json' && entry.isFile())
    const hasSpdxDir = entries.some(entry => entry.name.toLowerCase() === 'spdx' && entry.isDirectory())
    const hasOthersDir = entries.some(entry => entry.name.toLowerCase() === 'others' && entry.isDirectory())
    if (!(hasLicenseText && hasJsonList && hasSpdxDir && hasOthersDir)) continue
    const relative = path.relative(root, resolved).split(path.sep).filter(Boolean)
    const base = path.basename(resolved).toLowerCase()
    const insideCatalogSubdir = ['spdx', 'others'].includes(relative[0]?.toLowerCase())
    const belongs = type === 'folder'
      ? resolved.toLowerCase() === root.toLowerCase() || (relative.length === 1 && insideCatalogSubdir)
      : resolved.toLowerCase() === path.join(root, 'license.md').toLowerCase() ||
        resolved.toLowerCase() === path.join(root, 'licenses.json').toLowerCase() ||
        (insideCatalogSubdir && relative.length <= 3 && ['.md', '.txt', '.json', '.yaml', '.yml'].includes(path.extname(base)))
    if (!belongs) continue
    const what = type === 'folder'
      ? 'SPDX 开源许可证清单资料，包含标准化许可证标识、许可证文本和机器可读清单。'
      : base === 'licenses.json'
        ? 'SPDX 许可证清单的机器可读数据文件，记录许可证标识和相关资料。'
        : 'SPDX 开源许可证文本或条目资料，用于识别软件许可条款。'
    return { owner: 'SPDX License List', kind: 'license-data', source: 'verified-context', confidence: 0.99, preserve: true, what,
      result: '这是许可证与版权说明资料。删除通常不影响软件运行，但会移除确认许可条件和软件归属的重要依据，建议保留。',
      evidence: ['license.md、licenses.json、spdx 和 others 目录结构相互印证', '只检查名称与类型，未读取许可证正文'] }
  }
  return null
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
  if (blocked.has(explanation.kind)) return null
  const directory = path.dirname(target)
  try {
    if (!await safeParents(target)) return null
    const agentEvidence = await recognizeJetbrainsAgent(target, type)
    if (agentEvidence) return agentEvidence
    const licenseEvidence = await recognizeSpdxCatalog(target, type)
    if (licenseEvidence) return licenseEvidence
    if (type !== 'file') return null
    const facts = await siblingFacts(directory)
    return await knownProductEvidence(target, directory, facts) || genericResourceEvidence(target, explanation, directory, facts)
  } catch { return null }
}

function resolveRecognition(explanation, signature, evidence) {
  if (blocked.has(explanation.kind)) return explanation
  if (evidence?.source === 'verified-context' && evidence.confidence >= 0.95) return { ...explanation, ...evidence,
    formatConflict: signature?.status === 'verified' && signature.formatKind !== evidence.kind }
  if (evidence && signature?.status !== 'verified') return { ...explanation, ...evidence }
  if (evidence && signature?.formatKind === evidence.kind) return { ...explanation, ...evidence, confidence: Math.max(evidence.confidence, explanation.confidence || 0) }
  return explanation
}
function layeredDescription(explanation, signature) {
  if (explanation.source === 'verified-context' && explanation.confidence >= 0.95) {
    return { roleKind: explanation.kind, what: explanation.what, impact: explanation.result }
  }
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
