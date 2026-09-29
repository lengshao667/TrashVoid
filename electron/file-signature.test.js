const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { readFileSignature, HEADER_LIMIT } = require('./file-signature')
const { createFileInspector } = require('./file-inspector')
const { pe, zip } = require('../scripts/fixtures/signatures.cjs')
async function fixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'trashvoid-signature-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  return { root, write: async (name, bytes) => { const target = path.join(root, name); await fs.writeFile(target, bytes); return target } }
}
test('PE headers distinguish native components independently of filename; reads stay bounded', async t => {
  const { write } = await fixture(t)
  for (const [name, bytes, kind] of [['random.tmp.node', pe(), 'program-resource'], ['binary.tmp', pe(false), 'executable'], ['bad.exe', Buffer.from('MZ'), null], ['empty', Buffer.alloc(0), null]]) {
    const result = await readFileSignature(await write(name, bytes))
    assert.equal(result.formatKind, kind); assert.ok(result.readBytes <= HEADER_LIMIT)
  }
  const malformed = pe(); malformed.writeUInt32LE(0xffffffff, 60)
  assert.equal((await readFileSignature(await write('malformed', malformed))).formatKind, null)
})
test('ZIP container detection keeps downloads and temporary state separate, never scans payload for document hints', async t => {
  const { write } = await fixture(t)
  const inspector = createFileInspector()
  const partial = await inspector.inspect(await write('unfinished.crdownload', zip()), 1)
  assert.equal(partial.roleKind, 'partial-download'); assert.equal(partial.formatKind, 'archive')
  assert.match(partial.what, /未完成下载.*ZIP/); assert.match(partial.impact, /已下载/)
  const temporary = await inspector.inspect(await write('bundle.tmp', zip()), 1)
  assert.equal(temporary.roleKind, 'temporary-file'); assert.match(temporary.what, /临时.*ZIP/)
  const doc = await readFileSignature(await write('document.bin', zip('word/document.xml')))
  assert.equal(doc.formatKind, 'document')
  const forged = Buffer.concat([Buffer.from('PK\x03\x04word/document.xml'), Buffer.alloc(200000)])
  const result = await readFileSignature(await write('forged.docx', forged))
  assert.equal(result.formatKind, 'archive'); assert.ok(result.readBytes <= HEADER_LIMIT)
})
test('Signature facts do not grant deletion permission to programs or unknown objects', async t => {
  const { write } = await fixture(t)
  const inspector = createFileInspector({ trashItem: () => assert.fail('must preserve') })
  for (const [name, bytes] of [['component.tmp', pe()], ['component.tmp.node', pe()], ['program.tmp', pe(false)], ['unknown', Buffer.from('%PDF-1.7')], ['Steam.exe', Buffer.from('89504e470d0a1a0a', 'hex')]]) {
    const result = await inspector.inspect(await write(name, bytes), 1)
    assert.equal(result.canDelete, false, name); assert.equal(result.risk, 'forbidden')
    await assert.rejects(inspector.trash(result.id, 1))
    if (name === 'Steam.exe') { assert.match(result.what, /PNG.*不同/); assert.doesNotMatch(result.what, /游戏平台/); assert.notEqual(result.label, '游戏平台') }
    if (name === 'component.tmp.node') assert.match(result.what, /程序组件/)
  }
})
test('Folders, links, protected roles and changed files are not read as ordinary headers', async t => {
  const { root, write } = await fixture(t)
  const file = await write('test.pdf', Buffer.from('%PDF-1.7'))
  for (const role of ['account-data', 'cloud-data', 'chat-data', 'security-data', 'system-data']) {
    const result = await readFileSignature(file, { role }); assert.equal(result.status, 'skipped'); assert.equal(result.readBytes, 0)
  }
  assert.equal((await readFileSignature(root)).status, 'skipped')
  const link = path.join(root, 'junction'); await fs.symlink(root, link, 'junction')
  assert.equal((await readFileSignature(path.join(link, 'test.pdf'))).status, 'skipped')
  const before = await fs.lstat(file); await fs.appendFile(file, 'changed')
  assert.equal((await readFileSignature(file, { expectedStat: before })).status, 'changed')
  assert.equal((await readFileSignature(path.join(root, 'missing'))).status, 'unreadable')
})
test('Inspection snapshots belong to one window and expire without authorizing file changes', async t => {
  const { write } = await fixture(t)
  let now = 100
  const inspector = createFileInspector({ now: () => now })
  const result = await inspector.inspect(await write('test.txt', 'notes'), 1)
  assert.equal(inspector.inspectionSnapshot(result.id, 1).path, result.path)
  assert.throws(() => inspector.inspectionSnapshot(result.id, 2), /失效/)
  now += 11 * 60 * 1000
  assert.throws(() => inspector.inspectionSnapshot(result.id, 1), /失效/)
})

test('Replacing a file with equal-size content and restoring its mtime invalidates the inspection', async t => {
  const { write } = await fixture(t)
  const inspector = createFileInspector({ trashItem: () => assert.fail('replaced file must not be moved') })
  const file = await write('replaceable.txt', 'original')
  const before = await fs.stat(file)
  const result = await inspector.inspect(file, 1)
  const replacement = await write('replacement.txt', 'modified')
  await fs.utimes(replacement, before.atime, before.mtime)
  await fs.rename(replacement, file)
  await assert.rejects(inspector.trash(result.id, 1), /变化/)
})
