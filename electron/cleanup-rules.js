const path = require('node:path')

const winPath = path.win32

function normalize(targetPath) {
  return winPath.normalize(targetPath).replace(/[\\/]$/, '').toLowerCase()
}

function isSameOrInside(targetPath, rootPath) {
  const target = normalize(targetPath)
  const root = normalize(rootPath)
  return target === root || target.startsWith(`${root}\\`)
}

function classifyPath(targetPath, { protectedRoots = [], safeRoots = [] } = {}) {
  if (protectedRoots.some((root) => isSameOrInside(targetPath, root))) return 'forbidden'
  if (safeRoots.some((root) => isSameOrInside(targetPath, root))) return 'safe'
  return 'caution'
}

function buildCleanupGroups(measurements) {
  const groups = [
    { key: 'safe', title: '放心删', summary: '规则明确，低风险', expanded: true, items: [] },
    { key: 'caution', title: '看清楚再删', summary: '可能有用，先想一下', expanded: false, items: [] },
    { key: 'forbidden', title: '绝对不能删', summary: '认识一下，但只能看不能动', expanded: true, items: [] }
  ]

  for (const measurement of measurements) {
    const group = groups.find((candidate) => candidate.key === measurement.risk)
    if (!group) continue

    group.items.push({
      id: `scan-${measurement.id}`,
      name: measurement.name,
      path: measurement.root,
      sizeGb: measurement.sizeGb,
      bytes: measurement.bytes,
      type: measurement.type,
      itemKind: measurement.itemKind || 'directory',
      what: measurement.what,
      result: measurement.result,
      risk: measurement.risk,
      partial: measurement.partial
    })
  }

  return groups
}

module.exports = { buildCleanupGroups, classifyPath, isSameOrInside }
