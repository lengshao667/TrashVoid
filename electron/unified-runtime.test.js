const test = require('node:test')
const assert = require('node:assert/strict')
const { getEventListeners } = require('node:events')
const { waitForTask, waitForIndex } = require('./unified-runtime')

test('Cancelling a pending prerequisite returns without waiting and removes its listener', async () => {
  const controller = new AbortController()
  let rejectTask, started = false
  const pending = waitForTask(() => { started = true; return new Promise((_, reject) => { rejectTask = reject }) }, controller.signal)
  await Promise.resolve()
  assert.equal(started, true)
  controller.abort()
  await assert.rejects(pending, { code: 'ABORT_ERR' })
  assert.equal(getEventListeners(controller.signal, 'abort').length, 0)
  rejectTask(Error('late dependency failure must remain handled'))
  await new Promise(resolve => setImmediate(resolve))
})

test('A prerequisite is never started after cancellation and successful and failed work release listeners', async () => {
  const controller = new AbortController()
  assert.equal(await waitForTask(() => 42, controller.signal), 42)
  await assert.rejects(waitForTask(() => { throw Error('fixture failure') }, controller.signal), /fixture failure/)
  assert.equal(getEventListeners(controller.signal, 'abort').length, 0)
  controller.abort()
  await assert.rejects(waitForTask(() => assert.fail('must not start'), controller.signal), { code: 'ABORT_ERR' })
})

test('Cancelling one index waiter does not stop the shared scan or another waiter', async () => {
  let finish, stops = 0
  const work = new Promise(resolve => { finish = resolve })
  const index = { ready: () => work, cancel: () => { stops++ } }
  const controller = new AbortController()
  const cancelled = waitForIndex(index, 'C:\\', controller.signal)
  const other = waitForIndex(index, 'C:\\')
  controller.abort()
  await assert.rejects(cancelled, { code: 'ABORT_ERR' })
  finish({ generation: 'fixture' })
  assert.deepEqual(await other, { generation: 'fixture' })
  assert.equal(stops, 0)
})
