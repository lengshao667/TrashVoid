const test = require('node:test')
const assert = require('node:assert/strict')
const { explainFile } = require('./file-explainer')
const { publicFeatures } = require('./ai-features')
const { fileActionPolicy, PRESERVED_KINDS } = require('./file-action-policy')

test('Cross-domain file roles reach AI without being replaced by the owner application overview', () => {
  const targets = ['D:\\Data\\book.xlsx', 'D:\\Data\\production.sqlite', 'D:\\Models\\model.safetensors',
    'D:\\Design\\scene.blend', 'D:\\Engineering\\board.kicad_pcb', 'D:\\Medical\\scan.nii.gz',
    'D:\\Research\\training.npz', 'D:\\Archive\\backup.zip', 'D:\\Media\\movie.mp4',
    'D:\\Code\\package-lock.json', 'C:\\Windows\\Cursors\\arrow.cur']
  for (const target of targets) {
    const explanation = explainFile({ path: target, type: 'file' })
    assert.notEqual(explanation.kind, 'unknown', target)
    const features = publicFeatures(target, { type: 'file' })
    assert.equal(features.kind, explanation.kind, target)
    assert.equal(features.localDescription, explanation.what, target)
    if (PRESERVED_KINDS.has(explanation.kind)) assert.equal(fileActionPolicy({ path: target, bytes: 1, mtimeMs: 1, explanationKind: explanation.kind }, { apps: [], exclusions: [] }).canDelete, false)
    assert.doesNotMatch(JSON.stringify(features), /private-user|[CD]:\\/i)
  }
})
test('A concrete component role outranks a generic owner purpose, while unknown clues remain uncertain', () => {
  const known = publicFeatures('D:\\Adobe\\component.dat', { type: 'file', resolvedExplanation: {
    kind: 'program-resource', owner: 'Adobe', what: '这是应用的字体索引，用于按字体名称查找字体资源。', result: '删除后可能影响字体加载。', confidence: 0.95, source: 'verified-context'
  } })
  assert.match(known.localDescription, /字体索引/)
  assert.doesNotMatch(known.localDescription, /多媒体创作|图形设计/)
  const unknown = publicFeatures('D:\\PrivateProject\\no-public-clue.qzx', { type: 'file' })
  assert.equal(unknown.kind, 'unknown')
  assert.equal(unknown.recognitionTier, 'insufficient-evidence')
  assert.equal(unknown.preserve, true)
  const unverifiedResource = publicFeatures('C:\\Users\\private-user\\AppData\\Roaming\\miniworlddata121\\pkg_assets\\common_res.pkg', { type: 'file' })
  assert.equal(unverifiedResource.kind, 'unknown', 'a suggestive folder name is not verified sibling or content evidence')
  assert.equal(unverifiedResource.preserve, true)
})
