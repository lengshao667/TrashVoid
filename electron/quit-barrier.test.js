const test = require('node:test')
const assert = require('node:assert/strict')
const { createQuitBarrier } = require('./quit-barrier')
const tick = () => new Promise(resolve => setImmediate(resolve))

test('Quit stays blocked until actual readers stop; repeated quit requests share one stop', async () => {
  const finished = Promise.withResolvers(), state = { stops: 0, quits: 0, prevented: 0 }
  const barrier = createQuitBarrier({ busy: () => false, onBusy: () => assert.fail(),
    stop: async () => { state.stops++; await finished.promise }, quit: () => state.quits++, onError: () => assert.fail() })
  const event = { preventDefault: () => state.prevented++ }
  assert.equal(barrier.beforeQuit(event), false); assert.equal(barrier.closing(), true)
  barrier.beforeQuit(event); await tick()
  assert.equal(state.stops, 1); assert.equal(state.quits, 0); assert.equal(state.prevented, 2)
  finished.resolve(); await tick()
  assert.equal(state.quits, 1)
  assert.equal(barrier.beforeQuit({ preventDefault: () => assert.fail() }), true)
})

test('Cleanup, recovery and external-uninstall protection blocks exit before cancellation starts', async () => {
  let busy = true, notices = 0, stopped = 0, quits = 0
  const barrier = createQuitBarrier({ busy: () => busy, onBusy: () => notices++,
    stop: async () => stopped++, quit: () => quits++, onError: () => assert.fail() })
  assert.equal(barrier.beforeQuit({ preventDefault() {} }), false)
  await tick(); assert.equal(notices, 1); assert.equal(stopped, 0); assert.equal(quits, 0); assert.equal(barrier.closing(), false)
  busy = false; barrier.beforeQuit({ preventDefault() {} }); await tick()
  assert.equal(stopped, 1); assert.equal(quits, 1)
})

test('A stop failure does not falsely exit, exposes the error and allows retry', async () => {
  let attempts = 0, quits = 0; const errors = []
  const barrier = createQuitBarrier({ busy: () => false, onBusy: () => assert.fail(),
    stop: async () => { if (++attempts === 1) throw Error('reader still open') }, quit: () => quits++, onError: error => errors.push(error.message) })
  barrier.beforeQuit({ preventDefault() {} }); await tick()
  assert.equal(quits, 0); assert.deepEqual(errors, ['reader still open']); assert.equal(barrier.closing(), true)
  barrier.beforeQuit({ preventDefault() {} }); await tick(); assert.equal(quits, 1)
})
