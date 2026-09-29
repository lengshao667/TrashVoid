const test = require('node:test')
const assert = require('node:assert/strict')
const { recognitionPolicy } = require('./recognition-policy')

test('Recognition policy ranks verified format and context above weak name clues', () => {
  const policy = recognitionPolicy({
    type: 'file',
    explanation: { kind: 'program-resource', source: 'context-rule', confidence: 0.88 },
    contextRole: { kind: 'program-resource' },
    signature: { status: 'verified', formatKind: 'program-resource' }
  })
  assert.equal(policy.tier, 'verified-format-and-context')
  assert.equal(policy.confidence, 0.88)
  assert.match(policy.aiInstruction, /文件头只能证明实际格式/)
  assert.equal(policy.evidenceOrder[0], '文件安全边界')
})

test('Recognition policy keeps folders with weak evidence explicitly uncertain', () => {
  const policy = recognitionPolicy({
    type: 'folder',
    explanation: { kind: 'unknown', source: 'unknown', confidence: 0.2 }
  })
  assert.equal(policy.tier, 'insufficient-evidence')
  assert.equal(policy.confidence, 0.2)
  assert.match(policy.aiInstruction, /文件夹不能仅凭名称/)
})
