const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const path = require('node:path')
const os = require('node:os')
const { SCAN_CACHE_VERSION, createCacheContentVersion, isCurrentScanCache } = require('./cache-content-version')

async function fixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'trashvoid-cache-version-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  for (const directory of ['electron', 'dist/assets', 'src']) await fs.mkdir(path.join(root, directory), { recursive: true })
  await fs.writeFile(path.join(root, 'package.json'), '{"version":"1.0"}')
  await fs.writeFile(path.join(root, 'electron/recognition.js'), 'new recognition')
  await fs.writeFile(path.join(root, 'dist/index.html'), '<script src="assets/new.js"></script>')
  await fs.writeFile(path.join(root, 'dist/assets/new.js'), 'new renderer')
  await fs.writeFile(path.join(root, 'src/copy.mjs'), 'new explanation')
  return { root, stamp: () => createCacheContentVersion({ root })() }
}
test('recognition, renderer, explanation and package changes all invalidate old scan content', async t => {
  const f = await fixture(t), original = await f.stamp()
  assert.match(original, /^[a-f0-9]{64}$/u)
  for (const filename of ['electron/recognition.js', 'dist/assets/new.js', 'src/copy.mjs', 'package.json']) {
    const old = await fs.readFile(path.join(f.root, filename))
    await fs.writeFile(path.join(f.root, filename), 'changed content')
    assert.notEqual(await f.stamp(), original, filename)
    await fs.writeFile(path.join(f.root, filename), old)
  }
})
test('adding or removing program files changes the content version; test and image files do not', async t => {
  const f = await fixture(t), original = await f.stamp()
  await fs.writeFile(path.join(f.root, 'electron/recognition.test.js'), 'test only')
  await fs.writeFile(path.join(f.root, 'src/mock.png'), 'image fixture')
  assert.equal(await f.stamp(), original)
  await fs.writeFile(path.join(f.root, 'electron/new-logic.js'), 'new feature')
  assert.notEqual(await f.stamp(), original)
  await fs.unlink(path.join(f.root, 'electron/new-logic.js'))
  assert.equal(await f.stamp(), original)
})
test('one immutable running version reuses an asynchronous fingerprint calculation', async t => {
  const f = await fixture(t)
  let reads = 0
  const get = createCacheContentVersion({ root: f.root, filesystem: { ...fs, readFile: async (...args) => { reads++; return fs.readFile(...args) } } })
  const [one, two] = await Promise.all([get(), get()]), count = reads
  assert.equal(one, two); assert.equal(await get(), one); assert.equal(reads, count)
})
test('old or missing semantic versions and changed rule sets never restore scan cache', () => {
  const expected = { contentVersion: 'a'.repeat(64), ruleSetVersion: 'rules-1' }
  const current = { version: SCAN_CACHE_VERSION, ...expected }
  assert.equal(isCurrentScanCache(current, expected), true)
  for (const patch of [{ version: 20 }, { contentVersion: undefined }, { contentVersion: 'b'.repeat(64) }, { ruleSetVersion: 'rules-2' }]) {
    assert.equal(isCurrentScanCache({ ...current, ...patch }, expected), false)
  }
  assert.equal(isCurrentScanCache(null, expected), false)
  assert.equal(isCurrentScanCache({ version: SCAN_CACHE_VERSION }, { ruleSetVersion: undefined, contentVersion: undefined }), false)
})
