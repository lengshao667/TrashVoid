const { reviewCleanupCandidates, partitionCleanupCandidates } = require('./cleanup-semantic-guard')

async function trashReviewedItems(items, deps, { allowCaution = false, onProgress, shouldContinue } = {}) {
  const review = await reviewCleanupCandidates(items, { lstat: deps.lstat })
  const { allowedItems, reviewResults } = partitionCleanupCandidates(items, review)
  const result = await deps.trashSafeItems(allowedItems, deps.trashItem, progress => {
    onProgress?.({ ...progress, total: items.length })
  }, {
    allowCaution,
    shouldContinue,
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
