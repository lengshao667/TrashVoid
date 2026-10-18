const { randomUUID } = require('node:crypto')
const { fileActionPolicy } = require('./file-action-policy')
const { enrichRecognitionRows } = require('./recognition-engine')

function canOfferLargeDeletion(item, apps, exclusions) {
  return fileActionPolicy(item, { apps, exclusions }).canDelete
}

function createLargeFileManager({ findLargeFiles, getScanSnapshot = () => null, listRegisteredApps, listExclusions, validateDeletion, trashItem, onChanged = async () => {}, now = Date.now }) {
  const plans = new Map()
  async function currentContext() {
    try {
      const [apps, exclusions] = await Promise.all([listRegisteredApps(), listExclusions()])
      const context = await require('./file-action-context').canonicalActionContext({ apps, exclusions })
      return [context.apps, context.exclusions]
    }
    catch { return [null, null] }
  }
  async function find(drive, ownerId, { signal, refresh = false } = {}) {
    for (const [token, plan] of plans) if (plan.ownerId === ownerId || plan.expires < now()) { plan.dispose?.(); plans.delete(token) }
    const snapshot = refresh ? null : getScanSnapshot(drive, ownerId)
    const [result, [apps, exclusions]] = await Promise.all([snapshot || findLargeFiles(drive, { signal }), currentContext()])
    let kept = false
    try {
    if (signal?.aborted) throw new Error('扫描已停止。')
    const original = result.items.map(item => ({ ...item, ...fileActionPolicy(item, { apps, exclusions }) }))
    const recognized = await enrichRecognitionRows(original, { signal })
    if (signal?.aborted) throw new Error('扫描已停止。')
    const items = recognized.map((item, index) => {
      const decision = fileActionPolicy(item, { apps, exclusions })
      return { ...item, ...decision, canDelete: original[index].canDelete === true && decision.canDelete }
    })
    const token = randomUUID()
    plans.set(token, { ownerId, items, loadPage: result.loadPage, dispose: result.dispose, expires: now() + 10 * 60 * 1000 })
    kept = true
    const { loadPage, dispose, ...publicResult } = result
    return { ...publicResult, token, warning: apps && exclusions ? '' : '暂时无法核对已安装应用或忽略目录，清理入口不可用。',
      items: items.map(({ mtimeMs, fileIdentity, ...item }) => item) }
    } finally { if (!kept) result.dispose?.() }
  }
  async function page(token, offset, ownerId) {
    const plan = plans.get(token)
    if (!plan || plan.ownerId !== ownerId || plan.expires < now() || !plan.loadPage) throw Error('大文件结果已失效，请重新扫描。')
    const loaded = await plan.loadPage(Math.max(0, Number.isSafeInteger(offset) ? offset : 0), 50)
    const [apps, exclusions] = await currentContext()
    const original = loaded.items.map(item => ({ ...item, ...fileActionPolicy(item, { apps, exclusions }) }))
    const recognized = await enrichRecognitionRows(original)
    if (plans.get(token) !== plan || plan.expires < now()) throw Error('大文件结果已失效，请重新扫描。')
    plan.items = recognized.map((item, index) => ({ ...item, ...fileActionPolicy(item, { apps, exclusions }), canDelete: original[index].canDelete === true && fileActionPolicy(item, { apps, exclusions }).canDelete }))
    return { ...loaded, items: plan.items.map(({ mtimeMs, fileIdentity, ...item }) => item) }
  }
  async function trash(token, itemId, ownerId) {
    const plan = plans.get(token)
    if (!plan || plan.ownerId !== ownerId || plan.expires < now()) throw new Error('大文件结果已过期，请重新扫描。')
    const item = plan.items.find(candidate => candidate.id === itemId)
    if (!item?.canDelete) throw new Error('这个文件不能直接处理，请先核对用途。')
    plan.items = plan.items.filter(candidate => candidate.id !== itemId)
    const [apps, exclusions] = await currentContext()
    if (!canOfferLargeDeletion(item, apps, exclusions)) throw new Error('文件归属已变化，请重新扫描。')
    const target = await validateDeletion({ ...item, kind: 'file' }, exclusions, apps)
    await trashItem(target)
    try { await onChanged() } catch {}
    return { success: true }
  }
  function releaseOwner(ownerId) { for (const [token, plan] of plans) if (plan.ownerId === ownerId) { plan.dispose?.(); plans.delete(token) } }
  function expire() { for (const [token, plan] of plans) if (plan.expires < now()) { plan.dispose?.(); plans.delete(token) } }
  return { find, page, trash, releaseOwner, expire, clear: () => { for (const plan of plans.values()) plan.dispose?.(); plans.clear() } }
}

module.exports = { canOfferLargeDeletion, createLargeFileManager }
