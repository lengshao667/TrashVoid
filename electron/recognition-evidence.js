const fs = require('node:fs/promises')
const path = require('node:path')
const blocked = new Set(['system-data', 'security-data', 'account-data', 'chat-data', 'cloud-data', 'medical-data'])

// Bounded local probes. Only fixed public facts leave this module, never configuration text.
async function collectRecognitionEvidence(target, explanation, type = 'file') {
  if (type !== 'file' || blocked.has(explanation.kind)) return null
  const directory = path.dirname(target)
  try {
    let parent = directory
    while (true) {
      if ((await fs.lstat(parent)).isSymbolicLink()) return null
      const next = path.dirname(parent)
      if (next === parent) break
      parent = next
    }
    if (path.extname(target).toLowerCase() !== '.pkg' || path.basename(directory).toLowerCase() !== 'pkg_assets') return null
    const siblings = await Promise.all(['common_res.pkg', 'core_res.pkg', 'game_script.pkg'].map(async name => {
      const stat = await fs.lstat(path.join(directory, name)).catch(() => null)
      return stat?.isFile() && !stat.isSymbolicLink()
    }))
    if (!siblings.every(Boolean)) return null
    const config = path.join(path.dirname(directory), 'iworld.cfg')
    const before = await fs.lstat(config)
    if (!before.isFile() || before.isSymbolicLink() || before.size > 16384) return null
    const handle = await fs.open(config, 'r')
    let text
    try {
      const stat = await handle.stat()
      if (stat.ino !== before.ino || stat.size !== before.size) return null
      const buffer = Buffer.alloc(16384)
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0)
      const after = await handle.stat()
      if (after.mtimeMs !== before.mtimeMs || after.size !== before.size) return null
      text = buffer.subarray(0, bytesRead).toString('utf8')
    } finally { await handle.close() }
    if (!/hello-miniworld/.test(text) || !/\b(?:[a-z]+\.)?mini1\.cn\b/.test(text)) return null
    return { owner: '迷你世界', kind: 'program-resource', source: 'verified-context', confidence: 0.95, preserve: true,
      what: '迷你世界的游戏资源包，用于加载游戏运行需要的资源。',
      result: '删除可能导致游戏资源缺失、无法运行或需要重新下载修复。',
      evidence: ['配套资源包结构与已知游戏一致', '本地配置匹配公开产品标识；未上传配置内容'] }
  } catch { return null }
}

function resolveRecognition(explanation, signature, evidence) {
  if (blocked.has(explanation.kind)) return explanation
  if (evidence && signature?.status !== 'verified') return { ...explanation, ...evidence }
  return explanation
}
function layeredDescription(explanation, signature) {
  if (signature.status !== 'verified') return { what: explanation.what, impact: explanation.result, roleKind: explanation.kind }
  const roleKind = explanation.kind
  const archive = signature.formatKind === 'archive'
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
