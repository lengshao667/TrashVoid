const test = require('node:test')
const assert = require('node:assert/strict')
const { publicNameClues } = require('./public-name-clues')
const { publicFeatures } = require('./ai-features')
const { searchQuery } = require('./web-search')

test('Technical English names become bounded public clues for translation and search', () => {
  assert.deepEqual(publicNameClues('D:\\BaiduNetdiskDownload', 'folder'), ['baidu', 'netdisk', 'download'])
  assert.deepEqual(publicNameClues('D:\\D3DGraphics_ushaderprecache.tmp', 'file'), ['d3d', 'graphics', 'ushaderprecache'])
  const features = publicFeatures('D:\\BaiduNetdiskDownload', { type: 'folder' })
  assert.deepEqual(features.publicNameClues, ['baidu', 'netdisk', 'download'])
  assert.match(searchQuery(features), /baidu.*netdisk.*download/)
  assert.deepEqual(publicNameClues('C:\\Program Files\\Cisco Packet Tracer 7.1.1', 'folder'), ['cisco', 'packet', 'tracer'])
  assert.match(searchQuery(publicFeatures('C:\\Program Files\\Cisco Packet Tracer 7.1.1', { type: 'folder' })), /cisco.*packet.*tracer/)
})

test('Private, UUID and hash-like names are never promoted to AI clues', () => {
  for (const target of ['D:\\private-user\\MySecretProduct.exe', 'D:\\secret-record.bin', 'D:\\1234567890abcdef1234567890abcdef.tmp', 'D:\\00000000-0000-0000-0000-000000000000.dat']) {
    assert.deepEqual(publicNameClues(target, 'file'), [])
    assert.doesNotMatch(JSON.stringify(publicFeatures(target)), /MySecretProduct|secret-record|1234567890abcdef|00000000-0000/)
  }
})

test('Short personal names and numeric identifiers are not treated as public technical terms', () => {
  for (const name of ['John', 'Amy', 'Room1024', 'Bob1989']) assert.deepEqual(publicNameClues(`D:\\${name}`, 'folder'), [])
})

test('Curated compound directory identifiers remain intact and never accept private prefixes', () => {
  for (const name of ['.ipynb_checkpoints', '__pycache__', 'node_modules', '.ghcp-appmod']) {
    assert.deepEqual(publicNameClues('D:\\PrivateFixture\\' + name, 'folder'), [name])
    assert.ok(!publicNameClues('D:\\PrivateFixture\\my-' + name, 'folder').includes(name))
  }
})
