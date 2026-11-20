const test = require('node:test')
const assert = require('node:assert/strict')
const { createScanTaskQueue } = require('./scan-task-queue')
const tick = () => new Promise(resolve => setImmediate(resolve))
const request = signal => ({ label: 'fixture scan', scopes: ['explicit fixture'], signal })

test('Task failures retain an explicit reason for the global progress view', async () => {
  const events = [], queue = createScanTaskQueue({ onState: value => events.push(value) })
  await assert.rejects(queue.run(request(), () => { throw Object.assign(Error('fixture record storage exhausted'), { code: 'ENOSPC' }) }), { code: 'ENOSPC' })
  assert.equal(events.at(-1).state, 'failed'); assert.equal(events.at(-1).message, 'fixture record storage exhausted')
  assert.equal(queue.busy(), false)
})

test('Heavy tasks serialize while non-scan work remains usable', async () => {
  const events = [], queue = createScanTaskQueue(), first = Promise.withResolvers()
  const a = queue.run(request(), async () => { events.push('a-start'); await first.promise; events.push('a-end') })
  const b = queue.run(request(), async () => { events.push('b') })
  await tick(); assert.deepEqual(events, ['a-start'])
  events.push('unrelated-page'); first.resolve(); await Promise.all([a, b])
  assert.deepEqual(events, ['a-start', 'unrelated-page', 'a-end', 'b']); assert.equal(queue.busy(), false)
})

test('Cancelled queued task never starts and active cancellation holds the slot until actual shutdown', async () => {
  const queue = createScanTaskQueue(), first = Promise.withResolvers(), running = new AbortController(), queued = new AbortController()
  const events = []
  const a = queue.run(request(running.signal), async signal => { await first.promise; assert.equal(signal.aborted, true); events.push('actual-stop') })
  const failedA = assert.rejects(a, { code: 'ABORT_ERR' })
  const b = queue.run(request(queued.signal), () => assert.fail('cancelled queue entry started'))
  const failedB = assert.rejects(b, { code: 'ABORT_ERR' })
  const c = queue.run(request(), () => { events.push('next-start') })
  queued.abort(); running.abort(); await tick()
  assert.deepEqual(events, []); assert.equal(queue.busy(), true)
  first.resolve(); await Promise.all([failedA, failedB, c])
  assert.deepEqual(events, ['actual-stop', 'next-start']); assert.equal(queue.busy(), false)
})

test('Cancellation after a result is produced disposes it before the next task starts', async () => {
  const queue = createScanTaskQueue(), controller = new AbortController(), ready = Promise.withResolvers(), release = Promise.withResolvers(), events = []
  const current = queue.run(request(controller.signal), async () => {
    ready.resolve(); await release.promise
    return { dispose: async () => { await tick(); events.push('disposed') } }
  })
  const cancelled = assert.rejects(current, { code: 'ABORT_ERR' })
  await ready.promise
  const next = queue.run(request(), () => { events.push('next') })
  controller.abort(); release.resolve()
  await Promise.all([cancelled, next])
  assert.deepEqual(events, ['disposed', 'next'])
})

test('Disposal rejects queued work and waits for the actual running reader to finish', async () => {
  const queue = createScanTaskQueue(), first = Promise.withResolvers()
  const a = queue.run(request(), async signal => { await first.promise; assert.equal(signal.aborted, true) })
  const b = queue.run(request(), () => assert.fail('disposed task started'))
  const failures = [assert.rejects(a, { code: 'ABORT_ERR' }), assert.rejects(b, { code: 'ABORT_ERR' })]
  let disposed = false
  const done = queue.dispose().then(() => { disposed = true })
  await tick(); assert.equal(disposed, false); first.resolve()
  await Promise.all([...failures, done]); assert.equal(queue.busy(), false)
  await assert.rejects(queue.run(request(), () => assert.fail()), { code: 'ABORT_ERR' })
})
