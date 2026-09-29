const test = require('node:test')
const assert = require('node:assert/strict')
const fsp = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const {
  listCleanupExclusions,
  addCleanupExclusion,
  removeCleanupExclusion,
  applyCleanupExclusions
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
