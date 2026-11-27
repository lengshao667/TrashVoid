const test = require('node:test')
const assert = require('node:assert/strict')
const { trashReviewedItems, deferCleanupIndexUpdate } = require('./cleanup-orchestrator')

test('Index is updated once after all cleanup batches finish', async () => {
  const events = []
  const index = { forgetMissingMany: async paths => events.push(['update', ...paths]) }
  const result = await deferCleanupIndexUpdate(index, async moved => {
    events.push('first batch'); moved(['one', 'two'])
    events.push('second batch'); moved(['three'])
    events.push('finished')
    return 'done'
  })
  assert.equal(result, 'done')
  assert.deepEqual(events, ['first batch', 'second batch', 'finished', ['update', 'one', 'two', 'three']])
})

test('Index is updated for completed moves even if cleanup stops with an error', async () => {
  const updates = []
  await assert.rejects(deferCleanupIndexUpdate({ forgetMissingMany: async paths => updates.push(paths) }, async moved => {
    moved(['one'])
    throw Error('stopped')
  }), /stopped/)
  assert.deepEqual(updates, [['one']])
})

test('Cleanup can return immediately after scheduling completed moves for background bookkeeping', async () => {
  let scheduled
  const result = await deferCleanupIndexUpdate({ scheduleMissing: paths => { scheduled = paths } }, async moved => {
    moved(['one', 'two']); return { count: 2 }
  }, { background: true })
  assert.deepEqual(result, { count: 2 })
  assert.deepEqual(scheduled, ['one', 'two'])
})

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
    listRunningProcessNames: async () => assert.fail('Ordinary cache cleanup needs no process scan'),
    listRunningServiceNames: async () => assert.fail('Ordinary cache cleanup needs no service scan')
  })

  assert.deepEqual(sentToEngine, ['cache'])
  assert.equal(result.count, 1)
  assert.equal(result.failed, 1)
  assert.equal(result.results.find(item => item.id === 'secret').status, 'needs-review')
})

test('Direct cleanup hands the permanent deleter to the engine and forwards explicit caution consent', async () => {
  let seen
  await trashReviewedItems([], {
    trashSafeItems: async (items, remove, progress, options) => {
      seen = { remove, options }
      return { count: 0, bytes: 0, failed: 0, results: [], status: 'done' }
    },
    trashItem: async () => assert.fail('the recycle helper must not run in direct mode'),
    deleteItem: async () => {},
    afterTrash: async () => {},
    listRunningProcessNames: async () => [],
    listRunningServiceNames: async () => []
  }, { allowCaution: true, deleteMode: 'direct' })
  assert.equal(seen.options.deleteMode, 'direct')
  assert.equal(seen.options.allowCaution, true)
  assert.equal(typeof seen.options.deleteItem, 'function')
  assert.equal(seen.remove, seen.options.deleteItem)
})

test('Only permission failures in review contribute to the Windows cleanup handoff', async () => {
  const items = ['protected', 'busy'].map(id => ({ id, path: 'C:\\Cache\\' + id + '.tmp',
    itemKind: 'file', type: 'cache', risk: 'safe', explanationKind: 'temporary-file' }))
  const outcome = await trashReviewedItems(items, {
    lstat: async target => { throw Object.assign(Error('fixture'), { code: target === items[0].path ? 'EACCES' : 'EBUSY' }) },
    trashSafeItems: async candidates => {
      assert.deepEqual(candidates, [])
      return { count: 0, bytes: 0, failed: 0, results: [] }
    }
  })
  assert.deepEqual(outcome.skipped.map(item => item.path), [items[0].path])
  assert.equal(outcome.failed, 1)
  assert.equal(outcome.results.find(item => item.id === 'busy').status, 'needs-review')
})

test('Direct cleanup refuses to run without a permanent deleter', async () => {
  await assert.rejects(trashReviewedItems([], {
    trashSafeItems: async () => assert.fail('nothing should be processed'),
    trashItem: async () => {}
  }, { deleteMode: 'direct' }), /永久删除组件没有加载成功/)
})
