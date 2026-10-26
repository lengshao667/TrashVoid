const { fileActionPolicy } = require('./file-action-policy')

// List rows need protection and metadata, not content reads or prose generation.
function fileListRow(item, context) {
  const { what, summary, plainSummary, result, explanationEvidence, recognitionTrace, ...metadata } = item
  return { ...metadata, ...fileActionPolicy(metadata, context), recognitionDeferred: true }
}

async function assertDeletionRecognition(item, context, stat) {
  const recognized = await require('./recognition-engine').inspectRecognition(item.path, { expectedStat: stat, includeFolderOverview: false })
  const { explanation, signature } = recognized
  if (recognized.type !== 'file' || ['unreadable', 'changed'].includes(signature.status)) throw Error('文件格式未能重新核对，文件已保留。')
  const decision = fileActionPolicy({ ...item, path: recognized.target, roleKind: explanation.kind,
    explanationKind: explanation.kind, formatKind: signature.formatKind, preserve: item.preserve === true || explanation.preserve === true }, context)
  if (explanation.identityConflict || explanation.formatConflict || !decision.canDelete) throw Error(decision.reason || '用途或格式未通过核对，文件已保留。')
}
module.exports = { fileListRow, assertDeletionRecognition }
