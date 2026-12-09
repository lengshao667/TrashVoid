const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const path = require('node:path')
const os = require('node:os')
const { createOldInstallerCleanup } = require('./old-installer-cleanup')

async function fixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'tv-old-installers-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  const stamp = Date.now()
  async function add(name, content, days) {
    const target = path.join(root, name)
    await fs.writeFile(target, content)
    const modified = new Date(stamp - days * 86400000)
    await fs.utimes(target, modified, modified)
    return target
  }
  const keeper = await add('keep.msi', 'same-bytes', 31)
  const duplicate = await add('copy.msi', 'same-bytes', 40)
  await add('other.msi', 'diff-bytes', 40)
  await add('unknown.msi', 'same-bytes', 40)
  await add('new.msi', 'same-bytes', 1)
  await add('notes.txt', 'same-bytes', 60)
  const recycled = []
  let ignored = []
  const cleanup = createOldInstallerCleanup({
    downloads: () => root, now: () => stamp, exclusions: async () => ignored,
    identifyInstaller: async p => /unknown/.test(p) ? null : { name: 'Fixture' },
    recycle: async p => recycled.push(p)
  })
  return { add, cleanup, keeper, duplicate, recycled, ignore: p => { ignored = [{ path: p }] } }
}

test('scans only verified old installers and selects byte-identical extra copies', async t => {
  const { cleanup, duplicate, recycled } = await fixture(t)
  const owner = {}, result = await cleanup.scan(owner)
  assert.deepEqual(result.rows.map(row => [row.name, row.duplicate]).sort(), [['copy.msi', true], ['keep.msi', false], ['other.msi', false]])
  const copy = result.rows.find(row => row.duplicate)
  assert.equal(copy.keepName, 'keep.msi')
  assert.equal(copy.path, undefined)
  await assert.rejects(cleanup.trash({}, { token: result.token, ids: [copy.id] }), /expired/)
  await assert.rejects(cleanup.trash(owner, { token: result.token, ids: [result.rows[0].id] }), /Only confirmed/)
  assert.deepEqual(await cleanup.trash(owner, { token: result.token, ids: [copy.id] }), { count: 1, skipped: 0 })
  assert.deepEqual(recycled, [await fs.realpath(duplicate)])
  await assert.rejects(cleanup.trash(owner, { token: result.token, ids: [copy.id] }), /expired/)
})

test('never recycles a copy if its retained counterpart disappeared', async t => {
  const { cleanup, keeper, recycled } = await fixture(t)
  const owner = {}, result = await cleanup.scan(owner)
  await fs.unlink(keeper)
  assert.deepEqual(await cleanup.trash(owner, { token: result.token, ids: [result.rows.find(row => row.duplicate).id] }), { count: 0, skipped: 1 })
  assert.deepEqual(recycled, [])
})

test('honors an exclusion added after the scan', async t => {
  const { cleanup, duplicate, ignore, recycled } = await fixture(t)
  const owner = {}, result = await cleanup.scan(owner)
  ignore(duplicate)
  assert.deepEqual(await cleanup.trash(owner, { token: result.token, ids: [result.rows.find(row => row.duplicate).id] }), { count: 0, skipped: 1 })
  assert.deepEqual(recycled, [])
})

test('read-only preview never returns a deletion plan or invalidates the existing plan', async t => {
  const { cleanup, duplicate, add, recycled } = await fixture(t)
  await add('single.msi', 'verified-distinct-size-test', 40)
  const owner = {}, result = await cleanup.scan(owner)
  const preview = await cleanup.preview()
  assert.deepEqual(preview.rows.map(row => row.name), ['single.msi'])
  assert.equal(preview.token, undefined)
  assert.equal(preview.rows[0].id, undefined)
  assert.equal(preview.rows[0].path, undefined)
  assert.deepEqual(recycled, [])
  const copy = result.rows.find(row => row.duplicate)
  assert.deepEqual(await cleanup.trash(owner, { token: result.token, ids: [copy.id] }), { count: 1, skipped: 0 })
  assert.deepEqual(recycled, [await fs.realpath(duplicate)])
})
