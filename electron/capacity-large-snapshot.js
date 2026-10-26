const { explainAdvancedFile } = require('./advanced-tools')
function capacityLargeSnapshot(result, drive, { lazyRecognition = false } = {}) {
  if (result.cancelled || !Array.isArray(result.largeCandidates)) return null
  return {
    items: result.largeCandidates.map(candidate => ({ ...candidate, ...(lazyRecognition ? {} : explainAdvancedFile(candidate.path)) })),
    scannedFiles: result.files, partial: result.partial === true, scannedAt: result.scannedAt,
    source: 'capacity', drive, scopeLabel: '本盘完整统计', displayLimit: result.candidateStats?.topLimit || 50,
    resultLimited: result.candidateStats?.observedFiles > (result.candidateStats?.topLimit || 50),
    unreadable: result.unreadable || 0,
    sourceNote: `复用本次 ${drive} 完整统计，展示容量最大的 50 项，不重复遍历磁盘；处理前仍会重新核对文件。${result.duplicateLinks ? '同一实体文件的硬链接只列一份。' : ''}`
  }
}
module.exports = { capacityLargeSnapshot }
