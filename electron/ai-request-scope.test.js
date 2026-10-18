const test = require('node:test')
const assert = require('node:assert/strict')
async function fixture() { const { createAiRequestScope, aiTargetKey } = await import('../src/utils/ai-request-scope.mjs'); return { scope: createAiRequestScope(), key: aiTargetKey } }

test('leaving and returning to the same page cannot revive a pending AI ticket', async () => {
  const { scope } = await fixture(); scope.setContext('apps')
  const ticket = scope.start('application:A')
  scope.setContext('search'); scope.setContext('apps')
  assert.equal(scope.isCurrent(ticket), false)
})
test('unmount and newer requests invalidate old answers without invalidating the newer owner', async () => {
  const { scope } = await fixture(); scope.setContext('apps')
  const old = scope.start('application:A'), current = scope.start('application:B')
  scope.finish(old); scope.detach(old)
  assert.equal(scope.isCurrent(current), true)
  scope.detach(current); assert.equal(scope.isCurrent(current), false)
})
test('intentional file handoff survives source unmount and the first matching inspection', async () => {
  const { scope, key } = await fixture(); scope.setContext('search')
  const ticket = scope.start(key('', 'C:\\Files\\A'))
  assert.equal(scope.transfer(ticket.id, ticket.key, 'dashboard'), true)
  scope.setContext('dashboard'); scope.detach(ticket); scope.inspectionStarted(ticket.key)
  assert.equal(scope.isCurrent(ticket), true)
  scope.inspectionStarted(ticket.key)
  assert.equal(scope.isCurrent(ticket), false, 'a later same-file refresh is a new operation')
})
test('handoff refuses mismatched target or retired ticket and cannot survive another navigation', async () => {
  const { scope } = await fixture(); scope.setContext('search')
  const ticket = scope.start('path:A')
  assert.equal(scope.transfer(ticket.id, 'path:B', 'dashboard'), false)
  assert.equal(scope.transfer(ticket.id + 1, 'path:A', 'dashboard'), false)
  assert.equal(scope.transfer(ticket.id, 'path:A', 'dashboard'), true)
  scope.setContext('dashboard'); scope.setContext('space'); scope.setContext('dashboard')
  assert.equal(scope.isCurrent(ticket), false)
})
test('changing inspected file, picking another target or changing disk invalidates transferred AI', async () => {
  const { scope } = await fixture()
  for (const target of ['path:B', '']) {
    scope.setContext('search'); const ticket = scope.start('path:A')
    scope.transfer(ticket.id, 'path:A', 'dashboard:C'); scope.setContext('dashboard:C'); scope.inspectionStarted(target)
    assert.equal(scope.isCurrent(ticket), false)
  }
  const ticket = scope.start('path:A'); scope.setContext('dashboard:D'); assert.equal(scope.isCurrent(ticket), false)
})
