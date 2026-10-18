const path = require('node:path')
const { randomUUID } = require('node:crypto')
const { inspectPlainPath, fileIdentity } = require('./file-operation-guard')
const { fileActionPolicy } = require('./file-action-policy')
const { buildSpaceAdvice, publicSpaceAdvice } = require('./space-advisor')

function createAdviceRestorer({ preferences, manifests, loadApps, loadContext, enrich = async rows => rows,
  inspect = inspectPlainPath, isBusy = () => false, now = Date.now }) {
  const restoring = new Set()
  return async function restore(key, token, ownerId) {
    if (typeof key !== 'string' || !/^[a-f0-9]{64}$/.test(key)) throw Error('保留记录无效。')
    if (restoring.has(key) || isBusy(key)) throw Error('这个项目正在处理中，请稍后再恢复推荐。')
    const manifest = token ? manifests.get(token) : null
    if (manifest && manifest.ownerId !== ownerId) throw Error('建议来自其他页面，未恢复推荐。')
    restoring.add(key)
    try {
      const saved = token ? await preferences.list() : []
      const existing = manifest?.items.find(item => item.preferenceKey === key)
      const record = saved.find(item => item.key === key) || (existing ? { ...existing, key } : null)
      const records = await preferences.restore(key)
      for (const state of manifests.values()) for (const item of state.items) if (item.preferenceKey === key) item.kept = false
      // Older callers still receive the kept-record array; only a current snapshot can
      // receive newly checked, sender-owned recommendation IDs.
      if (!token) return records
      const reply = (status, message, groups = []) => ({ records, key, status, message, groups })
      const current = () => manifests.get(token) === manifest && manifest?.ownerId === ownerId && manifest.expiresAt > now()
      if (!current() || manifest.preferenceError) return reply('needs-scan', '推荐设置已恢复，但当前统计已过期或不可用。请重新统计后查看。')
      if (!record) return reply('not-recommended', '推荐设置已恢复，当前没有这个项目的可核对记录。')
      if (String(record.path).slice(0, 2).toLowerCase() !== String(manifest.drive).slice(0, 2).toLowerCase()) return reply('other-drive', '推荐设置已恢复。这个项目不在当前磁盘，请到对应磁盘重新统计查看。')
      manifest.items = manifest.items.filter(item => item.preferenceKey !== key)
      let advice
      try {
        const [apps, context] = await Promise.all([loadApps(), loadContext()])
        if (!Array.isArray(apps) || !Array.isArray(context?.apps) || !Array.isArray(context?.exclusions)) throw Error('安装信息或保护清单未能核对。')
        let candidates = [], restoredApps = []
        if (record.itemType === 'file') {
          const { stat } = await inspect(record.path, context.exclusions)
          if (!stat.isFile()) throw Error('这个位置已不再是普通文件。')
          candidates = [{ id: existing?.id || 'restored-' + randomUUID(), path: record.path, name: path.basename(record.path),
            bytes: stat.size, mtimeMs: stat.mtimeMs, fileIdentity: fileIdentity(stat) }]
        } else {
          restoredApps = apps.filter(item => buildSpaceAdvice({ apps: [item], drive: manifest.drive, actionContext: context }).items.some(row => row.preferenceKey === key))
        }
        advice = buildSpaceAdvice({ candidates, apps: record.itemType === 'file' ? apps : restoredApps, drive: manifest.drive, now: now(), actionContext: context, keptItems: records })
        const checked = await enrich(advice.items)
        const byId = new Map(checked.map(item => [item.id, item]))
        for (const group of advice.groups) {
          group.items = group.items.map(item => byId.get(item.id) || item).filter(item => item.preferenceKey === key && !item.kept &&
            (item.itemType !== 'file' || (item.canTrash && fileActionPolicy(item, context).canDelete)))
          group.bytes = group.items.reduce((sum, item) => sum + (item.bytes || 0), 0)
        }
      } catch (error) {
        if (!current()) return reply('needs-scan', '推荐设置已恢复，但统计已经更新。请在当前列表中查看。')
        return reply('not-recommended', error.code === 'ENOENT' ? '推荐设置已恢复，但这个文件已不存在，未加入建议。' : '推荐设置已恢复，但这个项目现在无法读取或需要保护，未加入建议。')
      }
      if (!current()) return reply('needs-scan', '推荐设置已恢复，但统计已经更新。请在当前列表中查看。')
      const groups = publicSpaceAdvice(advice).groups.filter(group => group.items.length)
      const allowed = new Set(groups.flatMap(group => group.items).map(item => item.id))
      const fresh = advice.groups.flatMap(group => group.items).filter(item => allowed.has(item.id))
      manifest.items = manifest.items.filter(item => item.preferenceKey !== key).concat(fresh)
      return fresh.length ? reply('restored', '已恢复推荐，项目已重新出现在清理建议中。', groups)
        : reply('not-recommended', '推荐设置已恢复，但这个项目目前不符合清理建议条件，未加入列表。')
    } finally { restoring.delete(key) }
  }
}
module.exports = { createAdviceRestorer }
