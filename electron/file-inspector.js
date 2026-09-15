const fs = require('node:fs/promises')
const path = require('node:path')
const { randomUUID } = require('node:crypto')
const { explainFile, buildPlainSummary } = require('./file-explainer')
const { describeSoftwarePurpose } = require('./software-purpose')
const { validateSearchDeletion } = require('./local-search')
const { readFileSignature } = require('./file-signature')
const { readFolderOverview } = require('./folder-overview')

const EXPLANATION_VERSION = 4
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

const PRESERVE_KINDS = new Set(['system-data', 'security-data', 'account-data', 'chat-data',
  'cloud-data', 'game-save', 'software-config', 'software-plugin', 'development-dependency',
  'database', 'program-resource', 'executable', 'unknown'])

function createFileInspector({ trashItem, exclusions = async () => [], now = Date.now } = {}) {
  const records = new Map()
  async function inspect(input, ownerId) {
    const raw = typeof input === 'string' ? input.trim().replace(/^"(.*)"$/, '$1') : ''
    if (!raw || !path.isAbsolute(raw) || raw.includes('\0') || /^\\\\/.test(raw)) {
      throw new Error('请粘贴本机文件或文件夹的完整路径。')
    }
    const target = path.resolve(raw)
    let stat
    try { stat = await fs.lstat(target) } catch { throw new Error('找不到这个位置，或没有读取权限，请检查路径。') }
    const type = stat.isDirectory() ? 'folder' : 'file'
    const explanation = explainFile({ path: target, name: path.basename(target), type })
    const signature = await readFileSignature(target, { role: explanation.kind, expectedStat: stat })
    if (signature.status === 'changed') throw new Error('文件在检查期间发生变化，请重新查看。')
    const description = layeredDescription(explanation, signature)
    const folderOverview = type === 'folder' ? await readFolderOverview(target, { role: explanation.kind, expectedStat: stat }) : null
    if (folderOverview?.types.length && explanation.kind === 'unknown' && !explanation.localTranslation) description.what = `这个文件夹当前层主要包含${folderOverview.types.slice(0, 3).map(t => t.label).join('、')}，具体用途和所属软件还需要结合来源确认。`
    const extension = path.extname(target).toLowerCase()
    const isProgram = stat.isFile() && extension === '.exe' && (!signature.formatKind || signature.formatKind === 'executable')
    const purpose = isProgram ? describeSoftwarePurpose({ name: path.basename(target, '.exe'), executablePath: target }) : null
    const protectedPath = /[\\/](windows|program files(?: \(x86\))?|programdata|appdata|\$recycle.bin|system volume information)([\\/]|$)/i.test(target)
    const risk = type === 'folder' || explanation.preserve || protectedPath || stat.isSymbolicLink() || PRESERVE_KINDS.has(explanation.kind) || PRESERVE_KINDS.has(signature.formatKind) ? 'forbidden' : 'caution'
    const summary = purpose?.purposeConfidence > 0 ? purpose.purposeSummary : buildPlainSummary(explanation, risk)
    const item = {
      id: randomUUID(), path: target, name: path.basename(target), kind: type,
      bytes: stat.isFile() ? stat.size : null, mtimeMs: stat.mtimeMs, ctimeMs: stat.ctimeMs,
      explanationVersion: EXPLANATION_VERSION, roleKind: description.roleKind,
      domain: explanation.domain, localTranslation: explanation.localTranslation,
      folderOverview,
      owner: explanation.owner || (purpose?.purposeConfidence > 0 ? path.basename(target, '.exe') : '未确定'),
      formatKind: signature.formatKind, formatLabel: signature.formatLabel, signatureStatus: signature.status,
      risk, what: purpose?.purposeConfidence > 0 ? purpose.purposeSummary : description.what,
      impact: isProgram ? '移除程序可能导致软件无法运行，建议使用软件卸载入口。' : description.impact,
      plainSummary: purpose?.purposeConfidence > 0 ? purpose.purposeSummary : signature.status === 'verified' ? description.what : summary,
      evidence: [...(explanation.evidence || []), ...signature.evidence, ...(folderOverview?.summary ? [folderOverview.summary] : [])],
      label: stat.isSymbolicLink() ? '链接或目录联接' : purpose?.purposeLabel || (type === 'folder' ? '文件夹' : extension || '无扩展名文件'),
      recommendation: risk === 'forbidden' ? '建议保留' : '确认需要后再处理',
      canDelete: stat.isFile() && risk !== 'forbidden' && !['.lnk', '.url', '.dll', '.sys'].includes(extension),
      sizeNote: type === 'folder' ? '未递归统计大小，可在空间去向中查看占用。' : ''
    }
    if (item.canDelete) {
      try { await validateSearchDeletion(item, await exclusions()) } catch { item.canDelete = false }
    }
    for (const [id, record] of records) {
      if (record.expires <= now() || record.ownerId === ownerId) records.delete(id)
    }
    if (records.size >= 100) records.delete(records.keys().next().value)
    records.set(item.id, { item, stat, ownerId, expires: now() + 10 * 60 * 1000 })
    return item
  }
  async function trash(id, ownerId) {
    const record = records.get(id)
    if (!record || record.ownerId !== ownerId || record.expires <= now()) throw new Error('这份分析已失效，请重新查看文件。')
    records.delete(id)
    const current = await fs.lstat(record.item.path)
    if (['size', 'mtimeMs', 'ctimeMs', 'ino', 'dev'].some(key => current[key] !== record.stat[key])) throw new Error('文件在分析后发生变化，请重新查看。')
    const target = await validateSearchDeletion(record.item, await exclusions())
    if (!trashItem) throw new Error('回收站接口不可用。')
    await trashItem(target)
    return { success: true }
  }
  function inspectionSnapshot(id, ownerId) {
    const record = records.get(id)
    if (!record || record.ownerId !== ownerId || record.expires <= now()) throw new Error('这份分析已失效，请重新查看文件。')
    return { ...record.item }
  }
  return { inspect, trash, inspectionSnapshot }
}

module.exports = { createFileInspector, EXPLANATION_VERSION }
