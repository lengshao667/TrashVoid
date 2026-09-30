const riskRank = risk => risk === 'safe' ? 1 : risk === 'caution' ? 2 : 3

export function cleanupCandidates(groups, { quickMode = false } = {}) {
  const candidates = new Map()
  for (const group of groups || []) {
    for (const item of group.items || []) {
      if (typeof item.id !== 'string' || !item.id) continue
      const risk = item.risk || group.key
      const previous = candidates.get(item.id)
      if (!previous || riskRank(risk) >= riskRank(previous.risk)) candidates.set(item.id, { ...item, risk })
    }
  }
  return [...candidates.values()].filter(item => item.risk === 'safe' || (!quickMode && item.risk === 'caution'))
}
