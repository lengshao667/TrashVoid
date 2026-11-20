const fs = require('node:fs/promises')
const path = require('node:path')
const { randomUUID } = require('node:crypto')
const { buildPlainSummary } = require('./file-explainer')
const { plainFileCopy } = require('./plain-file-copy')
const { describeSoftwarePurpose } = require('./software-purpose')
const { validateSearchDeletion } = require('./local-search')
const { inspectRecognition } = require('./recognition-engine')
const { fileActionPolicy } = require('./file-action-policy')
const { measureFolderSize: scanFolderSize } = require('./folder-size')
const { fileIdentity } = require('./file-operation-guard')

const EXPLANATION_VERSION = 12

function createFileInspector({ trashItem, exclusions = async () => [], listRegisteredApps = async () => [], prepareRecognition = async () => {},
  recognize = inspectRecognition, storageRoots = () => [], inspectionTimeoutMs = 15000, now = Date.now } = {}) {
  const records = new Map()
  const folderScans = new Map()
  const inspections = new Map()
  const reads = new Map()
  function cancelInspection(ownerId, requestId) {
    const current = inspections.get(ownerId)
    if (!current || requestId && current.id !== requestId) return false
    current.controller.abort(Object.assign(Error('已取消识别。'), { code: 'ABORT_ERR' }))
    return true
  }
  async function inspect(input, ownerId, requestId = randomUUID()) {
    if (typeof requestId !== 'string' || !/^[a-z0-9-]{1,80}$/i.test(requestId)) throw Error('识别请求无效。')
    cancelInspection(ownerId)
    const controller = new AbortController(), signal = controller.signal
    const session = { id: requestId, controller }
    inspections.set(ownerId, session)
    let abort
    const stopped = new Promise((_, reject) => {
      abort = () => reject(signal.reason)
      signal.addEventListener('abort', abort, { once: true })
    })
    const timer = setTimeout(() => controller.abort(Object.assign(Error('识别超时，已停止。请稍后重试。'), { code: 'ETIMEDOUT' })), inspectionTimeoutMs)
    try { return await Promise.race([inspectCurrent(input, ownerId, signal), stopped]) }
    finally {
      clearTimeout(timer); signal.removeEventListener('abort', abort)
      if (inspections.get(ownerId) === session) inspections.delete(ownerId)
    }
  }
  async function currentContext() {
    try {
      const [apps, ignored] = await Promise.all([listRegisteredApps(), exclusions()])
      return await require('./file-action-context').canonicalActionContext({ apps, exclusions: ignored })
    }
    catch { return { apps: null, exclusions: null } }
  }
  async function inspectCurrent(input, ownerId, signal) {
    const raw = typeof input === 'string' ? input.trim().replace(/^"(.*)"$/, '$1') : ''
    if (!raw || !path.isAbsolute(raw) || raw.includes('\0') || /^\\\\/.test(raw)) {
      throw new Error('请粘贴本机文件或文件夹的完整路径。')
    }
    let target = path.resolve(raw)
    let stat, exactStat
    try { exactStat = await fs.lstat(target, { bigint: true }); stat = await fs.lstat(target) }
    catch { throw new Error('找不到这个位置，或没有读取权限，请检查路径。') }
    signal.throwIfAborted()
    const installedSoftware = await prepareRecognition()
    signal.throwIfAborted()
    const reading = Promise.resolve(recognize(target, { expectedStat: stat, includeFolderBytes: stat.isDirectory(), installedSoftware, storageRoots: storageRoots(), signal }))
    reads.set(reading, ownerId)
    let recognized
    try { recognized = await reading } finally { reads.delete(reading) }
    signal.throwIfAborted()
    const resolved = recognized.target || target
    if (resolved !== target) {
      // Recognition may resolve a shortcut or link; the record has to describe the
      // file that will actually be deleted, or the later identity check reports a
      // change that never happened.
      target = resolved
      try { stat = await fs.lstat(target) } catch { stat = await fs.lstat(target).catch(() => stat) }
    }
    const { type, explanation, signature, folderOverview } = recognized
    const extension = path.extname(target).toLowerCase()
    const isProgram = stat.isFile() && extension === '.exe' && (!signature.formatKind || signature.formatKind === 'executable')
    const purpose = isProgram ? describeSoftwarePurpose({ name: path.basename(target, '.exe'), executablePath: target }) : null
    const context = await currentContext()
    signal.throwIfAborted()
    const decision = fileActionPolicy({ path: target, kind: type, bytes: stat.isFile() ? stat.size : null, mtimeMs: stat.mtimeMs,
      roleKind: explanation.kind, formatKind: signature.formatKind, preserve: explanation.preserve || stat.isSymbolicLink() }, context)
    const risk = decision.canDelete ? 'caution' : 'forbidden'
    const summary = buildPlainSummary(explanation, risk)
    const item = {
      id: randomUUID(), path: target, name: path.basename(target), kind: type,
      bytes: stat.isFile() ? stat.size : null,
      folderBytes: type === 'folder' && ['complete', 'partial'].includes(folderOverview?.status) ? folderOverview.bytes : null,
      folderBytesPartial: folderOverview?.partial === true,
      mtimeMs: stat.mtimeMs, ctimeMs: stat.ctimeMs,
      fileIdentity: fileIdentity(exactStat),
      explanationVersion: EXPLANATION_VERSION, roleKind: explanation.kind,
      productIdentity: explanation.productIdentity, recycleIdentity: explanation.recycleIdentity,
      identityConflict: explanation.identityConflict === true,
      formatConflict: explanation.formatConflict === true,
      domain: explanation.domain, localTranslation: explanation.localTranslation,
      folderOverview,
      owner: explanation.owner || (purpose?.purposeConfidence > 0 ? path.basename(target, '.exe') : '未确定'),
      formatKind: signature.formatKind, formatLabel: signature.formatLabel, signatureStatus: signature.status,
      risk, what: explanation.what, source: explanation.source,
      impact: explanation.result,
      plainSummary: signature.status === 'verified' ? explanation.what : summary,
      evidence: [...(explanation.evidence || []), ...signature.evidence, ...(folderOverview?.summary ? [folderOverview.summary] : [])],
      label: stat.isSymbolicLink() ? '链接或目录联接' : purpose?.purposeLabel || (type === 'folder' ? '文件夹' : extension || '无扩展名文件'),
      recommendation: risk === 'forbidden' ? '建议保留' : '确认需要后再处理',
      canDelete: decision.canDelete, actionReason: decision.reason, contentKind: decision.contentKind,
      sizeNote: type === 'folder' ? '可按需递归统计完整大小：只读文件属性，不读取内容、不跟随链接；无法读取的项目会标为部分统计。' : ''
    }
    let validationStatus = 'blocked-by-policy'
    if (item.canDelete) {
      try { await validateSearchDeletion(item, context.exclusions, context.apps); validationStatus = 'passed' }
      catch (error) { item.canDelete = false; item.actionReason = error.message; item.risk = 'forbidden'; item.recommendation = '建议保留'; validationStatus = 'failed' }
    }
    item.recognitionTrace = { ...recognized.recognitionTrace, action: { canDelete: item.canDelete, validationStatus } }
    // Consequence and advice settle after the delete decision, so the dialog never says
    // "可以清" for a file the policy just blocked.
    const copy = plainFileCopy({ ...item, result: explanation.result })
    item.impact = copy.impact
    item.advice = copy.advice
    signal.throwIfAborted()
    for (const [id, record] of records) {
      if (record.expires <= now() || record.ownerId === ownerId) {
        folderScans.get(id)?.controller.abort()
        records.delete(id)
      }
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
    const context = await currentContext()
    const checked = await validateSearchDeletion(record.item, context.exclusions, context.apps, { details: true })
    if (!trashItem) throw new Error('回收站接口不可用。')
    await trashItem(checked.target, checked.fileIdentity)
    return { success: true }
  }
  async function measureFolderSize(id, ownerId, onProgress) {
    const record = records.get(id)
    if (!record || record.ownerId !== ownerId || record.expires <= now()) throw new Error('这份分析已失效，请重新查看文件。')
    if (record.item.kind !== 'folder') throw new Error('只有文件夹可以进行完整大小统计。')
    if (folderScans.has(id)) throw new Error('这个文件夹正在统计中。')
    const session = { ownerId, controller: new AbortController() }
    folderScans.set(id, session)
    try {
      const result = await scanFolderSize(record.item.path, { signal: session.controller.signal, onProgress })
      if (records.get(id) === record) Object.assign(record.item, {
        fullFolderBytes: result.bytes, fullFolderPartial: result.partial,
        fullFolderCancelled: result.cancelled, fullFolderUnreadableCount: result.unreadableCount
      })
      return result
    } finally {
      if (folderScans.get(id) === session) folderScans.delete(id)
    }
  }
  function cancelFolderSize(id, ownerId) {
    const session = folderScans.get(id)
    if (!session || session.ownerId !== ownerId) return false
    session.controller.abort()
    return true
  }
  function inspectionSnapshot(id, ownerId) {
    const record = records.get(id)
    if (!record || record.ownerId !== ownerId || record.expires <= now()) throw new Error('这份分析已失效，请重新查看文件。')
    return { ...record.item }
  }
  function releaseOwner(ownerId) {
    cancelInspection(ownerId)
    for (const [id, session] of folderScans) if (session.ownerId === ownerId) { session.controller.abort(); folderScans.delete(id) }
    for (const [id, record] of records) if (record.ownerId === ownerId) records.delete(id)
    return Promise.allSettled([...reads].filter(([, owner]) => owner === ownerId).map(([reading]) => reading))
  }
  async function dispose() {
    const owners = new Set([...inspections.keys(), ...reads.values(), ...[...records.values()].map(record => record.ownerId)])
    await Promise.all([...owners].map(releaseOwner))
  }
  return { inspect, cancelInspection, trash, inspectionSnapshot, measureFolderSize, cancelFolderSize, releaseOwner, dispose }
}

module.exports = { createFileInspector, EXPLANATION_VERSION }
