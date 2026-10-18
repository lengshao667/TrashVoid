const test = require('node:test')
const assert = require('node:assert/strict')
const { explainFile } = require('./file-explainer')
const { adjustRiskForExplanation } = require('./scanner')
const { reviewCleanupCandidates } = require('./cleanup-semantic-guard')
const { trashReviewedItems } = require('./cleanup-orchestrator')

const stat = { isFile: () => true, isSymbolicLink: () => false }
function item(name, risk, kind) {
  const target = 'C:\\Apps\\Fixture\\Cache\\' + name
  return { id: name, name, path: target, itemKind: 'file', type: 'cache', risk, explanationKind: kind || explainFile({ path: target }).kind }
}

test('Confirmation never bypasses personal-data semantics when a cache rule becomes caution', async () => {
  const names = ['wallet.dat', 'photo.jpg', 'report.docx', 'archive.zip', 'private.key', '.netrc', 'unknown.dat', 'download.part']
  for (const risk of ['safe', 'caution']) {
    const result = await reviewCleanupCandidates(names.map(name => item(name, risk)), { lstat: async () => stat })
    assert.deepEqual(result.allowedIds, [], risk)
    assert.equal(result.reviewIds.length, names.length)
  }
})

test('Verified caution cache and old diagnostic formats still reach their explicit confirmation gate', async () => {
  const rows = [item('shader.bin', 'caution', 'shader-cache'), item('old.dmp', 'caution', 'crash-dump'), item('app.log', 'caution', 'log-file')]
  const result = await reviewCleanupCandidates(rows, { lstat: async () => stat })
  assert.deepEqual(result.allowedIds, rows.map(row => row.id))
})

test('Caution items also require a current ordinary file and obey the review bound', async () => {
  const rows = [item('unreadable.bin', 'caution'), item('linked.bin', 'caution'), { ...item('directory.bin', 'caution'), itemKind: 'directory' }, item('late.bin', 'caution')]
  const result = await reviewCleanupCandidates(rows, { maxItems: 3, lstat: async target => {
    if (target.endsWith('unreadable.bin')) throw Error('unreadable')
    if (target.endsWith('linked.bin')) return { ...stat, isSymbolicLink: () => true }
    return stat
  } })
  assert.deepEqual(result.allowedIds, [])
  assert.equal(result.reviewIds.length, 4)
})

test('Confirmed cleanup excludes private files but still submits valid cache files as caution', async () => {
  const rows = ['cache.bin', 'wallet.dat', 'photo.jpg'].map(name => {
    const row = item(name, 'caution')
    row.risk = adjustRiskForExplanation('caution', explainFile({ path: row.path }))
    return row
  })
  const sent = []
  const result = await trashReviewedItems(rows, {
    lstat: async () => stat,
    listRunningProcessNames: async () => new Set(), listRunningServiceNames: async () => new Set(),
    trashItem: () => assert.fail('No real trash operation'),
    trashSafeItems: async (items, _trash, _progress, options) => {
      assert.equal(options.allowCaution, true)
      sent.push(...items.map(row => row.id))
      return { count: items.length, bytes: 1, failed: 0, results: items.map(row => ({ id: row.id, status: 'trashed' })) }
    }
  }, { allowCaution: true })
  assert.deepEqual(sent, ['cache.bin'])
  assert.equal(result.failed, 2)
})
