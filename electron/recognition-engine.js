const fs = require('node:fs/promises')
const path = require('node:path')
const { explainFile } = require('./file-explainer')
const { readFileSignature } = require('./file-signature')
const { readFolderOverview } = require('./folder-overview')
const { collectRecognitionEvidence, resolveRecognition, layeredDescription } = require('./recognition-evidence')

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
  explanation = { ...explanation, kind: description.roleKind, what: description.what, result: description.impact }
  if (folderOverview?.types.length && explanation.kind === 'unknown' && !explanation.localTranslation) {
    explanation.what = `这个文件夹当前层主要包含${folderOverview.types.slice(0, 3).map(item => item.label).join('、')}，具体用途和所属软件还需要结合来源确认。`
  }
  return { stat, type: objectType, explanation, signature, folderOverview, recognitionEvidence }
}

module.exports = { inspectRecognition }
