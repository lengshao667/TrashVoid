const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const path = require('node:path')
const os = require('node:os')
const { recycleWithCheckedFallback } = require('./safe-recycle')

test('A changed file is not passed to the recycle fallback', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'tv-recycle-fallback-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  const target = path.join(root, 'sample.tmp'), original = path.join(root, 'original.tmp')
  await fs.writeFile(target, 'original')
  let fallbackCalled = false
  await assert.rejects(recycleWithCheckedFallback(target, async () => {
    await fs.rename(target, original); await fs.writeFile(target, 'replacement'); throw Error('primary failed')
  }, async () => { fallbackCalled = true }), error => error.code === 'ESTALE')
  assert.equal(fallbackCalled, false)
  assert.equal(await fs.readFile(target, 'utf8'), 'replacement')
  assert.equal(await fs.readFile(original, 'utf8'), 'original')
})

test('A fallback runs only for the unchanged, identifiable original', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'tv-recycle-fallback-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  const target = path.join(root, 'sample.tmp'); await fs.writeFile(target, 'original')
  let fallbackCalls = 0
  await recycleWithCheckedFallback(target, async () => { throw Error('primary failed') }, async value => { assert.equal(value, target); fallbackCalls++ })
  assert.equal(fallbackCalls, 1)
  await assert.rejects(recycleWithCheckedFallback(target, async () => { await fs.unlink(target); throw Error('primary failed') }, async () => assert.fail('missing file must not be retried')), error => error.code === 'ESTALE')
})

test('Unverifiable identity blocks a retry, while a successful primary never retries', async () => {
  const unknown = { ino: 0n, dev: 1n, ctimeNs: 0n, isSymbolicLink: () => false }
  let reads = 0, retries = 0
  const options = { lstat: async () => { reads++; return unknown } }
  await recycleWithCheckedFallback('fixture', async () => {}, async () => { retries++ }, options)
  assert.equal(reads, 1); assert.equal(retries, 0)
  await assert.rejects(recycleWithCheckedFallback('fixture', async () => { throw Error('primary failed') }, async () => { retries++ }, options), error => error.code === 'ESTALE')
  assert.equal(retries, 0)
})

test('A matching identity allows the primary, but an unverifiable one does not', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'tv-recycle-identity-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  const target = path.join(root, 'sample.tmp'); await fs.writeFile(target, 'original')
  const expectedIdentity = require('./file-operation-guard').fileIdentity(await fs.lstat(target, { bigint: true }))
  let calls = 0
  await recycleWithCheckedFallback(target, async () => { calls++ }, async () => assert.fail('fallback must not run'), { expectedIdentity })
  assert.equal(calls, 1)
  await assert.rejects(recycleWithCheckedFallback(target, async () => { calls++ }, async () => {}, { expectedIdentity: { ...expectedIdentity, ino: '0' } }), error => error.code === 'ESTALE')
  assert.equal(calls, 1)
})
