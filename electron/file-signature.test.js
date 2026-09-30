const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { readFileSignature, HEADER_LIMIT } = require('./file-signature')
const { createFileInspector } = require('./file-inspector')
const { pe, zip, zip64, compound, msiName, bmp, zipWithComment } = require('../scripts/fixtures/signatures.cjs')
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

test('OLE2 compound files are typed from directory stream names, including v4 sector geometry', async t => {
  const { write } = await fixture(t)
  // A Windows Installer package carries a summary stream, the MSI system tables AND a table that
  // describes what it installs; every table name is stored encoded (see msiName), so its plain
  // text never appears in the file.
  const installerStreams = ['\u0005SummaryInformation', msiName('_StringData'), msiName('_Tables'), msiName('_Columns'),
    msiName('Directory'), msiName('Component'), msiName('Feature'), msiName('InstallExecuteSequence')]
  // The Windows Installer ICE validation database shares the MSI layout (system tables and a
  // summary stream) but installs nothing, so it must stay undetermined, never become a package.
  const validationDatabase = ['\u0005SummaryInformation', msiName('_StringData'), msiName('_Tables'), msiName('_Columns'),
    msiName('_SchemaData'), msiName('_ICESequence'), msiName('_TemplateGUIDs'), msiName('Property'), msiName('CustomAction')]
  const cases = [
    [compound(['WordDocument']), 'document'],
    [compound(['Workbook']), 'document'],
    [compound(['Book']), 'document'],
    [compound(['PowerPoint Document']), 'document'],
    [compound(installerStreams), 'installer'],
    [compound(validationDatabase), null],
    [compound(['DestList']), null],
    // Summary stream without MSI table streams is a plain container (Outlook .msg, private
    // stores, .doc/.ppt all look like this), never an installer.
    [compound(['\u0005SummaryInformation']), null],
    [compound(['\u0005SummaryInformation', '__properties_version1.0', '__substg1.0_0037001E']), null],
    [compound(['WordDocument'], { major: 4 }), 'document'],
    [compound(installerStreams, { major: 4 }), 'installer'],
    [compound(validationDatabase, { major: 4 }), null],
    [compound(['\u0005SummaryInformation'], { major: 4 }), null]
  ]
  let index = 0
  for (const [bytes, kind] of cases) {
    const result = await readFileSignature(await write(`ole-${index++}.bin`, bytes))
    assert.equal(result.formatKind, kind, `case ${index}`)
    assert.ok(result.readBytes <= HEADER_LIMIT)
  }
  const named = await readFileSignature(await write('ole-named.bin', compound(installerStreams)))
  assert.equal(named.formatLabel, 'Windows Installer 安装包（MSI）')
})

test('A v4 compound file larger than the header budget is still typed from its directory', async t => {
  const { write } = await fixture(t)
  const installerStreams = ['\u0005SummaryInformation', msiName('_StringData'), msiName('_Tables'), msiName('_Columns'),
    msiName('Directory'), msiName('Component'), msiName('Feature'), msiName('InstallExecuteSequence')]
  // 16 FAT sectors push the file past HEADER_LIMIT and place the directory beyond the FAT: the
  // exact shape that made the old eager whole-FAT read consume the entire read budget and downgrade
  // a large .msi to `unknown`. The fixture is byte-for-byte a real v4 CFB, only small.
  const bytes = compound(installerStreams, { major: 4, fatSectors: 16 })
  assert.ok(bytes.length > HEADER_LIMIT, `fixture size ${bytes.length} must exceed the header budget`)
  const result = await readFileSignature(await write('large-v4.msi', bytes))
  assert.equal(result.formatKind, 'installer')
  assert.equal(result.formatLabel, 'Windows Installer 安装包（MSI）')
  // The only truncation is the intended budget: the directory is reached without reading the whole
  // file and without burning the byte-prefix cap, so the count sits below both. (Pre-fix code spent
  // all 66000 bytes inside the FAT and never reached the directory.)
  assert.ok(result.readBytes < bytes.length, `readBytes ${result.readBytes} must stay below file size ${bytes.length}`)
  assert.ok(result.readBytes < HEADER_LIMIT, `readBytes ${result.readBytes} must not exhaust the cap`)
  assert.ok(result.readBytes > 4096, `readBytes ${result.readBytes} must include the directory read`)
})

test('The MSI table-name codec matches the published vectors, so the fixture stays honest', () => {
  // Fixture encoder (msiName) must agree with the decoder in file-signature.js on the two
  // canonical tables published with the format, otherwise the OLE2 test would prove nothing.
  assert.equal(msiName('_Columns'), '\u4840\u3b3f\u43f2\u4438\u45b1')
  assert.equal(msiName('_Tables'), '\u4840\u3f7f\u4164\u422f\u4836')
  // A non-table stream keeps no prefix and still round-trips.
  assert.equal([...msiName('App.exe', false)].length, 4)
})

test('ZIP containers are typed from bounded central-directory entry names', async t => {
  const { write } = await fixture(t)
  const cases = [
    ['AndroidManifest.xml', 'installer'],
    ['classes.dex', 'installer'],
    ['AppxManifest.xml', 'installer'],
    ['extension.vsixmanifest', 'installer'],
    ['package.nuspec', 'installer'],
    ['META-INF/MANIFEST.MF', 'program-resource'],
    ['META-INF/container.xml', 'document'],
    ['somepkg-1.0.dist-info/METADATA', 'program-resource'],
    ['word/document.xml', 'document'],
    ['sample.txt', 'archive']
  ]
  let index = 0
  for (const [name, kind] of cases) {
    const result = await readFileSignature(await write(`zip-entry-${index++}.bin`, zip(name)))
    assert.equal(result.formatKind, kind, name)
    assert.ok(result.readBytes <= HEADER_LIMIT)
  }
})

test('ZIP64 containers resolve their real directory instead of returning sentinel entries', async t => {
  const { write } = await fixture(t)
  const msix = await readFileSignature(await write('package.msix', zip64(['AppxManifest.xml'])))
  assert.equal(msix.formatKind, 'installer')
  assert.match(msix.formatLabel, /MSIX|Appx/)
  const apk = await readFileSignature(await write('package.apk', zip64(['AndroidManifest.xml', 'classes.dex'])))
  assert.equal(apk.formatKind, 'installer')
  assert.ok(apk.readBytes <= HEADER_LIMIT)
})

test('Additional known magic numbers are recognised from the first bytes', async t => {
  const { write } = await fixture(t)
  const padded = value => Buffer.concat([value, Buffer.alloc(160)])
  const cases = [
    [Buffer.from('28b52ffd', 'hex'), 'archive'],
    [Buffer.from('7f454c46', 'hex'), 'program-resource'],
    [Buffer.from('regf', 'latin1'), 'software-config'],
    [Buffer.from('00000100', 'hex'), 'media-file'],
    [Buffer.from('00010000', 'hex'), 'font-file'],
    [Buffer.from('OTTO', 'latin1'), 'font-file'],
    [Buffer.from('wOFF', 'latin1'), 'font-file'],
    [Buffer.from('1a45dfa3', 'hex'), 'media-file'],
    [Buffer.from('BM', 'latin1'), null],
    [Buffer.from('49492a00', 'hex'), 'media-file'],
    [Buffer.from('4d4d002a', 'hex'), 'media-file'],
    [Buffer.from('8BPS', 'latin1'), 'design-project'],
    [Buffer.from('MSCF', 'latin1'), 'archive']
  ]
  let index = 0
  for (const [value, kind] of cases) {
    const result = await readFileSignature(await write(`magic-${index++}.bin`, padded(value)))
    assert.equal(result.formatKind, kind, value.toString('hex'))
    assert.ok(result.readBytes <= HEADER_LIMIT)
  }
  assert.equal((await readFileSignature(await write('font.ttf', padded(Buffer.from('00010000', 'hex'))))).formatLabel, 'TrueType 字体')
})

test('A two-byte BM prefix only counts as a bitmap when the header is structurally a BMP', async t => {
  const { write } = await fixture(t)
  const real = await readFileSignature(await write('image.bmp', bmp()))
  assert.equal(real.formatKind, 'media-file'); assert.equal(real.formatLabel, 'BMP 位图')
  // Ordinary text that merely starts with "BM" must not be reported as an image.
  for (const [name, bytes] of [
    ['startsBM.txt', Buffer.from('BMW is a car maker, not a bitmap.\n', 'latin1')],
    ['startsBM.bin', Buffer.from('BMR registry key dump, not a bitmap\n', 'latin1')],
    ['truncated.bmp', Buffer.from('424d00', 'hex')]
  ]) {
    const result = await readFileSignature(await write(name, bytes))
    assert.notEqual(result.formatKind, 'media-file', name)
    assert.equal(result.formatKind, null, name)
  }
  // Reserved field must be zero.
  const badReserved = bmp(); badReserved.writeUInt32LE(1, 6)
  assert.equal((await readFileSignature(await write('bad-reserved.bmp', badReserved))).formatKind, null)
  // Pixel data must start after the file header.
  const badOffset = bmp(); badOffset.writeUInt32LE(4, 10)
  assert.equal((await readFileSignature(await write('bad-offset.bmp', badOffset))).formatKind, null)
})

test('ZIP containers keep their entry names readable behind a long trailing comment', async t => {
  const { write } = await fixture(t)
  // Regression: the progressive tail windows used to share one read budget with the
  // central-directory read. Beyond ~16KB of comment the window was truncated, the exact EOCD
  // length check could never hold, and every Office document degraded to a plain archive.
  for (const comment of [0, 1000, 16363, 20000, 40000, 60000]) {
    const result = await readFileSignature(await write(`commented-${comment}.docx`, zipWithComment('word/document.xml', 200000, comment)))
    assert.equal(result.formatKind, 'document', `comment ${comment}`)
    assert.ok(result.readBytes <= HEADER_LIMIT, `comment ${comment} readBytes ${result.readBytes}`)
  }
  // Tail windows reuse previously read bytes, leaving room for the directory even at the legal maximum comment length.
  const maxComment = await readFileSignature(await write('commented-max.docx', zipWithComment('word/document.xml', 200000, 65535)))
  assert.equal(maxComment.formatKind, 'document')
  assert.ok(maxComment.readBytes <= HEADER_LIMIT)
  // Other container subtypes survive the same path.
  const apk = await readFileSignature(await write('commented.apk', zipWithComment('AndroidManifest.xml', 120000, 20000)))
  assert.equal(apk.formatKind, 'installer')
  assert.match(apk.formatLabel, /APK|Android/)
  // A genuine ZIP archive with a comment and no special entries stays a plain archive.
  assert.equal((await readFileSignature(await write('plain.zip', zipWithComment('sample.txt', 120000, 20000)))).formatKind, 'archive')
})
