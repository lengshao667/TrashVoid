const test = require('node:test')
const assert = require('node:assert/strict')
const { trashReviewedItems } = require('./cleanup-orchestrator')

test('Main cleanup orchestration never sends needs-review items to the trash engine', async () => {
  const sentToEngine = []
  const result = await trashReviewedItems([
    { id: 'cache', name: 'cache.tmp', path: 'C:\\Cache\\cache.tmp', itemKind: 'file', type: 'cache', risk: 'safe', explanationKind: 'temporary-file' },
    { id: 'secret', name: 'wallet.dat', path: 'C:\\Cache\\wallet.dat', itemKind: 'file', type: 'cache', risk: 'safe', explanationKind: 'unknown' }
  ], {
    lstat: async () => ({ isFile: () => true, isSymbolicLink: () => false }),
    trashItem: async () => assert.fail('test engine should not call trashItem directly'),
    trashSafeItems: async items => {
      sentToEngine.push(...items.map(item => item.id))
      return { count: items.length, bytes: 12, failed: 0, results: items.map(item => ({ id: item.id, status: 'trashed', count: 1, bytes: 12 })) }
    },
    listRunningProcessNames: async () => new Set(),
    listRunningServiceNames: async () => new Set()
  })

  assert.deepEqual(sentToEngine, ['cache'])
  assert.equal(result.count, 1)
  assert.equal(result.failed, 1)
  assert.equal(result.results.find(item => item.id === 'secret').status, 'needs-review')
})
