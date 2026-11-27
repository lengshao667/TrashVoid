const { hashFileSnapshot, validateFileSnapshot, prepareIgnoredExclusions } = require('./file-operation-guard')
const path = require('node:path')
const { fileActionPolicy } = require('./file-action-policy')

async function trashDuplicateGroup(group, keepPath, trashItem, { exclusions = [], apps, signal, deletePaths = null } = {}) {
  if (!group?.files?.includes(keepPath) || !/^[a-f0-9]{64}$/i.test(group.hash || '')) throw new Error('重复文件结果已失效，请重新查找。')
  const copies = group.files.map(target => group.copies?.find(copy => copy.path === target))
  if (copies.some(copy => !copy)) throw new Error('副本信息不完整，请重新查找。')
  const selectedTargets = Array.isArray(deletePaths) ? new Set(deletePaths.filter(value => typeof value === 'string' && value.length > 0)) : null
  if (selectedTargets && (!selectedTargets.size || selectedTargets.has(keepPath))) throw new Error('请选择除保留文件以外的副本。')
  const keeper = copies.find(copy => copy.path === keepPath)
  const others = selectedTargets ? copies.filter(copy => selectedTargets.has(copy.path)) : copies.filter(copy => copy.path !== keepPath)
  if (!others.length || (selectedTargets && others.length !== selectedTargets.size) || others.some(copy => copy.canDelete !== true)) throw new Error('包含已保护或无法核实的副本，请重新检查。')

  // Finish every hash comparison before the first move, including the retained copy.
  const snapshots = new Map()
  const context = await require('./file-action-context').canonicalActionContext({ apps, exclusions }), entries = new Set(), identities = new Set()
  if (Array.isArray(context.exclusions)) context.exclusions = prepareIgnoredExclusions(context.exclusions)
  for (const copy of [keeper, ...others]) {
    const fresh = await validateFileSnapshot(copy, context.exclusions)
    if (fresh.links > 1) throw new Error('这些文件共享同一份数据，不能按独立副本清理。请重新扫描。')
    if (copy !== keeper && apps !== undefined && !fileActionPolicy({ ...copy, path: fresh.target }, context).canDelete) throw new Error('包含已保护的副本，请重新检查。')
    const checked = await hashFileSnapshot({ ...copy, path: fresh.target }, context.exclusions, { signal })
    if (checked.links > 1) throw new Error('这些文件共享同一份数据，不能按独立副本清理。请重新扫描。')
    if (checked.hash !== group.hash) throw new Error('副本内容已经变化，请重新查找重复文件。')
    const key = path.resolve(checked.target).toLowerCase()
    const identity = checked.fileIdentity.ino !== '0' ? `${checked.fileIdentity.dev}:${checked.fileIdentity.ino}` : key
    if (entries.has(key) || identities.has(identity)) throw new Error('这些位置指向同一份文件，不能按重复副本清理。请重新扫描。')
    entries.add(key)
    identities.add(identity)
    if (copy !== keeper && apps !== undefined && !fileActionPolicy({ ...copy, path: checked.target }, context).canDelete) throw new Error('包含已保护的副本，请重新检查。')
    snapshots.set(copy.path, { ...copy, path: checked.target, fileIdentity: checked.fileIdentity })
  }
  const results = []
  for (const copy of others) {
    try {
      if (signal?.aborted) throw new Error('已停止副本处理。')
      const keeperState = await validateFileSnapshot(snapshots.get(keepPath), context.exclusions)
      const { target, links, fileIdentity } = await validateFileSnapshot(snapshots.get(copy.path), context.exclusions)
      if (keeperState.links > 1 || links > 1) throw new Error('这些文件共享同一份数据，请重新扫描。')
      if (apps !== undefined && !fileActionPolicy({ ...copy, path: target }, context).canDelete) throw new Error('副本位置仍被应用使用，请重新检查。')
      await trashItem(target, fileIdentity)
      results.push({ path: copy.path, status: 'trashed', bytes: copy.bytes })
    } catch (error) {
      results.push({ path: copy.path, status: 'failed', bytes: 0, message: error.message })
      break
    }
  }
  const moved = new Set(results.filter(item => item.status === 'trashed').map(item => item.path))
  return { results, count: moved.size, bytes: results.reduce((sum, item) => sum + item.bytes, 0),
    failed: others.length - moved.size, remainingFiles: group.files.filter(target => !moved.has(target)), status: moved.size === others.length ? 'done' : 'partial' }
}
module.exports = { trashDuplicateGroup }
