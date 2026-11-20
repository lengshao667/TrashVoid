const test = require('node:test')
const assert = require('node:assert/strict')
const { canOfferLargeDeletion, createLargeFileManager } = require('./large-file-manager')

const movie = { id: 'large-0', name: 'movie.mp4', path: 'D:\\Downloads\\movie.mp4', bytes: 3 * 1024 ** 3, mtimeMs: 1000, risk: 'caution', explanationKind: 'media-file' }
function fixture({ failCacheClear = false } = {}) {
  let clock = 10000, apps = [], exclusions = [], deleted = [], changed = 0, rejectValidation = false
  const findLargeFiles = async () => ({ items: [movie, { ...movie, id: 'system', path: 'C:\\Windows\\system.img' },
    { ...movie, id: 'application', path: 'D:\\Apps\\Example\\video.mp4' },
    { ...movie, id: 'database', path: 'D:\\Downloads\\backup.bak', explanationKind: 'database' }], scannedFiles: 100, partial: false })
  const manager = createLargeFileManager({ findLargeFiles, listRegisteredApps: async () => apps, listExclusions: async () => exclusions,
    validateDeletion: async (item, _exclusions, _apps, options) => { if (rejectValidation) throw Error('文件已变化'); assert.equal(item.kind, 'file'); assert.equal(item.mtimeMs, movie.mtimeMs); assert.equal(options.details, true); return { target: item.path, fileIdentity: { dev: '1', ino: '2', ctimeMs: 3 } } },
    trashItem: async (path, identity) => { assert.deepEqual(identity, { dev: '1', ino: '2', ctimeMs: 3 }); deleted.push(path) }, onChanged: async () => { changed++; if (failCacheClear) throw Error('cache unavailable') }, now: () => clock })
  return { manager, deleted, getChanged: () => changed, setApps: value => { apps = value }, setExclusions: value => { exclusions = value }, expire: () => { clock += 11 * 60 * 1000 }, changeFile: () => { rejectValidation = true } }
}

test('only ordinary large files outside installed and protected locations can be selected', () => {
  assert.equal(canOfferLargeDeletion(movie, [], []), true)
  for (const item of [{ ...movie, path: 'C:\\Windows\\win.dat' }, { ...movie, path: 'C:\\Users\\u\\AppData\\Local\\test.mp4' },
    { ...movie, path: 'D:\\Games\\steamapps\\common\\game\\cutscene.mp4' }, { ...movie, path: 'D:\\Downloads\\tool.exe' },
    { ...movie, explanationKind: 'unknown' }, { ...movie, explanationKind: 'database' }, { ...movie, risk: 'forbidden' },
    { ...movie, mtimeMs: undefined }]) assert.equal(canOfferLargeDeletion(item, [], []), false)
  assert.equal(canOfferLargeDeletion({ ...movie, path: 'D:\\Apps\\Example\\video.mp4' }, [{ location: 'D:\\Apps\\Example' }], []), false)
  assert.equal(canOfferLargeDeletion(movie, [], [{ path: 'D:\\Downloads' }]), false)
})

test('A large-file deletion cannot proceed without a validated identity', async () => {
  const manager = createLargeFileManager({ findLargeFiles: async () => ({ items: [movie] }), listRegisteredApps: async () => [], listExclusions: async () => [],
    validateDeletion: async () => ({ target: movie.path }), trashItem: async () => assert.fail('missing identity must not be recycled') })
  const result = await manager.find('D:', 7)
  await assert.rejects(manager.trash(result.token, movie.id, 7), /无法确认文件身份/)
})

test('file result needs matching owner, token, fresh metadata and confirmation before recycle operation', async () => {
  const f = fixture(); f.setApps([{ location: 'D:\\Apps\\Example' }])
  const scan = await f.manager.find('D:', 7)
  assert.equal(scan.items[0].canDelete, true)
  assert.equal(scan.items.slice(1).every(item => item.canDelete === false), true)
  assert.equal(scan.items[0].mtimeMs, undefined)
  await assert.rejects(f.manager.trash(scan.token, movie.id, 8), /过期/)
  await assert.rejects(f.manager.trash(scan.token, 'system', 7), /不能直接/)
  assert.deepEqual(f.deleted, [])
  assert.equal((await f.manager.trash(scan.token, movie.id, 7)).success, true)
  assert.deepEqual(f.deleted, [movie.path]); assert.equal(f.getChanged(), 1)
  await assert.rejects(f.manager.trash(scan.token, movie.id, 7), /不能直接/)
})

test('rescan invalidates old token, expiration and changing file or ownership prevent deletion', async () => {
  const f = fixture(), first = await f.manager.find('D:', 7)
  await f.manager.find('D:', 7)
  await assert.rejects(f.manager.trash(first.token, movie.id, 7), /过期/)
  let current = await f.manager.find('D:', 7)
  f.setExclusions([{ path: 'D:\\Downloads' }])
  await assert.rejects(f.manager.trash(current.token, movie.id, 7), /归属已变化/)
  f.setExclusions([])
  current = await f.manager.find('D:', 7)
  f.changeFile()
  await assert.rejects(f.manager.trash(current.token, movie.id, 7), /文件已变化/)
  current = await f.manager.find('D:', 7)
  f.expire()
  await assert.rejects(f.manager.trash(current.token, movie.id, 7), /过期/)
  assert.deepEqual(f.deleted, []); assert.equal(f.getChanged(), 0)
})

test('registration appearing after the scan blocks a formerly eligible file', async () => {
  const f = fixture(), scan = await f.manager.find('D:', 7)
  f.setApps([{ location: 'D:\\Downloads' }])
  await assert.rejects(f.manager.trash(scan.token, movie.id, 7), /归属已变化/)
  assert.deepEqual(f.deleted, [])
})

test('Paged results refresh a large ignore list before every deletion decision', async () => {
  let exclusions = Array.from({ length: 1000 }, (_, i) => ({ path: `D:\\Synthetic\\ignored-${i}` }))
  const manager = createLargeFileManager({
    findLargeFiles: async () => ({ items: [movie], total: 1, loadPage: async () => ({ total: 1, items: [movie] }) }),
    listRegisteredApps: async () => [], listExclusions: async () => exclusions
  })
  const scan = await manager.find('D:', 7)
  assert.equal(scan.items[0].canDelete, true)
  exclusions = [...exclusions, { path: 'D:\\Downloads' }]
  assert.equal((await manager.page(scan.token, 0, 7)).items[0].canDelete, false)
  exclusions = exclusions.slice(0, -1)
  assert.equal((await manager.page(scan.token, 0, 7)).items[0].canDelete, true)
})

test('a successful recycle operation is reported even if clearing an old scan cache fails', async () => {
  const f = fixture({ failCacheClear: true }), scan = await f.manager.find('D:', 7)
  assert.equal((await f.manager.trash(scan.token, movie.id, 7)).success, true)
  assert.deepEqual(f.deleted, [movie.path])
})

test('Expired result pages release their source even without another search', async () => {
  let clock = 0, disposed = 0
  const manager = createLargeFileManager({ now: () => clock,
    findLargeFiles: async () => ({ items: [], dispose: () => { disposed++ } }),
    listRegisteredApps: async () => [], listExclusions: async () => [] })
  await manager.find('C:', 1); manager.expire(); assert.equal(disposed, 0)
  clock = 11 * 60000; manager.expire(); assert.equal(disposed, 1)
  manager.expire(); manager.clear(); assert.equal(disposed, 1)
})

test('Clearing results invalidates tokens immediately and waits for every source even if one fails', async () => {
  const closed = Promise.withResolvers(); let runs = 0, finished = false
  const manager = createLargeFileManager({ findLargeFiles: async () => ({ items: [], dispose: ++runs === 1
    ? async () => { throw Error('first source failed') }
    : async () => { await closed.promise; finished = true } }), listRegisteredApps: async () => [], listExclusions: async () => [] })
  await manager.find('C:', 1); await manager.find('D:', 2)
  let returned = false
  const stopped = manager.clear().finally(() => { returned = true })
  const rejected = assert.rejects(stopped, /first source failed/)
  assert.equal(manager.completed(1, 'C:'), null); assert.equal(manager.completed(2, 'D:'), null)
  await new Promise(resolve => setImmediate(resolve)); assert.equal(returned, false)
  closed.resolve(); await rejected; assert.equal(finished, true)
})
