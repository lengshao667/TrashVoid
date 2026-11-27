const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { versionPe, versionResource } = require('../scripts/fixtures/program-version.cjs')
const { readFileSignature, HEADER_LIMIT } = require('./file-signature')
const { productName, parseVersionStrings } = require('./program-version')
const { collectProductContext } = require('./product-context')
const { inspectRecognition, enrichRecognitionRows } = require('./recognition-engine')
const { createFileInspector } = require('./file-inspector')
const { createAiService } = require('../scripts/fixtures/legacy-ai-service.cjs')
const { searchQuery } = require('./web-search')
const { recycleIdentity } = require('./recycle-metadata')

async function fixture(t, label = 'product-identity-') {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), label))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  return root
}
async function write(root, relative, data) {
  const target = path.join(root, relative)
  await fs.mkdir(path.dirname(target), { recursive: true })
  await fs.writeFile(target, data)
  return target
}
async function game(t) {
  const root = await fixture(t), target = await write(root, 'game.exe', versionPe({ ProductName: 'nwjs', CompanyName: 'NW.js authors', ProductVersion: '0.96.0' }))
  await write(root, 'nw.dll', 'runtime')
  await write(root, 'www/js/rpg_core.js', 'not executed')
  await write(root, 'www/data/System.json', JSON.stringify({ gameTitle: 'Example Adventure', account: 'SECRET-ACCOUNT-998', apiKey: 'SECRET-KEY-998' }))
  await write(root, 'package.json', JSON.stringify({ name: 'your-game-name', window: { title: 'Your Game Title' }, main: 'www/index.html' }))
  await write(root, 'www/index.html', '<html>SECRET-HTML-998</html>')
  return { root, target }
}

test('PE32 and PE32+ identify renamed programs with bounded version-resource reads', async t => {
  const root = await fixture(t)
  for (const pe64 of [false, true]) {
    const target = await write(root, `renamed-${pe64}.dat`, versionPe({ ProductName: 'Blender', CompanyName: 'Blender Foundation', OriginalFilename: 'blender.exe', ProductVersion: '4.5.0' }, { pe64, rawOffset: 1024 * 1024 }))
    const signature = await readFileSignature(target)
    assert.equal(signature.programIdentity.productName, 'Blender')
    assert.equal(signature.programIdentity.originalFilename, 'blender.exe')
    assert.equal(signature.programIdentity.publisher, 'Blender Foundation')
    assert.ok(signature.readBytes <= HEADER_LIMIT)
    const local = await createFileInspector().inspect(target, 1)
    const features = await createAiService({ directory: root }).preview(target)
    assert.equal(local.owner, 'Blender')
    assert.equal(local.what, features.localDescription)
    assert.equal(local.canDelete, false)
    assert.equal(features.productIdentity.publisherStatus, 'self-reported')
    assert.match(searchQuery(features), /Blender Foundation/)
    assert.doesNotMatch(JSON.stringify(features), /renamed-|blender\.exe|product-identity-/)
  }
})

test('Placeholders, private-looking identity fields, malformed and conflicting translations are not trusted as product names', () => {
  for (const name of ['Your Game Title', 'your-game-name', 'Electron', 'NW.js', 'nwjs', 'Unity Player', 'Game']) assert.equal(productName(name), '')
  assert.equal(productName('C:\\Users\\private\\SecretProject'), '')
  assert.equal(productName('https://private.invalid/key'), '')
  assert.equal(productName('Password token'), '')
  assert.equal(parseVersionStrings(Buffer.from('not a version resource')), null)
  const conflicting = parseVersionStrings(versionResource({ ProductName: 'First Product', CompanyName: 'Vendor' }, { secondLanguage: { ProductName: 'Another Product', CompanyName: 'Vendor' } }))
  assert.equal(conflicting.productName, '')
  assert.deepEqual(conflicting.conflictingFields, ['productName'])
})

test('Malformed PE resource pointers and loops keep format recognition without exposing arbitrary bytes', async t => {
  const root = await fixture(t)
  for (const [label, mutate] of [
    ['outside', buffer => buffer.writeUInt32LE(0x7fffffff, 512 + 20)],
    ['loop', buffer => buffer.writeUInt32LE(0x80000000, 512 + 20)],
    ['oversized', buffer => buffer.writeUInt32LE(65536, 512 + 0x64)]
  ]) {
    const buffer = versionPe({ ProductName: 'Not exposed' }); mutate(buffer)
    const target = await write(root, label + '.exe', buffer), result = await readFileSignature(target)
    assert.equal(result.formatKind, 'executable')
    assert.equal(result.programIdentity, undefined)
    assert.ok(result.readBytes <= HEADER_LIMIT)
  }
})

test('Shared DLL producer remains distinct from the application using it', async t => {
  const { root } = await game(t)
  const target = await write(root, 'www/data/support.dll', versionPe({ ProductName: 'Microsoft Visual C++ Runtime', CompanyName: 'Microsoft Corporation' }, { dll: true }))
  const { explanation } = await inspectRecognition(target)
  assert.equal(explanation.owner, 'Example Adventure')
  assert.equal(explanation.productIdentity.componentProducer, 'Microsoft Corporation')
  assert.equal(explanation.productIdentity.publisher, '')
  assert.equal(explanation.kind, 'program-resource')
  assert.notEqual(explanation.owner, 'Windows')
})

test('Known application image resources retain their real format but cannot be offered as ordinary user pictures', async t => {
  const { root } = await game(t)
  const target = await write(root, 'www/img/title.png', Buffer.from('89504e470d0a1a0a', 'hex'))
  const item = await createFileInspector().inspect(target, 1)
  assert.equal(item.formatKind, 'media-file')
  assert.equal(item.roleKind, 'program-resource')
  assert.equal(item.owner, 'Example Adventure')
  assert.equal(item.canDelete, false)
  assert.match(item.what, /资源文件/)
})

test('Game configuration corroborates a generic startup file and never exports other config values', async t => {
  const { root, target } = await game(t)
  const inspector = createFileInspector(), ai = createAiService({ directory: root })
  const local = await inspector.inspect(target, 1), features = await ai.preview(target)
  assert.equal(local.owner, 'Example Adventure')
  assert.match(local.what, /启动程序/)
  assert.equal(local.what, features.localDescription)
  assert.equal(features.productIdentity.nameStatus, 'corroborated')
  assert.equal(features.productIdentity.publisher, '')
  assert.equal(features.productIdentity.version, '')
  assert.equal(features.productIdentity.componentVersion, '0.96.0')
  assert.equal(local.canDelete, false)
  assert.doesNotMatch(JSON.stringify(features), /SECRET-|rpg_core|System\.json|www\/|your-game-name/)
  const folder = await inspector.inspect(root, 3)
  assert.match(folder.what, /Example Adventure.*游戏目录/)
  const config = await inspector.inspect(path.join(root, 'www/data/System.json'), 2)
  assert.equal(config.roleKind, 'software-config')
  assert.match(config.what, /设置文件/)
  // Editing a config file does not change directory mtime. The fields still must refresh.
  await fs.writeFile(path.join(root, 'www/data/System.json'), JSON.stringify({ gameTitle: 'Revised Adventure' }))
  assert.equal((await ai.preview(target)).software, 'Revised Adventure')
  await fs.unlink(path.join(root, 'www/data/System.json'))
  assert.notEqual((await ai.preview(target)).software, 'Revised Adventure')
})

test('Renamed runtime wrappers still bind to their own game configuration, not an unrelated product', async t => {
  const { root, target } = await game(t), renamed = path.join(root, 'renamed-launcher.exe')
  await fs.rename(target, renamed)
  const result = await inspectRecognition(renamed)
  assert.equal(result.explanation.owner, 'Example Adventure')
  assert.equal(result.explanation.productIdentity.componentProducer, 'NW.js authors')
})

test('Directory combinations cannot override a contradictory verified file format', async t => {
  const { root, target } = await game(t)
  await fs.writeFile(target, Buffer.from('89504e470d0a1a0a', 'hex'))
  const { explanation, signature } = await inspectRecognition(target)
  assert.equal(signature.formatKind, 'media-file')
  assert.equal(explanation.identityConflict, true)
  assert.match(explanation.what, /PNG.*不一致/)
})

test('An empty web search retains local identity, chooses local evidence, and remains retryable', async t => {
  const { root, target } = await game(t)
  let searches = 0
  const encryption = { isEncryptionAvailable: () => true, encryptString: value => Buffer.from(value), decryptString: value => value.toString() }
  const service = createAiService({ directory: root, encryption,
    search: async () => { searches++; return [] }, request: async () => ({ choices: [{ message: { content: '["format"]' } }] }) })
  await service.save({ enabled: true, provider: 'compatible', baseUrl: 'https://api.example.invalid', model: 'fixture', key: 'test-key', searchProvider: 'none' })
  await service.saveSearch({ searchProvider: 'tavily', searchKey: 'test-search-key' })
  await service.setEnabled(true, (await service.settings()).consentScope)
  for (let index = 0; index < 2; index++) {
    const result = await service.analyzeAutomatic(target)
    assert.match(result.text, /Example Adventure.*启动程序/)
    assert.equal(result.search.status, 'no-results')
    assert.equal(result.grounded, false)
    assert.equal(result.cached, false)
  }
  assert.equal(searches, 2)
})

test('Changing identity metadata during AI analysis rejects the old explanation', async t => {
  const { root, target } = await game(t)
  const encryption = { isEncryptionAvailable: () => true, encryptString: value => Buffer.from(value), decryptString: value => value.toString() }
  const service = createAiService({ directory: root, encryption, request: async () => {
    await fs.writeFile(path.join(root, 'www/data/System.json'), JSON.stringify({ gameTitle: 'Changed During Analysis' }))
    return { choices: [{ message: { content: 'Old game explanation' } }] }
  } })
  await service.save({ enabled: true, provider: 'compatible', baseUrl: 'https://api.example.invalid', model: 'fixture', key: 'test-key', searchProvider: 'none' })
  await service.setEnabled(true, (await service.settings()).consentScope)
  await assert.rejects(service.analyzeAutomatic(target), /发生变化/)
})

test('Adjacent but unrelated downloads, other app launchers and missing runtime markers do not inherit product ownership', async t => {
  const { root } = await game(t)
  const unrelated = await write(root, 'another.exe', versionPe({ ProductName: 'Blender', CompanyName: 'Blender Foundation' }))
  const note = await write(root, 'personal-note.txt', 'PRIVATE PERSONAL CONTENT')
  assert.equal(await collectProductContext(unrelated, 'file'), null)
  assert.equal(await collectProductContext(note, 'file'), null)
  assert.equal((await inspectRecognition(unrelated)).explanation.owner, 'Blender')
  await fs.unlink(path.join(root, 'nw.dll'))
  assert.equal(await collectProductContext(path.join(root, 'game.exe'), 'file'), null)
})

test('Product conflicts are shown instead of choosing a name or granting deletion permission', async t => {
  const { root, target } = await game(t)
  await fs.writeFile(target, versionPe({ ProductName: 'Other App', CompanyName: 'Other Vendor' }))
  const item = await createFileInspector().inspect(target, 1)
  const features = await createAiService({ directory: root }).preview(target)
  assert.equal(item.identityConflict, true)
  assert.equal(features.recognitionTier, 'conflicting-evidence')
  assert.match(item.what, /不一致/)
  assert.equal(item.canDelete, false)
})

test('Private packaged application titles stay local while their role can still reach AI', async t => {
  const root = await fixture(t)
  const target = await write(root, 'game.exe', versionPe({ ProductName: 'NW.js' }))
  await write(root, 'nw.dll', 'runtime')
  await write(root, 'web/index.html', 'SECRET-BODY')
  await write(root, 'package.json', JSON.stringify({ private: true, name: 'Secret Team Tool', main: 'web/index.html' }))
  const local = await createFileInspector().inspect(target, 1)
  assert.equal(local.owner, 'Secret Team Tool')
  const features = await createAiService({ directory: root }).preview(target)
  assert.equal(features.software, '未确定')
  assert.doesNotMatch(JSON.stringify(features), /Secret Team Tool|SECRET-BODY/)
  assert.match(features.localDescription, /启动程序/)
})

test('Unity product identity is bound to its own Data directory and runtime markers', async t => {
  const root = await fixture(t)
  const target = await write(root, 'TestGame.exe', versionPe({ ProductName: 'Unity Player' }))
  await write(root, 'UnityPlayer.dll', 'runtime')
  await write(root, 'TestGame_Data/globalgamemanagers', 'do not read game assets')
  await write(root, 'TestGame_Data/app.info', 'Example Studio\nTest Adventure\nSECRET-EXTRA-LINE')
  assert.equal((await inspectRecognition(target)).explanation.owner, 'Test Adventure')
  const other = await write(root, 'OtherGame.exe', versionPe({ ProductName: 'Other Product' }))
  assert.equal(await collectProductContext(other, 'file'), null)
})

test('Steam manifests use the exact installation directory, not the launcher or a similar folder', async t => {
  const root = await fixture(t)
  const target = await write(root, 'SteamLibrary/steamapps/common/ExampleGame/resources/part.dat', 'resource')
  await write(root, 'SteamLibrary/steamapps/appmanifest_123.acf', '"AppState" { "name" "Example Game" "installdir" "ExampleGame" "LastOwner" "SECRET-STEAM-OWNER" }')
  const identity = await collectProductContext(target, 'file')
  assert.equal(identity.name, 'Example Game')
  assert.doesNotMatch(JSON.stringify(identity), /SECRET-STEAM/)
  const other = await write(root, 'SteamLibrary/steamapps/common/ExampleGame Copy/part.dat', 'resource')
  assert.equal(await collectProductContext(other, 'file'), null)
})

test('Displayed rows use the same conclusions as inspection and AI, without per-file full scans', async t => {
  const { root, target } = await game(t), stat = await fs.lstat(target)
  const [row] = await enrichRecognitionRows([{ path: target, name: 'game.exe', kind: 'file', bytes: stat.size, mtimeMs: stat.mtimeMs, canDelete: false }])
  const item = await createFileInspector().inspect(target, 1), features = await createAiService({ directory: root }).preview(target)
  assert.equal(row.summary, item.what)
  assert.equal(row.summary, features.localDescription)
  assert.equal(row.canDelete, false)
  const stale = { path: target, bytes: stat.size + 1, summary: 'stale', canDelete: false }
  assert.equal((await enrichRecognitionRows([stale]))[0], stale)
  assert.equal((await enrichRecognitionRows([stale], { maxItems: 0 }))[0], stale)
})

function recycleRecord(originalPath, bytes) {
  const text = Buffer.from(originalPath + '\0', 'utf16le'), record = Buffer.alloc(28 + text.length)
  record.writeBigInt64LE(2n, 0); record.writeBigInt64LE(BigInt(bytes), 8)
  record.writeBigInt64LE((BigInt(Date.now() - 10000) + 11644473600000n) * 10000n, 16)
  record.writeUInt32LE(text.length / 2, 24); text.copy(record, 28)
  return record
}

test('Recycle payloads recover matched original names without reading the original file or leaking private locations', async t => {
  const root = await fixture(t), relative = '$RECYCLE.BIN/S-1-5-21-111-222-333-1001/$RABC123.rar'
  const target = await write(root, relative, Buffer.from('526172211a070100', 'hex'))
  const metadata = path.join(path.dirname(target), '$IABC123.rar'), original = 'D:\\私人资料\\我的备份.rar'
  await fs.writeFile(metadata, recycleRecord(original, 8))
  const item = await createFileInspector().inspect(target, 1)
  assert.equal(item.recycleIdentity.originalPath, original)
  assert.match(item.what, /我的备份\.rar/)
  assert.match(item.what, /回收站/)
  assert.equal(item.canDelete, false)
  const features = await createAiService({ directory: root }).preview(target)
  assert.equal(features.kind, 'archive')
  assert.doesNotMatch(JSON.stringify(features), /私人资料|我的备份|ABC123|S-1-5-21/)
  await fs.writeFile(metadata, recycleRecord(original, 9))
  assert.equal(await recycleIdentity(target, await fs.lstat(target)), null)
})

test('A same-name extracted application only suggests archive identity and never proves encrypted contents', async t => {
  const root = await fixture(t)
  const target = await write(root, 'transfer.rar', Buffer.from('526172211a070100', 'hex'))
  await write(root, 'transfer/nw.dll', 'runtime')
  await write(root, 'transfer/www/js/rpg_core.js', 'runtime')
  await write(root, 'transfer/www/data/System.json', JSON.stringify({ gameTitle: 'Example Adventure', apiKey: 'SECRET-KEY' }))
  const result = await inspectRecognition(target)
  assert.equal(result.explanation.productIdentity.nameStatus, 'inferred')
  assert.match(result.explanation.what, /可能是.*Example Adventure/)
  assert.match(result.explanation.what, /没有直接核实包内内容/)
  assert.ok(result.explanation.recognitionConfidence <= 0.75)
  assert.ok(result.signature.readBytes <= HEADER_LIMIT)
  const other = await write(root, 'other.rar', Buffer.from('526172211a070100', 'hex'))
  assert.notEqual((await inspectRecognition(other)).explanation.owner, 'Example Adventure')
})

test('Oversized, broken, traversing and symlinked metadata cannot become product evidence', async t => {
  const root = await fixture(t), target = await write(root, 'game.exe', versionPe({ ProductName: 'NW.js' }))
  await write(root, 'nw.dll', 'runtime')
  await write(root, 'package.json', JSON.stringify({ name: 'Forbidden App', main: '../outside.html' }))
  assert.equal(await collectProductContext(target, 'file'), null)
  await write(root, 'www/js/rpg_core.js', 'runtime')
  await write(root, 'www/data/System.json', JSON.stringify({ gameTitle: 'Forbidden App', padding: 'x'.repeat(300000) }))
  assert.equal(await collectProductContext(target, 'file'), null)
  await fs.unlink(path.join(root, 'www/data/System.json'))
  const outside = await write(root, 'outside.json', JSON.stringify({ gameTitle: 'Linked App' }))
  try { await fs.symlink(outside, path.join(root, 'www/data/System.json')) }
  catch (error) { if (error.code === 'EPERM') return; throw error }
  assert.equal(await collectProductContext(target, 'file'), null)
})
