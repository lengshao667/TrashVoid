// Read-only real-file checks: no scan, execution, upload, extraction, or deletion.
const fs = require('node:fs/promises')
const path = require('node:path')
const assert = require('node:assert/strict')
const { inspectRecognition } = require('../electron/recognition-engine')
const { publicFeatures } = require('../electron/ai-features')

async function run() {
  const paths = process.argv.slice(2)
  if (!paths.length || paths.some(target => !path.isAbsolute(target))) throw Error('Pass explicit local paths')
  const results = []
  for (const target of paths) {
    const before = await fs.lstat(target).catch(() => null)
    if (!before) { results.push({ target, status: 'missing' }); continue }
    const start = performance.now(), result = await inspectRecognition(target)
    const features = publicFeatures(target, { type: result.type, signature: result.signature,
      folderOverview: result.folderOverview, recognitionEvidence: result.recognitionEvidence, resolvedExplanation: result.explanation })
    const after = await fs.lstat(target)
    for (const key of ['size', 'mtimeMs', 'ctimeMs', 'ino', 'dev']) assert.equal(before[key], after[key], 'Read-only target changed')
    assert.ok(!JSON.stringify(features).toLowerCase().includes(target.toLowerCase()))
    assert.equal(features.kind, result.explanation.kind)
    // Old name-based explanations may redact a raw directory name. New identity statements
    // should remain identical unless the identity itself is explicitly private or recycled.
    if (result.explanation.productIdentity?.publicIdentity && !result.explanation.recycleIdentity) {
      assert.equal(features.localDescription, result.explanation.what)
    }
    results.push({ target, status: 'checked', kind: result.explanation.kind, owner: result.explanation.owner || '未确定',
      what: result.explanation.what, tier: result.explanation.recognitionTier, readBytes: result.signature.readBytes || 0,
      milliseconds: Math.round(performance.now() - start) })
  }
  console.log(JSON.stringify({ mode: 'read-only local evidence; no live external AI call', results }, null, 2))
}
run().catch(error => { console.error(error.message); process.exitCode = 1 })
