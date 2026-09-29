const test = require('node:test')
const assert = require('node:assert/strict')
const { reactive, ref, isProxy } = require('vue')

test('uninstall reference becomes cloneable primitives for every source even inside a Vue ref', async () => {
  const { applicationReference } = await import('../src/utils/ipc-payloads.mjs')
  for (const source of ['applications', 'search', 'advice']) {
    const selection = ref({ reference: reactive({ id: 'selected-id', source, token: 'advice-token', arbitraryCommand: 'not allowed', callback() {} }) })
    assert.ok(isProxy(selection.value.reference))
    assert.throws(() => structuredClone(selection.value.reference))
    const result = applicationReference(selection.value.reference)
    assert.deepEqual(structuredClone(result), { id: 'selected-id', source, ...(source === 'advice' ? { token: 'advice-token' } : {}) })
  }
})

test('invalid reference cannot be silently converted into a different selection', async () => {
  const { applicationReference } = await import('../src/utils/ipc-payloads.mjs')
  for (const value of [null, {}, { id: {}, source: 'applications' }, { id: 'id', source: 'command' }, { id: 'id', source: 'advice' }]) assert.throws(() => applicationReference(value))
})
