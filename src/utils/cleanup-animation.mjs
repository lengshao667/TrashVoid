// Processed/failed items also advance the progress bar. Only confirmed moves feed
// the mascot; repeated progress notifications must not create extra meals.
export function createCleanupAnimationCounter() {
  const seen = new Map()
  let total = 0
  const positive = value => Number.isFinite(Number(value)) ? Math.max(0, Math.floor(Number(value))) : 0
  return {
    reset() { seen.clear(); total = 0; return total },
    record(result) {
      const id = result?.itemId ?? result?.id
      if (id == null || !['trashed', 'partial'].includes(result?.status)) return total
      const count = positive(result.count), previous = seen.get(id) || 0
      if (count > previous) { total += count - previous; seen.set(id, count) }
      return total
    },
    reconcile(count) { total = Math.max(total, positive(count)); return total }
  }
}
