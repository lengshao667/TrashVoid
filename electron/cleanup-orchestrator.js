const { reviewCleanupCandidates, partitionCleanupCandidates } = require('./cleanup-semantic-guard')
const path = require('node:path')
const { skippedEntry } = require('./cleanup-skips')
const { recycleCacheDirectories, wholeCacheRule } = require('./cache-directory-recycle')

async function deferCleanupIndexUpdate(index, action, { background = false } = {}) {
  const paths = []
  try { return await action(moved => { for (const target of moved) paths.push(target) }) }
  finally { if (paths.length) { try { if (background) index.scheduleMissing(paths); else await index.forgetMissingMany(paths) } catch {} } }
}

async function trashReviewedItems(items, deps, { allowCaution = false, onProgress, shouldContinue, exclusions = [], deleteMode = 'recycle' } = {}) {
  const direct = deleteMode === 'direct'
  if (direct && typeof deps.deleteItem !== 'function') throw new Error('永久删除组件没有加载成功，请重新打开 TrashVoid。')
  const total = items.length
  const runningProcessNames = items.some(item => item.requiresSoftwareClosed) ? await deps.listRunningProcessNames() : undefined
  const directories = !direct && deps.recycleDirectory && items.some(wholeCacheRule)
    ? await recycleCacheDirectories(items, { allowCaution, exclusions, runningProcessNames,
      shouldContinue: shouldContinue || (() => true), recycleDirectory: deps.recycleDirectory }) : []
  const completed = directories.reduce((sum, dir) => sum + dir.count, 0)
  const moved = directories.map(dir => ({ status: 'trashed', path: dir.path, name: path.basename(dir.path), count: dir.count,
    bytes: dir.bytes, trashedPaths: [dir.path] }))
  if (completed) {
    const roots = new Set(directories.map(dir => dir.path.toLowerCase()))
    items = items.filter(item => !roots.has(item.ruleRoot?.toLowerCase()))
    try { await deps.afterTrash?.(directories.map(dir => dir.path)) } catch {}
    onProgress?.({ completed, total, name: path.basename(directories.at(-1).path), status: 'trashed' })
  }
  const review = { allowedIds: [], reviewIds: [], reasons: {}, permissionIds: [] }
  for (let offset = 0; offset < items.length; offset += 500) {
    if (shouldContinue && !await shouldContinue()) {
      return { count: completed, bytes: moved.reduce((sum, row) => sum + row.bytes, 0), failed: 0,
        results: moved, skipped: [], status: 'cancelled' }
    }
    const batch = await reviewCleanupCandidates(items.slice(offset, offset + 500), { lstat: deps.lstat })
    review.allowedIds.push(...batch.allowedIds)
    review.reviewIds.push(...batch.reviewIds)
    review.permissionIds.push(...(batch.permissionIds || []))
    Object.assign(review.reasons, batch.reasons)
  }
  const { allowedItems, reviewResults } = partitionCleanupCandidates(items, review)
  const result = await deps.trashSafeItems(allowedItems, direct ? deps.deleteItem : deps.trashItem, progress => {
    onProgress?.({ ...progress, completed: completed + progress.completed, total })
  }, {
    allowCaution,
    deleteMode,
    deleteItem: deps.deleteItem,
    shouldContinue,
    exclusions,
    runningProcessNames,
    runningServiceNames: allowedItems.some(item => item.requiresServicesStopped)
      ? await deps.listRunningServiceNames(allowedItems.flatMap(item => item.serviceNames || [])) : undefined,
    afterTrash: deps.afterTrash,
    recycleBatch: deps.recycleBatch
  })
  for (let index = 0; index < reviewResults.length; index += 1) {
    const row = reviewResults[index]
    onProgress?.({
      completed: completed + result.results.length + index + 1,
      total,
      itemId: row.id,
      name: row.name,
      status: row.status,
      count: 0,
      bytes: 0
    })
  }
  const permissionSkips = reviewResults.filter(item => item.status === 'skipped')
  const reviewFailures = reviewResults.length - permissionSkips.length
  return {
    count: completed + result.count,
    bytes: moved.reduce((sum, row) => sum + row.bytes, result.bytes),
    failed: result.failed + reviewFailures,
    results: [...moved, ...result.results, ...reviewResults],
    skipped: [...(Array.isArray(result.skipped) ? result.skipped : []), ...permissionSkips.map(item => skippedEntry(item.path, item.reason))],
    status: result.cancelled ? 'cancelled' : (result.failed || reviewFailures) ? (completed || result.count ? 'partial' : 'needs-review') : 'done'
  }
}

module.exports = { trashReviewedItems, deferCleanupIndexUpdate }
