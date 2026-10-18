const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { createHash } = require('node:crypto')
const { findDuplicates } = require('./advanced-tools')
const { trashDuplicateGroup } = require('./duplicate-cleaner')
const { fileIdentity, statTimeMs } = require('./file-operation-guard')

async function fixture(t, names) {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'tv-duplicate-storage-'))
  assert.ok(home.startsWith(path.join(os.tmpdir(), 'tv-duplicate-storage-')))
  const originalHome = os.homedir
  os.homedir = () => home
  t.after(async () => { os.homedir = originalHome; await fs.rm(home, { recursive: true, force: true }) })
  const directory = path.join(home, 'Documents')
  await fs.mkdir(directory)
  const files = names.map(name => path.join(directory, name))
  for (const file of files) await fs.writeFile(file, 'same isolated fixture data')
  return { directory, files }
}

test('Two names sharing one data file are not presented as independently removable duplicates', async t => {
  const { directory, files } = await fixture(t, ['shared-one.rar'])
  await fs.link(files[0], path.join(directory, 'shared-two.rar'))
  const result = await findDuplicates('C:')
  assert.equal(result.groups.length, 0)
  assert.equal(result.sharedFilesSkipped, 2)
  assert.match(result.sourceNote, /共享同一份数据/)
})

test('Shared data are skipped while genuine independent duplicate copies retain exact identities', async t => {
  const { directory, files } = await fixture(t, ['shared-one.rar', 'independent-one.rar', 'independent-two.rar'])
  await fs.link(files[0], path.join(directory, 'shared-two.rar'))
  const result = await findDuplicates('C:')
  assert.equal(result.sharedFilesSkipped, 2)
  assert.equal(result.groups.length, 1)
  const group = result.groups[0]
  assert.equal(group.count, 2)
  assert.equal(group.reclaimableBytes, Buffer.byteLength('same isolated fixture data'))
  assert.deepEqual(group.files.sort(), files.slice(1).sort())
  for (const copy of group.copies) {
    assert.equal(copy.fileIdentity.exact, true)
    const actual = await fs.stat(copy.path, { bigint: true })
    assert.equal(copy.fileIdentity.ino, String(actual.ino))
  }
  assert.match(result.sourceNote, /回收站.*仍占空间/)
})

test('A fresh shared-file identity in an old duplicate group blocks every move, even with matching contents', async t => {
  const { directory, files } = await fixture(t, ['keeper.rar', 'copy.rar'])
  await fs.link(files[0], path.join(directory, 'another-name.rar'))
  const copies = await Promise.all(files.map(async file => {
    const stat = await fs.stat(file, { bigint: true })
    return { path: file, bytes: Number(stat.size), mtimeMs: statTimeMs(stat), fileIdentity: fileIdentity(stat), canDelete: true }
  }))
  const group = { files, copies, hash: createHash('sha256').update('same isolated fixture data').digest('hex') }
  let moves = 0
  for (const keepPath of files) await assert.rejects(trashDuplicateGroup(group, keepPath, async () => { moves++ }), /共享同一份数据/)
  assert.equal(moves, 0)
  for (const file of files) assert.equal(await fs.readFile(file, 'utf8'), 'same isolated fixture data')
})
