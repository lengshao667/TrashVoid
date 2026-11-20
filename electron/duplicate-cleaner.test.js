const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const path = require('node:path')
const os = require('node:os')
const { createHash } = require('node:crypto')
const { trashDuplicateGroup } = require('./duplicate-cleaner')
const { fileIdentity, validateFileSnapshot } = require('./file-operation-guard')

async function fixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'tv-duplicate-guard-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  const copies = []
  for (const name of ['keep.mp4', 'copy.mp4', 'copy2.mp4']) {
    const target = path.join(root, name)
    await fs.writeFile(target, 'identical content')
    const stat = await fs.stat(target)
    copies.push({ path: target, bytes: stat.size, mtimeMs: stat.mtimeMs, fileIdentity: fileIdentity(stat), canDelete: true })
  }
  return { root, files: copies.map(copy => copy.path), copies, hash: createHash('sha256').update('identical content').digest('hex') }
}
test('Duplicate deletion verifies all contents and preserves the selected copy', async t => {
  const group = await fixture(t), moved = []
  const result = await trashDuplicateGroup(group, group.files[0], async (target, identity) => {
    assert.deepEqual(identity, fileIdentity(await fs.lstat(target, { bigint: true })))
    moved.push(target)
  })
  assert.deepEqual(moved, group.files.slice(1))
  assert.equal(result.count, 2)
  assert.deepEqual(result.remainingFiles, [group.files[0]])
})

test('A replaced duplicate is stopped at the recycle boundary', async t => {
  const group = await fixture(t), target = group.files[1], original = target + '.original'
  let primaryCalls = 0
  const result = await trashDuplicateGroup(group, group.files[0], async (actual, expectedIdentity) => {
    await fs.rename(actual, original); await fs.writeFile(actual, 'replacement')
    await require('./safe-recycle').recycleWithCheckedFallback(actual, async () => { primaryCalls++ }, async () => assert.fail('fallback'), { expectedIdentity })
  })
  assert.equal(result.count, 0); assert.equal(result.failed, 2); assert.equal(primaryCalls, 0)
  assert.equal(await fs.readFile(target, 'utf8'), 'replacement')
  assert.equal(await fs.readFile(original, 'utf8'), 'identical content')
})

test('Selecting a non-first protected keeper deletes every other copy, not the clicked row', async t => {
  const group = await fixture(t), moved = []
  group.copies[1].canDelete = false
  const result = await trashDuplicateGroup(group, group.files[1], async target => moved.push(target))
  assert.deepEqual(moved, [group.files[0], group.files[2]])
  assert.deepEqual(result.remainingFiles, [group.files[1]])
  assert.equal(result.status, 'done')
})
test('A changed final copy prevents every move, even with fresh matching metadata', async t => {
  const group = await fixture(t)
  await fs.writeFile(group.files[2], 'different content')
  const stat = await fs.stat(group.files[2])
  Object.assign(group.copies[2], { bytes: stat.size, mtimeMs: stat.mtimeMs, fileIdentity: fileIdentity(stat) })
  await assert.rejects(trashDuplicateGroup(group, group.files[0], () => assert.fail('no moves')), /内容已经变化/)
})
test('Missing keeper, ignored paths, and protected application copies block duplicate deletion', async t => {
  const group = await fixture(t), noTrash = () => assert.fail('no moves')
  group.copies[1].canDelete = false
  await assert.rejects(trashDuplicateGroup(group, group.files[0], noTrash), /保护/)
  group.copies[1].canDelete = true
  await assert.rejects(trashDuplicateGroup(group, group.files[0], noTrash, { exclusions: [{ path: group.files[1] }] }), /忽略/)
  await fs.unlink(group.files[0])
  await assert.rejects(trashDuplicateGroup(group, group.files[0], noTrash), error => error.code === 'ENOENT')
})
test('Keeper disappearing mid-batch stops the next move and reports actual progress', async t => {
  const group = await fixture(t), moved = []
  const result = await trashDuplicateGroup(group, group.files[0], async target => {
    moved.push(target)
    await fs.unlink(group.files[0])
  })
  assert.equal(moved.length, 1)
  assert.equal(result.count, 1)
  assert.equal(result.failed, 1)
  assert.equal(result.status, 'partial')
})
test('A substituted parent junction is rejected in every shared deletion check', async t => {
  const group = await fixture(t)
  const child = path.join(group.root, 'child'), moved = path.join(group.root, 'original')
  await fs.mkdir(child)
  const target = path.join(child, 'video.mp4')
  await fs.writeFile(target, 'sample')
  const stat = await fs.stat(target)
  const item = { path: target, bytes: stat.size, mtimeMs: stat.mtimeMs, canTrash: true, itemType: 'file' }
  await fs.rename(child, moved)
  await fs.symlink(moved, child, process.platform === 'win32' ? 'junction' : 'dir')
  await assert.rejects(validateFileSnapshot(item), /目录链接/)
})
test('Aborted duplicate verification cannot move any files', async t => {
  const group = await fixture(t), controller = new AbortController()
  controller.abort()
  await assert.rejects(trashDuplicateGroup(group, group.files[0], () => assert.fail('no moves'), { signal: controller.signal }), /停止/)
})
