import { purposeText, commonHandling } from './core-explanation.mjs'

export function itemBytes(item) {
  return Math.max(0, Number(item.bytes) || Number(item.sizeGb || 0) * 1024 ** 3)
}

export function summarizeCleanup(groups) {
  const buckets = new Map()
  for (const group of groups || []) {
    for (const item of group.items || []) {
      const risk = item.risk || group.key
      const key = JSON.stringify([risk, item.ruleId || item.explanationKind || item.id,
        item.ruleId ? '' : item.what || ''])
      if (!buckets.has(key)) buckets.set(key, {
        key, risk, name: item.ruleLabel || item.name || '未命名项目',
        summary: purposeText(item),
        items: [], bytes: 0
      })
      const bucket = buckets.get(key)
      bucket.items.push(item)
      bucket.bytes += itemBytes(item)
    }
  }
  return [...buckets.values()].map(bucket => ({ ...bucket, handling: commonHandling(bucket.items) })).sort((a, b) => b.bytes - a.bytes)
}

export function spaceItems(categories) {
  return (categories || []).flatMap(category => (category.files || []).map(item => ({
    ...item, category: category.key, categoryName: category.name,
    bytes: itemBytes(item), summary: purposeText(item)
  }))).sort((a, b) => b.bytes - a.bytes)
}

export function formatBytes(bytes) {
  if (bytes == null) return '大小未知'
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  let value = Math.max(0, Number(bytes) || 0), index = 0
  while (value >= 1024 && index < units.length - 1) { value /= 1024; index++ }
  return `${value.toFixed(index ? 1 : 0)} ${units[index]}`
}
