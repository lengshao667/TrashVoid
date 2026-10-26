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
      mtimeMs: measurement.mtimeMs,
      fileIdentity: measurement.fileIdentity,
      type: measurement.type,
      itemKind: measurement.itemKind || 'directory',
      what: measurement.what,
      result: measurement.result,
      plainSummary: measurement.plainSummary,
      explanationKind: measurement.explanationKind,
      explanationSource: measurement.explanationSource,
      explanationConfidence: measurement.explanationConfidence,
      explanationEvidence: measurement.explanationEvidence,
      ruleId: measurement.ruleId,
      ruleRoot: measurement.ruleRoot,
      ruleRevision: measurement.ruleRevision,
      ruleReviewedAt: measurement.ruleReviewedAt,
      ruleDeclaredRisk: measurement.ruleDeclaredRisk,
      ruleCompatibilityStatus: measurement.ruleCompatibilityStatus,
      ruleDetectedVersion: measurement.ruleDetectedVersion,
      ruleLabel: measurement.ruleLabel,
      ruleSource: measurement.ruleSource,
      ruleSourceUrl: measurement.ruleSourceUrl,
      ruleLicense: measurement.ruleLicense,
      ruleTestedPlatform: measurement.ruleTestedPlatform,
      ruleTestedProduct: measurement.ruleTestedProduct,
      ruleVersionRange: measurement.ruleVersionRange,
      ruleTestMethod: measurement.ruleTestMethod,
      ruleMinAgeHours: measurement.ruleMinAgeHours,
      ruleCategory: measurement.ruleCategory,
      cleanupOperation: measurement.cleanupOperation,
      ruleFileLayout: measurement.ruleFileLayout,
      ruleRecursive: measurement.ruleRecursive,
      profilePattern: measurement.profilePattern,
      includePatterns: measurement.includePatterns,
      excludePatterns: measurement.excludePatterns,
      requiresSoftwareClosed: measurement.requiresSoftwareClosed,
      softwareRunning: measurement.softwareRunning,
      processNames: measurement.processNames,
      requiresServicesStopped: measurement.requiresServicesStopped,
      servicesRunning: measurement.servicesRunning,
      serviceNames: measurement.serviceNames,
      scanPartial: measurement.scanPartial === true,
      scanPartialReason: measurement.scanPartialReason,
      risk: measurement.risk,
      partial: measurement.partial
    })
  }

  for (const group of groups) {
    group.items.sort((a, b) => Number(b.bytes || 0) - Number(a.bytes || 0) || a.name.localeCompare(b.name, 'zh-CN'))
  }

  return groups
}

module.exports = { buildCleanupGroups, classifyPath, isSameOrInside }
