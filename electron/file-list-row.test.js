const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const path = require('node:path')
const os = require('node:os')
const { fileListRow, assertDeletionRecognition } = require('./file-list-row')
const { pe } = require('../scripts/fixtures/signatures.cjs')
const recognition = require('./recognition-engine')
const context = { apps: [], exclusions: [] }

test('List classification retains protection without running detailed recognition', t => {
  const inspect = t.mock.method(recognition, 'inspectRecognition', () => { throw Error('Must be deferred') })
  const input = { path: 'D:\\Downloads\\holiday.mp4', name: 'holiday.mp4', bytes: 123, mtimeMs: 1,
    what: 'old prose', plainSummary: 'old prose', summary: 'old prose', result: 'old prose', recognitionTrace: {} }
  const row = fileListRow(input, context)
  assert.equal(inspect.mock.callCount(), 0)
  assert.equal(row.recognitionDeferred, true); assert.equal(row.canDelete, true)
  for (const field of ['what', 'plainSummary', 'summary', 'result', 'recognitionTrace']) assert.equal(row[field], undefined)
  assert.equal(fileListRow({ ...input, path: 'C:\\Windows\\system.mp4' }, context).canDelete, false)
  assert.equal(fileListRow({ ...input, preserve: true }, context).canDelete, false)
  assert.equal(fileListRow(input, { ...context, exclusions: [{ path: 'D:\\Downloads' }] }).canDelete, false)
})

test('Deletion fails closed when recognition fails or fresh context conflicts', async t => {
  const item = { path: 'D:\\Downloads\\holiday.mp4', bytes: 123, mtimeMs: 1 }
  const inspect = t.mock.method(recognition, 'inspectRecognition', async () => { throw Error('Cannot read file') })
  await assert.rejects(assertDeletionRecognition(item, context, {}), /Cannot read/)
  inspect.mock.mockImplementation(async () => ({ target: item.path, type: 'file', explanation: { kind: 'media-file', identityConflict: true }, signature: {} }))
  await assert.rejects(assertDeletionRecognition(item, context, {}))
  inspect.mock.mockImplementation(async () => ({ target: item.path, type: 'file', explanation: { kind: 'media-file' }, signature: { status: 'unreadable' } }))
  await assert.rejects(assertDeletionRecognition(item, context, {}), /未能重新核对/)
})

test('On-demand deletion recognition blocks programs and databases disguised as videos without deleting them', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'tv-lazy-file-safety-'))
  t.after(async () => { assert.equal(path.dirname(root), os.tmpdir()); assert.ok(path.basename(root).startsWith('tv-lazy-file-safety-')); await fs.rm(root, { recursive: true, force: true }) })
  for (const [name, content, kind] of [['holiday.mp4', pe(false), 'executable'], ['notes.mp4', Buffer.concat([Buffer.from('SQLite format 3\0'), Buffer.alloc(1024)]), 'database']]) {
    const target = path.join(root, name); await fs.writeFile(target, content)
    const stat = await fs.lstat(target), item = { path: target, bytes: stat.size, mtimeMs: stat.mtimeMs }
    const result = await recognition.inspectRecognition(target, { expectedStat: stat, includeFolderOverview: false })
    assert.equal(result.signature.formatKind, kind)
    await assert.rejects(assertDeletionRecognition(item, context, stat))
    assert.deepEqual(await fs.readFile(target), content)
  }
})
