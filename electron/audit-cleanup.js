const path = require('node:path')
const { AUDIT_VERSION, pathKey, ruleKey, ignoredBy } = require('./quick-audit')
const { trashReviewedItems } = require('./cleanup-orchestrator')
const { trashSafeItems } = require('./cleanup-engine')
const { listRunningProcessNames, listRunningServiceNames } = require('./cleanup-rule-engine')
const { canDeleteWithoutPrompt } = require('./delete-permission')

async function auditCleanup({ ids, stored, candidates, exclusions: providedExclusions, listExclusions, trashItem, recycleBatch, bundleRecycle, recycleDirectory, deleteItem, deleteMode = 'recycle', onProgress, onStageProgress, shouldContinue, runningProcessNames, runningServiceNames }) {
  if (stored?.version !== AUDIT_VERSION || stored.stale || !Array.isArray(stored.entries)) throw Error('审查结果已过期，请重新审查后再清理。')
  const wanted = new Set(Array.isArray(ids) ? ids : [])
  if (!wanted.size) throw Error('没有选择要清理的项目。')
  const rows = new Map((stored.items || []).filter(item => wanted.has(item.id)).map(item => [item.id, item]))
  const fresh = new Map((candidates || []).map(candidate => [ruleKey(candidate.ruleId, candidate.root), candidate]))
  const items = []
  for (const entry of stored.entries) {
    const row = rows.get(entry.auditId)
    if (!row || pathKey(row.path) !== pathKey(entry.ruleRoot) || row.ruleId !== entry.ruleId) continue
    const candidate = fresh.get(ruleKey(entry.ruleId, entry.ruleRoot))
    if (!candidate || !entry.fileIdentity || !path.isAbsolute(entry.path)) continue
    items.push({ ...candidate, id: entry.id, path: entry.path, ruleRoot: candidate.root, itemKind: 'file', name: path.basename(entry.path),
      ruleMinAgeHours: candidate.ruleId === 'windows.user-temp' && entry.risk === 'caution' && entry.ruleMinAgeHours === 0
        ? 0 : candidate.ruleMinAgeHours,
      bytes: entry.bytes, mtimeMs: entry.mtimeMs, fileIdentity: entry.fileIdentity, explanationKind: entry.explanationKind,
      risk: entry.risk === 'safe' && candidate.safeCleanup ? 'safe' : 'caution' })
  }
  if (!items.length) throw Error('这些项目已经不在可清理范围内，请重新审查。')
  const exclusions = providedExclusions ?? await listExclusions()
  const checkedRemove = remove => async (target, identity) => {
    if (!await canDeleteWithoutPrompt(target)) throw Object.assign(Error('当前账户没有权限，已跳过。'), { code: 'EACCES' })
    return remove(target, identity)
  }
  const result = await trashReviewedItems(items, { trashSafeItems,
    trashItem: checkedRemove(trashItem), recycleBatch, bundleRecycle, recycleDirectory, deleteItem: deleteItem && checkedRemove(deleteItem),
    listRunningProcessNames, listRunningServiceNames }, {
    exclusions, deleteMode, onProgress, onStageProgress, shouldContinue, runningProcessNames, runningServiceNames,
    allowCaution: [...rows.values()].some(row => !row.safe) })
  const errors = result.results.filter(row => !['trashed', 'deleted', 'skipped'].includes(row.status)).slice(0, 3).map(row =>
    `${row.name}：${row.reason || ({ 'software-running': '相关软件正在运行，已保留。', 'service-running': '系统服务正在运行或无法确认，已保留。', 'too-new': '尚未达到保留时间。' }[row.status]) || '文件已变化或未通过安全复核，已保留。'}`)
  return { ...result, moved: result.results.flatMap(row => row.trashedPaths || []), errors }
}

module.exports = { auditCleanup, excludedBy: ignoredBy }
