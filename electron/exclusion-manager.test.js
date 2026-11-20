const test = require('node:test')
const assert = require('node:assert/strict')
const fsp = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const {
  listCleanupExclusions,
  addCleanupExclusion,
  addCleanupExclusions,
  removeCleanupExclusion,
  applyCleanupExclusions,
  filterCleanupItems
} = require('./exclusion-manager')

test('Cleanup exclusions can be added, applied and removed', async (t) => {
  const userDataPath = await fsp.mkdtemp(path.join(os.tmpdir(), 'trashvoid-exclusions-'))
  t.after(() => fsp.rm(userDataPath, { recursive: true, force: true }))
  const ignoredPath = path.join(userDataPath, 'ignore.cache')
  const keptPath = path.join(userDataPath, 'keep.cache')

  await addCleanupExclusion(userDataPath, ignoredPath)
  await addCleanupExclusion(userDataPath, ignoredPath)
  const exclusions = await listCleanupExclusions(userDataPath)
  assert.equal(exclusions.length, 1)

  const filtered = applyCleanupExclusions({
    cleanupGroups: [{
      key: 'safe',
      items: [{ id: 'ignored', path: ignoredPath }, { id: 'kept', path: keptPath }]
    }]
  }, exclusions)
  assert.deepEqual(filtered.cleanupGroups[0].items.map((item) => item.id), ['kept'])

  await removeCleanupExclusion(userDataPath, ignoredPath)
  assert.deepEqual(await listCleanupExclusions(userDataPath), [])
})

test('A corrupt exclusion file fails closed instead of silently dropping user protection', async t => {
  const userDataPath = await fsp.mkdtemp(path.join(os.tmpdir(), 'trashvoid-exclusions-corrupt-'))
  t.after(() => fsp.rm(userDataPath, { recursive: true, force: true }))
  await fsp.writeFile(path.join(userDataPath, 'cleanup-exclusions.json'), '{not-json', 'utf8')
  await assert.rejects(listCleanupExclusions(userDataPath), /避免误清理/)
  await assert.rejects(addCleanupExclusion(userDataPath, path.join(userDataPath, 'new.cache')), /避免误清理/)
})

test('Ignoring a directory also excludes descendants but not similarly named neighbours', () => {
  const root = path.resolve('ignored-cache'), sibling = root + '-other'
  const records = [root, path.join(root, 'nested/item.tmp'), path.join(sibling, 'item.tmp'), path.resolve('other/item.tmp')]
    .map((target, index) => ({ id: index, path: target }))
  assert.deepEqual(filterCleanupItems(records, [{ path: root + path.sep }]).map(item => item.id), [2, 3])
  assert.deepEqual(filterCleanupItems(records, [{ path: root.toUpperCase() }]).map(item => item.id), [2, 3])
})

test('Grouped cleanup results preserve exclusion behavior and indexed summaries', () => {
  const root = path.resolve('fixture-exclusion-group'), ignored = path.join(root, 'ignored')
  const exclusions = [{ path: ignored }]
  const result = { cleanupGroups: [
    { key: 'safe', items: [{ path: path.join(ignored, 'child.tmp') }, { path: path.join(root, 'ignored-neighbour', 'file.tmp') }] },
    { key: 'caution', items: [{ path: ignored }, { path: path.join(root, 'keep.tmp') }] },
    { key: 'indexed', totalItems: 10000, totalBytes: 1234, items: [] }
  ] }
  const filtered = applyCleanupExclusions(result, exclusions)
  assert.deepEqual(filtered.cleanupGroups.map(group => group.items), [
    [result.cleanupGroups[0].items[1]], [result.cleanupGroups[1].items[1]], []
  ])
  assert.equal(filtered.cleanupGroups[2].totalItems, 10000)
  assert.equal(filtered.cleanupGroups[2].totalBytes, 1234)
  assert.equal(result.cleanupGroups[0].items.length, 2)
  assert.throws(() => applyCleanupExclusions(result, [null]))
})

test('Adding beyond 500 preserves older protection', async t => {
  const directory = await fsp.mkdtemp(path.join(os.tmpdir(), 'tv-exclusions-limit-'))
  t.after(() => fsp.rm(directory, { recursive: true, force: true }))
  const filename = path.join(directory, 'cleanup-exclusions.json')
  const items = Array.from({ length: 500 }, (_, index) => ({ path: path.join(directory, 'item-' + index) }))
  const original = JSON.stringify({ version: 1, items }); await fsp.writeFile(filename, original)
  assert.equal((await addCleanupExclusion(directory, path.join(directory, 'extra'))).length, 501)
  assert.equal((await addCleanupExclusion(directory, items[0].path)).length, 501)
  await removeCleanupExclusion(directory, items[10].path)
  const added = await addCleanupExclusion(directory, path.join(directory, 'extra'))
  assert.equal(added.length, 500); assert.ok(added.some(item => item.path === items[499].path))
})

test('Concurrent store writes retain every acknowledged exclusion and readers never observe partial JSON', async t => {
  const directory = await fsp.mkdtemp(path.join(os.tmpdir(), 'tv-exclusions-concurrent-'))
  t.after(() => fsp.rm(directory, { recursive: true, force: true }))
  const targets = Array.from({ length: 20 }, (_, index) => path.join(directory, 'item-' + index))
  const pending = targets.map(target => addCleanupExclusion(directory, target))
  await Promise.all(pending)
  const saved = await listCleanupExclusions(directory)
  assert.equal(saved.length, targets.length)
  assert.deepEqual(saved.map(item => item.path).sort(), [...targets].sort())
})

test('A failed atomic save leaves the complete old exclusions unchanged and no staged file behind', async t => {
  const directory = await fsp.mkdtemp(path.join(os.tmpdir(), 'tv-exclusions-write-failure-'))
  t.after(() => fsp.rm(directory, { recursive: true, force: true }))
  const filename = path.join(directory, 'cleanup-exclusions.json')
  const old = path.join(directory, 'old'); await addCleanupExclusion(directory, old)
  const original = await fsp.readFile(filename, 'utf8'), rename = fsp.rename
  t.mock.method(fsp, 'rename', async (...args) => {
    if (args[1] === filename) throw Object.assign(Error('synthetic access denied'), { code: 'EACCES' })
    return rename(...args)
  })
  await assert.rejects(addCleanupExclusion(directory, path.join(directory, 'extra')))
  assert.equal(await fsp.readFile(filename, 'utf8'), original)
  assert.deepEqual(await fsp.readdir(directory), ['cleanup-exclusions.json'])
  assert.deepEqual(await listCleanupExclusions(directory), [{ path: old, addedAt: (await listCleanupExclusions(directory))[0].addedAt }])
})

test('Interrupted writes cannot truncate an acknowledged exclusion document', async t => {
  const directory = await fsp.mkdtemp(path.join(os.tmpdir(), 'tv-exclusions-interrupted-'))
  t.after(() => fsp.rm(directory, { recursive: true, force: true }))
  const filename = path.join(directory, 'cleanup-exclusions.json')
  await addCleanupExclusion(directory, path.join(directory, 'old'))
  const original = await fsp.readFile(filename, 'utf8'), writeFile = fsp.writeFile
  t.mock.method(fsp, 'writeFile', async (...args) => {
    if (path.dirname(args[0]) === directory) {
      await writeFile(args[0], '{"version":1', args[2])
      throw Object.assign(Error('synthetic disk full after a partial write'), { code: 'ENOSPC' })
    }
    return writeFile(...args)
  })
  await assert.rejects(addCleanupExclusion(directory, path.join(directory, 'extra')), { code: 'ENOSPC' })
  assert.equal(await fsp.readFile(filename, 'utf8'), original)
  assert.deepEqual(await fsp.readdir(directory), ['cleanup-exclusions.json'])
})

test('Store readers wait for an in-flight commit and then receive a complete document', async t => {
  const directory = await fsp.mkdtemp(path.join(os.tmpdir(), 'tv-exclusions-reader-'))
  t.after(() => fsp.rm(directory, { recursive: true, force: true }))
  const filename = path.join(directory, 'cleanup-exclusions.json')
  await addCleanupExclusion(directory, path.join(directory, 'old'))
  const original = await fsp.readFile(filename, 'utf8'), rename = fsp.rename
  let release, entered
  const held = new Promise(resolve => { release = resolve }), committing = new Promise(resolve => { entered = resolve })
  t.mock.method(fsp, 'rename', async (...args) => {
    if (args[1] === filename) { entered(); await held }
    return rename(...args)
  })
  const saving = addCleanupExclusion(directory, path.join(directory, 'extra'))
  await committing
  let completed = false
  const reading = listCleanupExclusions(directory).then(items => { completed = true; return items })
  try {
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(completed, false)
    assert.equal(await fsp.readFile(filename, 'utf8'), original)
  } finally { release() }
  await saving
  assert.equal((await reading).length, 2)
})

test('Manual and scheduled cleanup both keep every child of an ignored directory untouched', async t => {
  const { trashSafeItems } = require('./cleanup-engine')
  const { runScheduledCleanup } = require('./scheduled-cleanup')
  const directory = await fsp.mkdtemp(path.join(os.tmpdir(), 'tv-exclusions-workflow-'))
  t.after(() => fsp.rm(directory, { recursive: true, force: true }))
  const ignored = path.join(directory, 'cache'), target = path.join(ignored, 'nested', 'sample.tmp')
  await fsp.mkdir(path.dirname(target), { recursive: true }); await fsp.writeFile(target, 'fixture remains unchanged')
  await addCleanupExclusion(directory, ignored)
  const item = { id: 'fixture', path: target, risk: 'safe', type: 'cache', itemKind: 'file' }
  let trashCalls = 0
  const clean = async (items, options = {}) => trashSafeItems(filterCleanupItems(items, await listCleanupExclusions(directory)),
    async () => { trashCalls++ }, null, options)
  const manual = await clean([item])
  const scheduled = await runScheduledCleanup('C:', { readConfig: async () => ({ enabled: true, drive: 'C:', revision: 'fixture' }),
    scan: async () => [item], clean, record: async () => {} })
  assert.equal(manual.count, 0); assert.equal(scheduled.count, 0); assert.equal(trashCalls, 0)
  assert.equal(await fsp.readFile(target, 'utf8'), 'fixture remains unchanged')
})

test('Ignoring a multi-file selection writes every path once and keeps duplicates out', async (t) => {
  const userDataPath = await fsp.mkdtemp(path.join(os.tmpdir(), 'trashvoid-exclusions-batch-'))
  t.after(() => fsp.rm(userDataPath, { recursive: true, force: true }))
  const first = path.join(userDataPath, 'a.nvph'), second = path.join(userDataPath, 'b.nvph')
  const items = await addCleanupExclusions(userDataPath, [first, second, first])
  assert.deepEqual(items.map(item => item.path), [first, second])
  const again = await addCleanupExclusions(userDataPath, [second])
  assert.equal(again.length, 2, 're-ignoring a known path does not write it twice')
  await assert.rejects(addCleanupExclusions(userDataPath, []), /没有选择要忽略的文件/)
  await assert.rejects(addCleanupExclusions(userDataPath, ['relative.tmp']), /无法加入忽略清单/)
})

test('Large grouped selections retain exact paths and can be restored as one group', async (t) => {
  const userDataPath = await fsp.mkdtemp(path.join(os.tmpdir(), 'trashvoid-exclusions-full-'))
  t.after(() => fsp.rm(userDataPath, { recursive: true, force: true }))
  const paths = Array.from({ length: 501 }, (_, index) => path.join(userDataPath, `f-${index}.tmp`))
  await addCleanupExclusions(userDataPath, paths.map(path => ({ path, groupId: 'fixture', groupName: 'AMD DirectX 着色器缓存' })))
  await addCleanupExclusion(userDataPath, path.join(userDataPath, 'other.tmp'))
  const saved = await listCleanupExclusions(userDataPath)
  assert.equal(saved.length, 502)
  assert.equal(saved.filter(item => item.groupName === 'AMD DirectX 着色器缓存').length, 501)
  const { groupCleanupExclusions } = await import('../src/utils/cleanup-exclusion-groups.mjs')
  const displayed = groupCleanupExclusions(saved)
  assert.equal(displayed.length, 2)
  assert.equal(displayed.find(item => item.groupId === 'fixture').count, 501)
  assert.equal(filterCleanupItems(paths.map(path => ({ path })), saved).length, 0)
  const remaining = await removeCleanupExclusion(userDataPath, { groupId: 'fixture' })
  assert.deepEqual(remaining.map(item => item.path), [path.join(userDataPath, 'other.tmp')])
})

test('Paths containing a space are ignored, and a second batch still goes in', async (t) => {
  const userDataPath = await fsp.mkdtemp(path.join(os.tmpdir(), 'trashvoid-exclusions-spaces-'))
  t.after(() => fsp.rm(userDataPath, { recursive: true, force: true }))
  // A space is a normal character in Windows paths. The batch guard once
  // rejected it by accident, so any cache living under a "Some App" folder
  // could never be ignored, and the second attempt looked broken.
  const spaced = path.join(userDataPath, 'Some App', 'browser cache.bin')
  const plain = path.join(userDataPath, 'plain cache.bin')
  const first = await addCleanupExclusions(userDataPath, [spaced, plain])
  assert.deepEqual(first.map(item => item.path), [spaced, plain])
  const second = await addCleanupExclusions(userDataPath, [path.join(userDataPath, 'another folder', 'video cache.bin')])
  assert.equal(second.length, 3, 'ignoring again after the first batch keeps adding')
  assert.equal((await listCleanupExclusions(userDataPath)).length, 3)
})
