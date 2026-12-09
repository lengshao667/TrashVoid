const { randomUUID } = require('node:crypto')
const { fileActionPolicy } = require('./file-action-policy')
const { fileListRow } = require('./file-list-row')

function canOfferLargeDeletion(item, apps, exclusions) {
  return fileActionPolicy(item, { apps, exclusions }).canDelete
}

function createLargeFileManager({ findLargeFiles, getScanSnapshot = () => null, listRegisteredApps, listExclusions, validateDeletion, trashItem, checkExists = null, onMissing = null, onChanged = async () => {}, now = Date.now }) {
  const plans = new Map()
  async function filterExisting(items) {
    if (!checkExists || !items.length) return items
    const kept = new Array(items.length), missing = []
    let cursor = 0
    const workers = Math.min(16, items.length)
    await Promise.all(Array.from({ length: workers }, async () => {
      while (cursor < items.length) {
        const i = cursor++
        const item = items[i]
        const alive = item?.path ? await checkExists(item.path) : true
        if (alive) kept[i] = item
        else missing.push(item.path)
      }
    }))
    if (missing.length) {
      try { onMissing?.(missing) } catch {}
      return kept.filter(Boolean)
    }
    return items
  }
  async function currentContext() {
    try {
      const [apps, exclusions] = await Promise.all([listRegisteredApps(), listExclusions()])
      const context = await require('./file-action-context').canonicalActionContext({ apps, exclusions })
      return [context.apps, context.exclusions]
    }
    catch { return [null, null] }
  }
  async function find(drive, ownerId, { signal, refresh = false, roots } = {}) {
    for (const [token, plan] of plans) if (plan.ownerId === ownerId || plan.expires < now()) { Promise.resolve(plan.dispose?.()).catch(() => {}); plans.delete(token) }
    const wholeDriveOnly = !roots || (roots.length === 1 && String(roots[0] || '').trim().toLowerCase() === String(drive || '').trim().toLowerCase() + '\\')
    const snapshot = refresh || !wholeDriveOnly ? null : getScanSnapshot(drive, ownerId)
    const [result, [apps, exclusions]] = await Promise.all([snapshot || findLargeFiles(drive, { signal, roots, lazyRecognition: true }), currentContext()])
    let kept = false
    try {
    if (signal?.aborted) throw new Error('扫描已停止。')
    const liveRaw = await filterExisting(result.items)
    if (signal?.aborted) throw new Error('扫描已停止。')
    const items = liveRaw.map(item => fileListRow(item, { apps, exclusions }))
    const token = randomUUID()
    plans.set(token, { ownerId, drive, scopes: roots || [], scannedAt: result.scannedAt || new Date(now()).toISOString(), partial: result.partial,
      total: result.total ?? result.items.length, reportItems: result.items, items, loadPage: result.loadPage, dispose: result.dispose, expires: now() + 10 * 60 * 1000 })
    kept = true
    const { loadPage, dispose, ...publicResult } = result
    return { ...publicResult, token, warning: apps && exclusions ? '' : '暂时无法核对已安装应用或忽略目录，清理入口不可用。',
      items: items.map(({ mtimeMs, fileIdentity, ...item }) => item) }
    } finally { if (!kept) await result.dispose?.() }
  }
  async function page(token, offset, ownerId) {
    const plan = plans.get(token)
    if (!plan || plan.ownerId !== ownerId || plan.expires < now() || !plan.loadPage) throw Error('大文件结果已失效，请重新扫描。')
    const loaded = await plan.loadPage(Math.max(0, Number.isSafeInteger(offset) ? offset : 0), 50)
    const [apps, exclusions] = await currentContext()
    if (plans.get(token) !== plan || plan.expires < now()) throw Error('大文件结果已失效，请重新扫描。')
    const liveRaw = await filterExisting(loaded.items)
    if (plans.get(token) !== plan || plan.expires < now()) throw Error('大文件结果已失效，请重新扫描。')
    plan.items = liveRaw.map(item => fileListRow(item, { apps, exclusions }))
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
    const checked = await validateDeletion({ ...item, kind: 'file' }, exclusions, apps, { details: true })
    if (!checked?.target || !checked.fileIdentity) throw new Error('无法确认文件身份，请重新扫描。')
    await trashItem(checked.target, checked.fileIdentity)
    try { await onChanged() } catch {}
    return { success: true }
  }
  function releaseOwner(ownerId) { for (const [token, plan] of plans) if (plan.ownerId === ownerId) { Promise.resolve(plan.dispose?.()).catch(() => {}); plans.delete(token) } }
  function expire() { for (const [token, plan] of plans) if (plan.expires < now()) { Promise.resolve(plan.dispose?.()).catch(() => {}); plans.delete(token) } }
  function completed(ownerId, drive) {
    const entry = [...plans].find(([, plan]) => plan.ownerId === ownerId && String(plan.drive).toUpperCase() === String(drive).toUpperCase() && plan.expires >= now())
    if (!entry) return null
    const [token, plan] = entry
    return { ...plan, loadPage: plan.loadPage || (async () => ({ total: plan.total, items: plan.reportItems })),
      assertCurrent: () => { if (plans.get(token) !== plan || plan.expires < now()) throw Error('大文件结果已失效，未生成报告。') } }
  }
  return { find, page, trash, releaseOwner, expire, completed, clear: async () => {
    const previous = [...plans.values()]; plans.clear()
    const results = await Promise.allSettled(previous.map(plan => Promise.resolve().then(() => plan.dispose?.())))
    const failure = results.find(result => result.status === 'rejected')
    if (failure) throw failure.reason
  } }
}

module.exports = { canOfferLargeDeletion, createLargeFileManager }
