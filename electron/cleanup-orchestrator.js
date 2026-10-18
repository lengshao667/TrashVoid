const { reviewCleanupCandidates, partitionCleanupCandidates } = require('./cleanup-semantic-guard')

async function trashReviewedItems(items, deps, { allowCaution = false, onProgress, shouldContinue, exclusions = [] } = {}) {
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
  const result = await deps.trashSafeItems(allowedItems, deps.trashItem, progress => {
    onProgress?.({ ...progress, total: items.length })
  }, {
    allowCaution,
    shouldContinue,
    exclusions,
    runningProcessNames: await deps.listRunningProcessNames(),
    runningServiceNames: await deps.listRunningServiceNames(allowedItems.flatMap(item => item.serviceNames || []))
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
    status: result.cancelled ? 'cancelled' : (result.failed || reviewResults.length) ? (result.count ? 'partial' : 'needs-review') : 'done'
  }
}

module.exports = { trashReviewedItems }
