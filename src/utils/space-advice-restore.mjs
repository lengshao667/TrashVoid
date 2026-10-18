export function mergeRestoredAdvice(advice, reply) {
  const groups = (advice?.groups || []).map(group => ({ ...group, items: group.items.filter(item => item.preferenceKey !== reply.key) }))
  for (const incoming of reply.groups || []) {
    if (!['priority', 'confirm'].includes(incoming.key)) continue
    let group = groups.find(item => item.key === incoming.key)
    if (!group) { group = { ...incoming, items: [] }; groups.push(group) }
    for (const item of incoming.items) if (item.preferenceKey === reply.key && !group.items.some(row => row.id === item.id)) group.items.push(item)
  }
  for (const group of groups) {
    group.items.sort((a, b) => (b.bytes || 0) - (a.bytes || 0))
    group.bytes = group.items.reduce((sum, item) => sum + (item.bytes || 0), 0)
  }
  return { ...advice, groups, keptItems: reply.records }
}
