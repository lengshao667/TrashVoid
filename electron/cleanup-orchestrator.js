const { reviewCleanupCandidates, partitionCleanupCandidates } = require('./cleanup-semantic-guard')

async function deferCleanupIndexUpdate(index, action, { background = false } = {}) {
  const paths = []
  try { return await action(moved => { for (const target of moved) paths.push(target) }) }
  finally { if (paths.length) { try { if (background) index.scheduleMissing(paths); else await index.forgetMissingMany(paths) } catch {} } }
}

async function trashReviewedItems(items, deps, { allowCaution = false, onProgress, shouldContinue, exclusions = [], deleteMode = 'recycle' } = {}) {
  const direct = deleteMode === 'direct'
  if (direct && typeof deps.deleteItem !== 'function') throw new Error('永久删除组件没有加载成功，请重新打开 TrashVoid。')
  const review = { allowedIds: [], reviewIds: [], reasons: {} }
  for (let offset = 0; offset < items.length; offset += 500) {
    if (shouldContinue && !await shouldContinue()) {
      return { count: 0, bytes: 0, failed: 0, results: [], status: 'cancelled' }
    }
    const batch = await reviewCleanupCandidates(items.slice(offset, offset + 500), { lstat: deps.lstat })
    review.allowedIds.push(...batch.allowedIds)
    review.reviewIds.push(...batch.reviewIds)
    Object.assign(review.reasons, batch.reasons)
  }
  const { allowedItems, reviewResults } = partitionCleanupCandidates(items, review)
  const result = await deps.trashSafeItems(allowedItems, direct ? deps.deleteItem : deps.trashItem, progress => {
    onProgress?.({ ...progress, total: items.length })
  }, {
    allowCaution: direct ? false : allowCaution,
    deleteMode,
    deleteItem: deps.deleteItem,
    shouldContinue,
    exclusions,
    runningProcessNames: allowedItems.some(item => item.requiresSoftwareClosed) ? await deps.listRunningProcessNames() : undefined,
    runningServiceNames: allowedItems.some(item => item.requiresServicesStopped)
      ? await deps.listRunningServiceNames(allowedItems.flatMap(item => item.serviceNames || [])) : undefined,
    afterTrash: deps.afterTrash
  })
  for (let index = 0; index < reviewResults.length; index += 1) {
    const row = reviewResults[index]
    onProgress?.({
      completed: result.results.length + index + 1,
      total: items.length,
      itemId: row.id,
      name: row.name,
      status: row.status,
      count: 0,
      bytes: 0
    })
  }
  return {
    count: result.count,
    bytes: result.bytes,
    failed: result.failed + reviewResults.length,
    results: [...result.results, ...reviewResults],
    skipped: Array.isArray(result.skipped) ? result.skipped : [],
    status: result.cancelled ? 'cancelled' : (result.failed || reviewResults.length) ? (result.count ? 'partial' : 'needs-review') : 'done'
  }
}

module.exports = { trashReviewedItems, deferCleanupIndexUpdate }
