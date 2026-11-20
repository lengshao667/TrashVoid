export function groupCleanupExclusions(items) {
  const groups = new Map()
  for (const item of items) {
    const key = item.groupId ? `group:${item.groupId}` : `path:${item.path}`
    if (!groups.has(key)) groups.set(key, { ...item, count: 0 })
    groups.get(key).count++
  }
  return [...groups.values()]
}
