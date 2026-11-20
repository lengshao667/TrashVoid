const test = require('node:test')
const assert = require('node:assert/strict')
const { createScanCacheQueue } = require('./scan-cache-queue')

test('Invalidation waits for an in-flight old save and prevents stale cache resurrection', async () => {
  const started = Promise.withResolvers(), release = Promise.withResolvers(), disk = []
  const queue = createScanCacheQueue({ save: async value => { started.resolve(); await release.promise; disk.push(value) }, clear: async () => { disk.length = 0 } })
  queue.schedule('old')
  await started.promise
  const cleared = queue.invalidate()
  let returned = false
  const reading = queue.canRead().then(value => { returned = true; return value })
  await new Promise(resolve => setImmediate(resolve)); assert.equal(returned, false)
  release.resolve(); await cleared
  assert.equal(await reading, true); assert.deepEqual(disk, [])
})

test('A failed cache write is not presented as a valid saved result', async () => {
  const queue = createScanCacheQueue({ save: async () => { throw Error('disk full') }, clear: async () => {} })
  queue.schedule('result'); assert.equal(await queue.canRead(), false)
  await queue.invalidate(); assert.equal(await queue.canRead(), true)
})

test('Newer results replace a queued older save', async () => {
  const disk = []
  const queue = createScanCacheQueue({ save: async value => disk.push(value), clear: async () => {} })
  queue.schedule('old'); queue.schedule('new')
  assert.equal(await queue.canRead(), true); assert.deepEqual(disk, ['new'])
})

test('A read already in progress cannot return or authorize an invalidated result', async () => {
  for (const update of ['invalidate', 'replace']) {
    const started = Promise.withResolvers(), release = Promise.withResolvers(), finished = []
    let disk = 'old'
    const queue = createScanCacheQueue({ save: async value => { disk = value }, clear: async () => { disk = null } })
    const reading = queue.read(async () => {
      const captured = disk
      started.resolve()
      await release.promise
      return captured
    }, value => { finished.push(value); return value })
    await started.promise
    if (update === 'invalidate') await queue.invalidate()
    else { queue.schedule('new'); await queue.idle() }
    release.resolve()
    assert.equal(await reading, null)
    assert.deepEqual(finished, [])
    assert.equal(await queue.read(async () => disk), update === 'replace' ? 'new' : null)
  }
})
