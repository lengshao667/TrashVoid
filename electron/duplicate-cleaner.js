const { hashFileSnapshot, validateFileSnapshot } = require('./file-operation-guard')

async function trashDuplicateGroup(group, keepPath, trashItem, { exclusions = [], signal } = {}) {
  if (!group?.files?.includes(keepPath) || !/^[a-f0-9]{64}$/i.test(group.hash || '')) throw new Error('重复文件结果已失效，请重新查找。')
  const copies = group.files.map(target => group.copies?.find(copy => copy.path === target))
  if (copies.some(copy => !copy)) throw new Error('副本信息不完整，请重新查找。')
  const keeper = copies.find(copy => copy.path === keepPath), others = copies.filter(copy => copy.path !== keepPath)
  if (!others.length || others.some(copy => copy.canDelete !== true)) throw new Error('包含已保护或无法核实的副本，请重新检查。')

  // Finish every hash comparison before the first move, including the retained copy.
  const snapshots = new Map()
  for (const copy of [keeper, ...others]) {
    const checked = await hashFileSnapshot(copy, exclusions, { signal })
    if (checked.hash !== group.hash) throw new Error('副本内容已经变化，请重新查找重复文件。')
    snapshots.set(copy.path, { ...copy, fileIdentity: checked.fileIdentity })
  }
  const results = []
  for (const copy of others) {
    try {
      if (signal?.aborted) throw new Error('已停止副本处理。')
      await validateFileSnapshot(snapshots.get(keepPath), exclusions)
      const { target } = await validateFileSnapshot(snapshots.get(copy.path), exclusions)
      await trashItem(target)
      results.push({ path: target, status: 'trashed', bytes: copy.bytes })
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
