const test = require('node:test')
const assert = require('node:assert/strict')
const { storageContext, setStorageRoots, storageRoots, refreshStorageRoots } = require('./cloud-storage')
const { fileActionPolicy } = require('./file-action-policy')
const { explainFile } = require('./file-explainer')
test.afterEach(() => setStorageRoots([]))

test('Known cloud directory names receive conservative protection without claiming active sync', () => {
  for (const target of ['D:\\Google Drive\\My Drive\\photo.jpg', 'D:\\iCloudDrive\\photo.jpg', 'G:\\My Drive\\photo.jpg', 'C:\\Users\\User\\OneDrive - Company\\photo.jpg']) {
    const result = explainFile({ path: target, type: 'file' })
    assert.equal(result.kind, 'cloud-data')
    assert.match(result.what, /可能.*尚未确认/)
    assert.equal(fileActionPolicy({ path: target, kind: 'file', bytes: 1, mtimeMs: 1 }, { apps: [], exclusions: [] }).canDelete, false)
  }
  assert.equal(storageContext('D:\\Google Drive Notes\\photo.jpg'), null)
  assert.equal(storageContext('D:\\iCloudDriverBackup\\photo.jpg'), null)
})
test('Actual sync roots protect arbitrary user-chosen names but not neighbouring folders', () => {
  setStorageRoots([{ path: 'D:\\Work Archive', kind: 'cloud' }])
  assert.equal(storageContext('d:\\work archive\\photo.jpg').confidence, 0.99)
  assert.match(storageContext('D:\\Work Archive\\photo.jpg').contextEvidence, /实际同步目录/)
  assert.equal(storageContext('D:\\Work Archive Copy\\photo.jpg'), null)
  const decision = fileActionPolicy({ path: 'D:\\Work Archive\\photo.jpg', bytes: 1, mtimeMs: 1 }, { apps: [], exclusions: [] })
  assert.equal(decision.canDelete, false)
  assert.notEqual(decision.contentKind, 'system')
})
test('Mapped network drives and UNC paths are distinct from local cloud and system content', () => {
  setStorageRoots([{ path: 'Z:\\', kind: 'network' }])
  assert.equal(storageContext('Z:\\project\\photo.jpg').kind, 'remote-data')
  assert.equal(storageContext('\\\\server\\share\\photo.jpg').kind, 'remote-data')
  assert.equal(storageContext('Y:\\project\\photo.jpg'), null)
  assert.equal(fileActionPolicy({ path: 'Z:\\project\\photo.jpg', bytes: 1, mtimeMs: 1 }, { apps: [], exclusions: [] }).canDelete, false)
})
test('Malformed and overly broad cloud roots cannot turn an entire local disk into sync storage', () => {
  setStorageRoots([{ path: 'C:\\', kind: 'cloud' }, { path: 'relative', kind: 'cloud' }, { path: 'D:\\Product', kind: 'system' }])
  assert.deepEqual(storageRoots(), [])
})
test('Read-only storage-root refresh is cached, refreshable, and preserves known roots on failure', async () => {
  let calls = 0, now = 100000
  const reader = async () => { calls++; return [{ path: 'D:\\ActualSync', kind: 'cloud' }] }
  await refreshStorageRoots({ force: true, reader, now: () => now })
  await refreshStorageRoots({ reader, now: () => now }); assert.equal(calls, 1)
  now += 31000
  await refreshStorageRoots({ reader, now: () => now }); assert.equal(calls, 2)
  await assert.rejects(refreshStorageRoots({ force: true, reader: async () => { throw Error('read error') } }))
  assert.equal(storageContext('D:\\ActualSync\\file.txt').kind, 'cloud-data')
})
