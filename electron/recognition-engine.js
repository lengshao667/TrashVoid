const fs = require('node:fs/promises')
const path = require('node:path')
const { explainFile } = require('./file-explainer')
const { readFileSignature } = require('./file-signature')
const { readFolderOverview } = require('./folder-overview')
const { collectRecognitionEvidence, resolveRecognition, layeredDescription } = require('./recognition-evidence')
const { annotateExplanation } = require('./recognition-policy')
const { contextFor } = require('./file-context')

// Conclusion sources that are never backed by file content.
const UNVERIFIED_SOURCES = new Set(['local-rule', 'context-rule', 'narrow-folder-rule'])

async function inspectRecognition(target, { expectedStat, type, includeFolderBytes = false } = {}) {
  const stat = expectedStat || await fs.lstat(target)
  const objectType = type || (stat.isDirectory() ? 'folder' : stat.isFile() ? 'file' : 'unknown')
  let explanation = explainFile({ path: target, name: path.basename(target), type: objectType })
  const signature = objectType === 'file'
    ? await readFileSignature(target, { role: explanation.kind, expectedStat: stat })
    : { status: 'skipped', formatKind: null, formatLabel: '尚未核实', evidence: [] }
  if (signature.status === 'changed') throw new Error('文件在检查期间发生变化，请重新查看。')
  const folderOverview = objectType === 'folder'
    ? await readFolderOverview(target, {
      role: explanation.kind, expectedStat: stat, includeBytes: includeFolderBytes,
      ...(includeFolderBytes ? { maxEntries: 100, maxDurationMs: 300 } : {})
    })
    : null
  const recognitionEvidence = await collectRecognitionEvidence(target, explanation, objectType)
  explanation = resolveRecognition(explanation, signature, recognitionEvidence)
  const description = layeredDescription(explanation, signature)
  // Re-typing only sharpens the statement. It deliberately does NOT set `preserve`: the
  // recognition layer must never change deletion permission, which belongs to file-action-policy.
  explanation = { ...explanation, kind: description.roleKind, what: description.what, result: description.impact }
  if (folderOverview?.types.length && explanation.kind === 'unknown' && !explanation.localTranslation) {
    explanation.what = `这个文件夹当前层主要包含${folderOverview.types.slice(0, 3).map(item => item.label).join('、')}，具体用途和所属软件还需要结合来源确认。`
  }
  // P0-2: the tier was first computed before signature/context existed, so
  // verified-format tiers could never be reached. Recompute it now that both are known.
  const localContext = contextFor(target, objectType)
  explanation = annotateExplanation(explanation, {
    type: objectType, signature,
    contextRole: recognitionEvidence || (localContext.role?.pattern ? localContext.role : null)
  })
  // P0-5: a conclusion that was never checked against file content must not be presented
  // as high confidence. Only recognitionConfidence is capped; explanation.confidence is
  // left untouched because it participates in deletion-permission decisions.
  if (signature.status !== 'verified' && UNVERIFIED_SOURCES.has(explanation.source)) {
    explanation = {
      ...explanation,
      recognitionConfidence: Math.min(explanation.recognitionConfidence ?? 0, 0.89),
      evidence: [...new Set([...(explanation.evidence || []), signature.readBytes > 0
        ? '已做有限文件头检查，但未确认格式；用途结论仍来自名称或所在位置'
        : '未检查文件内容，结论来自名称或所在位置'])]
    }
  }
  return { stat, type: objectType, explanation, signature, folderOverview, recognitionEvidence }
}

module.exports = { inspectRecognition }
