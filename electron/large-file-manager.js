const { randomUUID } = require('node:crypto')
const { fileActionPolicy } = require('./file-action-policy')

function canOfferLargeDeletion(item, apps, exclusions) {
  return fileActionPolicy(item, { apps, exclusions }).canDelete
}

function createLargeFileManager({ findLargeFiles, getScanSnapshot = () => null, listRegisteredApps, listExclusions, validateDeletion, trashItem, onChanged = async () => {}, now = Date.now }) {
  const plans = new Map()
  async function currentContext() {
    try { return await Promise.all([listRegisteredApps(), listExclusions()]) }
    catch { return [null, null] }
  }
  async function find(drive, ownerId, { signal, refresh = false } = {}) {
    for (const [token, plan] of plans) if (plan.ownerId === ownerId || plan.expires < now()) plans.delete(token)
    const snapshot = refresh ? null : getScanSnapshot(drive, ownerId)
    const [result, [apps, exclusions]] = await Promise.all([snapshot || findLargeFiles(drive, { signal }), currentContext()])
    if (signal?.aborted) throw new Error('扫描已停止。')
    const items = result.items.map(item => ({ ...item, ...fileActionPolicy(item, { apps, exclusions }) }))
    const token = randomUUID()
    plans.set(token, { ownerId, items, expires: now() + 10 * 60 * 1000 })
    return { ...result, token, warning: apps && exclusions ? '' : '暂时无法核对已安装应用或忽略目录，清理入口不可用。',
      items: items.map(({ mtimeMs, fileIdentity, ...item }) => item) }
  }
  async function trash(token, itemId, ownerId) {
    const plan = plans.get(token)
    if (!plan || plan.ownerId !== ownerId || plan.expires < now()) throw new Error('大文件结果已过期，请重新扫描。')
    const item = plan.items.find(candidate => candidate.id === itemId)
    if (!item?.canDelete) throw new Error('这个文件不能直接处理，请先核对用途。')
    plan.items = plan.items.filter(candidate => candidate.id !== itemId)
    const [apps, exclusions] = await currentContext()
    if (!canOfferLargeDeletion(item, apps, exclusions)) throw new Error('文件归属已变化，请重新扫描。')
    const target = await validateDeletion({ ...item, kind: 'file' }, exclusions)
    await trashItem(target)
    try { await onChanged() } catch {}
    return { success: true }
  }
  return { find, trash }
}

module.exports = { canOfferLargeDeletion, createLargeFileManager }
