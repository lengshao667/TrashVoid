const EVIDENCE_ORDER = Object.freeze([
  '文件安全边界',
  '真实文件格式或文件头',
  '所属应用与目录结构',
  '本地用途知识库',
  '文件名、后缀和公开关键词'
])

function clamp(value, fallback = 0) {
  const number = Number(value)
  return Number.isFinite(number) ? Math.max(0, Math.min(1, number)) : fallback
}

function tierFor(explanation = {}, { type = 'file', signature, contextRole, purpose } = {}) {
  if (explanation.source === 'verified-context') return 'verified-context'
  if (explanation.kind === 'unknown') return 'insufficient-evidence'
  const extensionOnly = explanation.evidence?.some(value => /^文件格式：|^扩展名为/.test(value)) && !explanation.owner
  if (extensionOnly && signature?.status !== 'verified') return 'weak-local-rule'
  if (type === 'folder' && explanation.confidence < 0.9) return 'insufficient-evidence'
  if (signature?.status === 'verified' && contextRole) return 'verified-format-and-context'
  if (signature?.status === 'verified') return 'verified-format'
  if (explanation.source === 'narrow-folder-rule' || explanation.source === 'context-rule' || contextRole) return 'local-context'
  if (purpose?.purposeConfidence >= 0.9 || explanation.confidence >= 0.9) return 'strong-local-rule'
  if (explanation.confidence >= 0.65) return 'weak-local-rule'
  return 'insufficient-evidence'
}

function recognitionPolicy({ explanation = {}, type = 'file', signature, contextRole, purpose } = {}) {
  const tier = tierFor(explanation, { type, signature, contextRole, purpose })
  const rawConfidence = clamp(Math.max(explanation.confidence || 0, purpose?.purposeConfidence || 0))
  const nameOrLocationOnly = signature?.status !== 'verified' && ['local-rule', 'context-rule', 'narrow-folder-rule'].includes(explanation.source)
  const confidence = nameOrLocationOnly ? Math.min(rawConfidence, 0.89) : rawConfidence
  const localConclusion = tier === 'insufficient-evidence'
    ? '本地证据不足，不能把名称或后缀当成确定用途。'
    : tier === 'weak-local-rule'
      ? '本地结论来自较弱线索，只能作为待核实方向。'
      : '优先结合本地证据；若发现可靠冲突证据，应说明冲突并保留不确定性，不得改变删除权限。'
  const aiInstruction = type === 'folder'
    ? '文件夹不能仅凭名称推断内部内容；先说明所属应用或目录角色，再明确内容仍未逐项验证。'
    : signature?.status === 'verified'
      ? '文件头只能证明实际格式，不等于具体用途；用途要结合所属应用和目录。'
      : '没有可靠文件头时，不要把后缀或名称关键词当成内容确证。'
  return { tier, confidence: Number(confidence.toFixed(2)), evidenceOrder: EVIDENCE_ORDER, localConclusion,
    aiInstruction: aiInstruction + ' Windows、ProgramData 或 AppData 路径不能单独证明系统归属；分别说明系统资源、第三方应用组件、缓存和用户数据，影响应用功能不等于影响 Windows 运行。' }
}

function annotateExplanation(explanation, options = {}) {
  const policy = recognitionPolicy({ explanation, ...options })
  return { ...explanation, recognitionTier: policy.tier, recognitionConfidence: policy.confidence, recognitionBasis: policy.localConclusion }
}

module.exports = { EVIDENCE_ORDER, annotateExplanation, recognitionPolicy }
