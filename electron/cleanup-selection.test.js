const test = require('node:test')
const assert = require('node:assert/strict')
const selection = import('../src/utils/cleanup-selection.mjs')

test('Cleanup confirmation only proposes safe and caution candidates, with stricter duplicate identities winning', async () => {
  const { cleanupCandidates } = await selection
  const groups = [{ key: 'safe', items: [{ id: 'a' }, { id: 'conflict', risk: 'safe' }, { id: 'b', risk: 'caution' }] },
    { key: 'forbidden', items: [{ id: 'conflict', risk: 'forbidden' }, { id: 'system' }] }]
  assert.deepEqual(cleanupCandidates(groups).map(item => [item.id, item.risk]), [['a', 'safe'], ['b', 'caution']])
  assert.deepEqual(cleanupCandidates(groups, { quickMode: true }).map(item => item.id), ['a'])
})

test('Unknown risk and missing identities never enter the confirmation plan', async () => {
  const { cleanupCandidates } = await selection
  assert.deepEqual(cleanupCandidates([{ key: 'unknown', items: [{ id: 'unknown' }, { name: 'no-id' }] }]), [])
})
