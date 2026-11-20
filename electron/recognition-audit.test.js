const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { readFileSignature, HEADER_LIMIT } = require('./file-signature')
const { inspectRecognition } = require('./recognition-engine')
const { layeredDescription } = require('./recognition-evidence')
const { publicFeatures } = require('./ai-features')
const { createFileInspector } = require('./file-inspector')
const { fileActionPolicy } = require('./file-action-policy')
const { explainFile } = require('./file-explainer')
const { pe, zip, zipWithComment, bmp, compound } = require('../scripts/fixtures/signatures.cjs')

async function fixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'tv-recognition-audit-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  return async (name, bytes) => {
    const target = path.join(root, name)
    await fs.mkdir(path.dirname(target), { recursive: true })
    await fs.writeFile(target, bytes)
    return target
  }
}

test('Conflicting headers cannot unlock application resources protected by their role', () => {
  for (const role of ['program-resource', 'executable']) {
    for (const formatKind of ['media-file', 'document', 'archive']) {
      const description = layeredDescription({ kind: role, what: '应用组件', result: '请通过应用管理' },
        { status: 'verified', formatKind, formatLabel: '测试格式' })
      assert.equal(description.roleKind, role, `${role}/${formatKind}`)
      assert.equal(fileActionPolicy({ path: 'D:\\Data\\component.pak', kind: 'file', bytes: 128,
        mtimeMs: 1, roleKind: description.roleKind, formatKind }, { apps: [], exclusions: [] }).canDelete, false)
    }
  }
})

test('AI features preserve the same evidence tier and confidence as local recognition', async t => {
  const write = await fixture(t)
  const target = await write('notes.log', Buffer.from('ordinary log content, not a verified binary format'))
  const result = await inspectRecognition(target)
  const features = publicFeatures(target, { type: 'file', signature: result.signature,
    recognitionEvidence: result.recognitionEvidence, resolvedExplanation: result.explanation })
  assert.equal(features.recognitionConfidence, result.explanation.recognitionConfidence)
  assert.equal(features.recognitionTier, result.explanation.recognitionTier)
  assert.ok(features.recognitionConfidence <= 0.89)
  assert.ok(result.signature.readBytes > 0)
  assert.ok(result.explanation.evidence.some(line => /有限文件头/.test(line)))
  assert.ok(result.explanation.evidence.every(line => !/未读取文件内容/.test(line)))
})

test('Path-based reclassification recomputes the offline evidence tier', () => {
  const result = explainFile({ path: 'D:\\Project\\.ssh\\unrecognized.bin', type: 'file' })
  assert.equal(result.kind, 'security-data')
  assert.equal(result.recognitionTier, 'local-context')
  assert.ok(result.recognitionConfidence <= 0.89)
})

test('An application ancestor does not turn an arbitrary child folder into an application', () => {
  const result = explainFile({ path: 'D:\\TrashVoid\\private-person', type: 'folder' })
  assert.notEqual(result.kind, 'application-folder')
  const features = publicFeatures('D:\\TrashVoid\\private-person', { type: 'folder', resolvedExplanation: {
    ...result, what: 'private-person 的具体用途尚未确认。'
  } })
  assert.doesNotMatch(JSON.stringify(features), /private-person/)
})

test('A source-project manifest does not inherit application ownership from workspace names', () => {
  const target = 'C:\\Users\\u\\Documents\\Codex\\my-project\\package.json'
  const result = explainFile({ path: target, type: 'file' })
  assert.equal(result.kind, 'software-config')
  assert.match(result.what, /Node.js 项目清单/)
  assert.doesNotMatch(result.what, /Codex/)
  assert.equal(result.owner, '')
})

test('The visible inspector and AI retain the resolved plugin purpose over a product-name overview', async t => {
  const write = await fixture(t)
  const target = await write(path.join('plugins', 'Steam.exe'), pe(false))
  const result = await inspectRecognition(target)
  const item = await createFileInspector().inspect(target, 1)
  const features = publicFeatures(target, { type: 'file', signature: result.signature,
    recognitionEvidence: result.recognitionEvidence, resolvedExplanation: result.explanation })
  assert.match(result.explanation.what, /插件/)
  assert.equal(item.what, result.explanation.what)
  assert.match(item.impact, /功能会失效|可能打不开/)
  assert.doesNotMatch(item.impact, /建议/u)
  assert.ok(item.advice && !/可以清|可以删/u.test(item.advice))
  assert.equal(features.localDescription, result.explanation.what)
})

test('Verified application ownership does not hide a separately verified actual format', () => {
  const result = layeredDescription({ source: 'verified-context', confidence: 0.99,
    kind: 'program-resource', what: '某游戏的资源文件', result: '通过游戏管理' },
  { status: 'verified', formatKind: 'media-file', formatLabel: 'PNG 图片' })
  assert.equal(result.roleKind, 'program-resource')
  assert.match(result.what, /游戏.*PNG/)
})

test('BMP detection validates DIB fields and file bounds, not only the BM prefix', async t => {
  const write = await fixture(t)
  const noDib = Buffer.alloc(64); noDib.write('BM'); noDib.writeUInt32LE(14, 10)
  const outside = bmp(); outside.writeUInt32LE(100000, 10)
  const planes = bmp(); planes.writeUInt16LE(0, 26)
  for (const [name, data] of [['no-dib', noDib], ['outside', outside], ['planes', planes]]) {
    assert.equal((await readFileSignature(await write(name + '.bmp', data))).formatKind, null, name)
  }
  assert.equal((await readFileSignature(await write('real.bmp', bmp()))).formatLabel, 'BMP 位图')
})

test('OLE storage names and invalid header geometry cannot impersonate document streams', async t => {
  const write = await fixture(t)
  const storage = compound(['WordDocument']); storage.writeUInt8(1, 1024 + 128 + 66)
  const invalid = compound(['WordDocument']); invalid.writeUInt16LE(2, 26)
  for (const [name, data] of [['storage', storage], ['version', invalid]]) {
    assert.equal((await readFileSignature(await write(name + '.bin', data))).formatKind, null, name)
  }
  assert.equal((await readFileSignature(await write('real.doc', compound(['WordDocument'])))).formatKind, 'document')
})

test('ZIP comments cannot supply a fake central directory and split archives stay unclassified', async t => {
  const write = await fixture(t)
  const data = zipWithComment('sample.txt', 16, 400)
  const end = data.length - 422
  const fake = zip('word/document.xml'), fakeEnd = fake.length - 22
  const central = fake.subarray(fake.readUInt32LE(fakeEnd + 16), fakeEnd)
  central.copy(data, end + 22)
  data.writeUInt32LE(central.length, end + 12)
  data.writeUInt32LE(end + 22, end + 16)
  assert.equal((await readFileSignature(await write('comment-spoof.zip', data))).formatKind, 'archive')
  const multiDisk = zip('word/document.xml'); multiDisk.writeUInt16LE(1, multiDisk.length - 22 + 4)
  assert.equal((await readFileSignature(await write('multi-disk.zip', multiDisk))).formatKind, 'archive')
})

test('Maximum-length ZIP comments are recognized within the existing read budget', async t => {
  const write = await fixture(t)
  const result = await readFileSignature(await write('long-comment.docx', zipWithComment('word/document.xml', 200000, 65535)))
  assert.equal(result.formatKind, 'document')
  assert.ok(result.readBytes <= HEADER_LIMIT)
})

test('A registry-hive file format alone is not proof of a live Windows system component', async t => {
  const write = await fixture(t)
  const result = await readFileSignature(await write('registry-backup.bin', Buffer.concat([Buffer.from('regf'), Buffer.alloc(124)])))
  assert.equal(result.formatKind, 'software-config')
  assert.match(result.formatLabel, /注册表/)
})
