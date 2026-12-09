const test = require('node:test')
const assert = require('node:assert/strict')
const fsp = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { trashSafeItems, selectDuplicateFilesToTrash } = require('./cleanup-engine')

test('Cleanup rechecks the validated identity at the recycle boundary', async t => {
  const root = await fsp.mkdtemp(path.join(os.tmpdir(), 'tv-cleanup-recycle-race-'))
  t.after(() => fsp.rm(root, { recursive: true, force: true }))
  const { recycleWithCheckedFallback } = require('./safe-recycle')
  const { fileIdentity, statTimeMs } = require('./file-operation-guard')
  for (const withSnapshot of [false, true]) {
    const target = path.join(root, `cache-${withSnapshot}.tmp`), original = target + '.original'
    await fsp.writeFile(target, 'original')
    const stat = await fsp.lstat(target, { bigint: true })
    const item = { id: String(withSnapshot), path: target, risk: 'safe', type: 'cache', itemKind: 'file',
      ...(withSnapshot ? { bytes: Number(stat.size), mtimeMs: statTimeMs(stat, 'mtime'), fileIdentity: fileIdentity(stat) } : {}) }
    let primaryCalls = 0
    const result = await trashSafeItems([item], async (actual, expectedIdentity) => {
      await fsp.rename(actual, original); await fsp.writeFile(actual, 'replacement')
      await recycleWithCheckedFallback(actual, async () => { primaryCalls++ }, async () => assert.fail('fallback must not run'), { expectedIdentity })
    })
    assert.equal(result.count, 0); assert.equal(result.failed, 1); assert.equal(primaryCalls, 0)
    assert.match(result.results[0].reason, /文件已经变化/)
    assert.equal(await fsp.readFile(target, 'utf8'), 'replacement')
    assert.equal(await fsp.readFile(original, 'utf8'), 'original')
  }
})

test('Cleanup updates the index in batches while retaining successful paths after failures', async t => {
  const root = await fsp.mkdtemp(path.join(os.tmpdir(), 'trashvoid-cleanup-batch-'))
  t.after(() => fsp.rm(root, { recursive: true, force: true }))
  const items = await Promise.all(Array.from({ length: 15 }, async (_, i) => {
    const target = path.join(root, `cache-${i}.tmp`)
    await fsp.writeFile(target, 'cache')
    return { id: String(i), path: target, risk: 'safe', type: 'cache', itemKind: 'file' }
  }))
  const updates = []
  const result = await trashSafeItems(items, async target => {
    if (target === items[7].path) throw Error('busy')
  }, undefined, { afterTrash: async paths => updates.push([...paths]) })
  assert.equal(result.count, 14)
  assert.equal(result.failed, 1)
  assert.equal(updates.length, 1)
  assert.deepEqual(new Set(updates.flat()), new Set(items.filter((_, i) => i !== 7).map(item => item.path)))
})

test('Cleanup flushes completed moves to the index when cancellation stops the batch', async t => {
  const root = await fsp.mkdtemp(path.join(os.tmpdir(), 'trashvoid-cleanup-cancel-'))
  t.after(() => fsp.rm(root, { recursive: true, force: true }))
  const items = await Promise.all(['one', 'two'].map(async id => {
    const target = path.join(root, `${id}.tmp`)
    await fsp.writeFile(target, 'cache')
    return { id, path: target, risk: 'safe', type: 'cache', itemKind: 'file' }
  }))
  let checks = 0
  const updates = []
  const result = await trashSafeItems(items, async () => {}, undefined, {
    shouldContinue: async () => ++checks <= 2,
    afterTrash: async paths => updates.push(...paths)
  })
  assert.equal(result.cancelled, true)
  assert.equal(result.count, 1)
  assert.deepEqual(updates, [items[0].path])
})

test('Native recycle batches preserve selection, per-file failure and cancellation boundaries', async t => {
  const root = await fsp.mkdtemp(path.join(os.tmpdir(), 'trashvoid-native-batch-test-'))
  t.after(() => fsp.rm(root, { recursive: true, force: true }))
  const { fileIdentity, statTimeMs } = require('./file-operation-guard')
  const items = await Promise.all(Array.from({ length: 260 }, async (_, index) => {
    const target = path.join(root, 'cache-' + index + '.tmp')
    await fsp.writeFile(target, 'fixture')
    const stat = await fsp.lstat(target, { bigint: true })
    return { id: String(index), path: target, risk: 'safe', type: 'cache', itemKind: 'file',
      bytes: Number(stat.size), mtimeMs: statTimeMs(stat), fileIdentity: fileIdentity(stat) }
  }))
  await fsp.writeFile(items[0].path, 'changed fixture')
  let cancelled = false
  const submitted = [], updated = []
  const result = await trashSafeItems(items, () => assert.fail('do not retry a submitted Windows operation'), undefined, {
    shouldContinue: async () => !cancelled,
    recycleBatch: async files => {
      submitted.push(...files.map(file => file.path))
      cancelled = true
      return files.map((_, index) => index === 0 ? 'permission' : 'recycled')
    },
    afterTrash: async paths => updated.push(...paths)
  })
  assert.deepEqual(submitted, items.slice(1, 128).map(item => item.path))
  assert.deepEqual(updated, submitted.slice(1))
  assert.equal(result.count, 126)
  assert.equal(result.failed, 1)
  assert.equal(result.skipped.length, 1)
  assert.equal(result.skipped[0].path, items[1].path)
  assert.equal(result.cancelled, true)
})

test('Cleanup reports progress once for every selected item', async (t) => {
  const tempRoot = await fsp.mkdtemp(path.join(os.tmpdir(), 'trashvoid-progress-'))
  const filePath = path.join(tempRoot, 'cache.tmp')
  await fsp.writeFile(filePath, 'cache')
  t.after(() => fsp.rm(tempRoot, { recursive: true, force: true }))

  const progress = []
  const result = await trashSafeItems([
    {
      id: 'safe-file',
      name: 'cache.tmp',
      path: filePath,
      risk: 'safe',
      type: 'cache',
      itemKind: 'file'
    },
    {
      id: 'blocked-file',
      name: 'important.dat',
      path: path.join(tempRoot, 'important.dat'),
      risk: 'caution',
      type: 'cache',
      itemKind: 'file'
    }
  ], async () => {}, (entry) => progress.push(entry))

  assert.equal(result.count, 1)
  assert.equal(result.failed, 1)
  assert.equal(result.results[0].name, 'cache.tmp')
  assert.equal(result.results[0].path, filePath)
  assert.deepEqual(progress.map(({ completed, total, itemId, status }) => ({ completed, total, itemId, status })), [
    { completed: 1, total: 2, itemId: 'safe-file', status: 'trashed' },
    { completed: 2, total: 2, itemId: 'blocked-file', status: 'blocked' }
  ])
})

test('Cleanup reports which children were moved when a container is only partly cleaned', async (t) => {
  const tempRoot = await fsp.mkdtemp(path.join(os.tmpdir(), 'trashvoid-partial-'))
  await fsp.writeFile(path.join(tempRoot, 'movable.tmp'), 'cache')
  await fsp.writeFile(path.join(tempRoot, 'busy.tmp'), 'cache')
  t.after(() => fsp.rm(tempRoot, { recursive: true, force: true }))

  const result = await trashSafeItems([{
    id: 'temp-container',
    name: '软件临时文件',
    path: tempRoot,
    risk: 'safe',
    type: 'cache'
  }], async (target) => {
    if (path.basename(target) === 'busy.tmp') throw new Error('busy')
  })

  assert.equal(result.count, 1)
  assert.equal(result.failed, 1)
  assert.deepEqual(result.results[0], {
    id: 'temp-container',
    name: '软件临时文件',
    path: tempRoot,
    status: 'partial',
    count: 1,
    bytes: 5,
    failed: 1,
    trashedPaths: [path.join(tempRoot, 'movable.tmp')]
  })
})

test('Container cleanup revalidates every child and skips directory links', async t => {
  const tempRoot = await fsp.mkdtemp(path.join(os.tmpdir(), 'trashvoid-container-boundary-'))
  const ruleRoot = path.join(tempRoot, 'Cache')
  const outsideRoot = path.join(tempRoot, 'Personal')
  await fsp.mkdir(ruleRoot)
  await fsp.mkdir(outsideRoot)
  const cacheFile = path.join(ruleRoot, 'cache.tmp')
  const personalFile = path.join(outsideRoot, 'personal.txt')
  await fsp.writeFile(cacheFile, 'cache')
  await fsp.writeFile(personalFile, 'personal')
  await fsp.symlink(outsideRoot, path.join(ruleRoot, 'linked-personal'), 'junction')
  t.after(() => fsp.rm(tempRoot, { recursive: true, force: true }))

  const trashed = []
  const result = await trashSafeItems([{
    id: 'cache-container',
    name: '缓存目录',
    path: ruleRoot,
    ruleId: 'test.cache',
    ruleRoot,
    risk: 'safe',
    type: 'cache'
  }], async target => trashed.push(target))

  assert.deepEqual(trashed, [cacheFile])
  assert.equal(result.count, 1)
  assert.equal(result.failed, 1)
  assert.equal(trashed.includes(personalFile), false)
})

test('Rule cleanup is blocked when the target escapes its scanned rule root', async (t) => {
  const tempRoot = await fsp.mkdtemp(path.join(os.tmpdir(), 'trashvoid-boundary-'))
  const ruleRoot = path.join(tempRoot, 'Cache')
  const outsidePath = path.join(tempRoot, 'personal.txt')
  await fsp.mkdir(ruleRoot)
  await fsp.writeFile(outsidePath, 'personal')
  t.after(() => fsp.rm(tempRoot, { recursive: true, force: true }))

  const trashed = []
  const result = await trashSafeItems([{
    id: 'escaped-rule-file',
    name: 'personal.txt',
    path: outsidePath,
    ruleId: 'test.cache',
    ruleRoot,
    risk: 'safe',
    type: 'cache',
    itemKind: 'file'
  }], async (target) => trashed.push(target))

  assert.equal(result.results[0].status, 'unsafe-path')
  assert.equal(result.count, 0)
  assert.deepEqual(trashed, [])
})

test('Rule cleanup allows a real file inside its scanned root and blocks a directory junction', async (t) => {
  const tempRoot = await fsp.mkdtemp(path.join(os.tmpdir(), 'trashvoid-realpath-'))
  const ruleRoot = path.join(tempRoot, 'Cache')
  const realFile = path.join(ruleRoot, 'safe.tmp')
  const outsideDirectory = path.join(tempRoot, 'Personal')
  const junctionPath = path.join(ruleRoot, 'linked-personal')
  await fsp.mkdir(ruleRoot)
  await fsp.mkdir(outsideDirectory)
  await fsp.writeFile(realFile, 'cache')
  await fsp.symlink(outsideDirectory, junctionPath, 'junction')
  t.after(() => fsp.rm(tempRoot, { recursive: true, force: true }))

  const trashed = []
  const result = await trashSafeItems([
    {
      id: 'valid-rule-file',
      name: 'safe.tmp',
      path: realFile,
      ruleId: 'test.cache',
      ruleRoot,
      risk: 'safe',
      type: 'cache',
      itemKind: 'file'
    },
    {
      id: 'linked-rule-directory',
      name: 'linked-personal',
      path: junctionPath,
      ruleId: 'test.cache',
      ruleRoot,
      risk: 'safe',
      type: 'cache',
      itemKind: 'directory'
    }
  ], async (target) => trashed.push(target))

  assert.deepEqual(result.results.map((item) => item.status), ['trashed', 'unsafe-path'])
  assert.deepEqual(trashed, [realFile])
})

test('Caution items require explicit confirmation before cleanup', async (t) => {
  const tempRoot = await fsp.mkdtemp(path.join(os.tmpdir(), 'trashvoid-caution-'))
  const filePath = path.join(tempRoot, 'old-backup.zip')
  await fsp.writeFile(filePath, 'backup')
  t.after(() => fsp.rm(tempRoot, { recursive: true, force: true }))

  const item = {
    id: 'caution-file',
    name: 'old-backup.zip',
    path: filePath,
    risk: 'caution',
    type: 'cache',
    itemKind: 'file'
  }
  const trashed = []

  const blocked = await trashSafeItems([item], async (target) => trashed.push(target))
  assert.equal(blocked.count, 0)
  assert.equal(blocked.failed, 1)
  assert.deepEqual(trashed, [])

  const confirmed = await trashSafeItems(
    [item],
    async (target) => trashed.push(target),
    undefined,
    { allowCaution: true }
  )
  assert.equal(confirmed.count, 1)
  assert.equal(confirmed.failed, 0)
  assert.deepEqual(trashed, [filePath])
})

test('Duplicate cleanup requires an explicit valid copy to keep', () => {
  const files = ['C:\\one\\copy.txt', 'D:\\two\\copy.txt', 'E:\\three\\copy.txt']

  assert.equal(selectDuplicateFilesToTrash(files, ''), null)
  assert.equal(selectDuplicateFilesToTrash(files, 'C:\\missing\\copy.txt'), null)
  assert.deepEqual(selectDuplicateFilesToTrash(files, files[1]), [files[0], files[2]])
})

test('Cleanup blocks a rule while its related software is running', async (t) => {
  const tempRoot = await fsp.mkdtemp(path.join(os.tmpdir(), 'trashvoid-running-'))
  const filePath = path.join(tempRoot, 'browser.cache')
  await fsp.writeFile(filePath, 'cache')
  t.after(() => fsp.rm(tempRoot, { recursive: true, force: true }))

  const trashed = []
  const result = await trashSafeItems([{
    id: 'browser-cache',
    name: 'browser.cache',
    path: filePath,
    risk: 'safe',
    type: 'cache',
    itemKind: 'file',
    requiresSoftwareClosed: true,
    processNames: ['browser.exe']
  }], async (target) => trashed.push(target), undefined, {
    runningProcessNames: new Set(['browser.exe'])
  })

  assert.equal(result.count, 0)
  assert.equal(result.results[0].status, 'software-running')
  assert.deepEqual(trashed, [])
})

test('Selected Edge and shader caches share silent recycle even while Edge runs', async t => {
  const root = await fsp.mkdtemp(path.join(os.tmpdir(), 'tv-running-cache-'))
  t.after(() => fsp.rm(root, { recursive: true, force: true }))
  const items = await Promise.all(['edge.web-cache', 'windows.directx-shader-cache', 'chrome.web-cache'].map(async ruleId => {
    const target = path.join(root, ruleId + '.tmp')
    await fsp.writeFile(target, 'cache')
    return { id: ruleId, ruleId, ruleRoot: root, path: target, itemKind: 'file', type: 'cache', risk: 'safe',
      requiresSoftwareClosed: true, processNames: ['msedge.exe'] }
  }))
  const fallback = () => assert.fail('must use silent recycle')
  const options = { runningProcessNames: new Set(['msedge.exe']), recycleBatch: async candidates => {
    assert.deepEqual(candidates.map(candidate => candidate.path), items.slice(0, 2).map(item => item.path))
    await fsp.unlink(candidates[0].path)
    return ['recycled', 'permission']
  } }
  const direct = await trashSafeItems(items, fallback, undefined, { ...options, deleteMode: 'direct', deleteItem: fallback })
  assert.deepEqual(direct.results.map(row => row.status), ['software-running', 'software-running', 'software-running'])
  const result = await trashSafeItems(items, fallback, undefined, options)
  assert.deepEqual(result.results.map(row => row.status), ['trashed', 'skipped', 'software-running'])
  assert.equal(result.skipped.length, 1)
  assert.equal(await fsp.readFile(items[1].path, 'utf8'), 'cache')
})

test('Cleanup rechecks the retention period before moving a rule file', async (t) => {
  const tempRoot = await fsp.mkdtemp(path.join(os.tmpdir(), 'trashvoid-age-recheck-'))
  const filePath = path.join(tempRoot, 'recent.tmp')
  await fsp.writeFile(filePath, 'cache')
  t.after(() => fsp.rm(tempRoot, { recursive: true, force: true }))

  const trashed = []
  const result = await trashSafeItems([{
    id: 'recent-rule-file',
    name: 'recent.tmp',
    path: filePath,
    ruleId: 'test.age',
    ruleRoot: tempRoot,
    ruleMinAgeHours: 24,
    risk: 'safe',
    type: 'cache',
    itemKind: 'file'
  }], async (target) => trashed.push(target))

  assert.equal(result.count, 0)
  assert.equal(result.failed, 1)
  assert.equal(result.results[0].status, 'too-new')
  assert.deepEqual(trashed, [])
})

test('Cleanup preserves a file refreshed while waiting to move it', async t => {
  const root = await fsp.mkdtemp(path.join(os.tmpdir(), 'trashvoid-age-race-')), target = path.join(root, 'cache.tmp')
  t.after(() => fsp.rm(root, { recursive: true, force: true }))
  await fsp.writeFile(target, 'fixture')
  const old = new Date(Date.now() - 48 * 60 * 60 * 1000); await fsp.utimes(target, old, old)
  const item = { id: 'fixture', path: target, ruleId: 'test.age', ruleRoot: root, ruleMinAgeHours: 24, risk: 'safe', type: 'cache', itemKind: 'file' }
  let checks = 0, moved = 0
  const result = await trashSafeItems([item], async () => { moved++ }, undefined, { shouldContinue: async () => {
    if (++checks === 2) { const now = new Date(); await fsp.utimes(target, now, now) }
    return true
  } })
  assert.equal(result.count, 0); assert.equal(result.results[0].status, 'too-new'); assert.equal(moved, 0)
  assert.equal(await fsp.readFile(target, 'utf8'), 'fixture')
})

test('Container cleanup preserves recent files and directories with an age limit', async t => {
  const root = await fsp.mkdtemp(path.join(os.tmpdir(), 'trashvoid-container-age-')), oldFile = path.join(root, 'old.tmp'), recent = path.join(root, 'recent.tmp'), nested = path.join(root, 'nested')
  t.after(() => fsp.rm(root, { recursive: true, force: true }))
  await fsp.writeFile(oldFile, 'old'); await fsp.writeFile(recent, 'recent'); await fsp.mkdir(nested)
  const old = new Date(Date.now() - 48 * 60 * 60 * 1000); await fsp.utimes(oldFile, old, old)
  const item = { id: 'fixture', path: root, ruleId: 'test.age', ruleRoot: root, ruleMinAgeHours: 24, risk: 'safe', type: 'cache' }
  const moved = [], result = await trashSafeItems([item], async target => { moved.push(target) })
  assert.equal(result.count, 1); assert.equal(result.results[0].failed, 2)
  assert.deepEqual(moved, [oldFile])
  assert.equal(await fsp.readFile(recent, 'utf8'), 'recent')
  assert.equal((await fsp.lstat(nested)).isDirectory(), true)
})

test('An old directory is not moved as a whole when a rule has a retention period', async t => {
  const root = await fsp.mkdtemp(path.join(os.tmpdir(), 'trashvoid-directory-age-')), folder = path.join(root, 'old-folder'), child = path.join(folder, 'recent.tmp')
  t.after(() => fsp.rm(root, { recursive: true, force: true }))
  await fsp.mkdir(folder); await fsp.writeFile(child, 'recent')
  const old = new Date(Date.now() - 48 * 60 * 60 * 1000); await fsp.utimes(folder, old, old)
  const item = { id: 'fixture', path: folder, ruleId: 'test.age', ruleRoot: root, ruleMinAgeHours: 24, risk: 'safe', type: 'cache', itemKind: 'directory' }
  let moved = 0
  const result = await trashSafeItems([item], async () => { moved++ })
  assert.equal(result.count, 0); assert.equal(result.results[0].status, 'blocked'); assert.equal(moved, 0)
  assert.match(result.results[0].reason, /文件夹.*保留/)
  assert.equal(await fsp.readFile(child, 'utf8'), 'recent')
  const withoutAgeLimit = await trashSafeItems([{ ...item, ruleMinAgeHours: 0 }], async () => { moved++ })
  assert.equal(withoutAgeLimit.count, 1); assert.equal(moved, 1)
  assert.equal(await fsp.readFile(child, 'utf8'), 'recent')
})

test('Cleanup blocks Windows update cache while a required service is running', async (t) => {
  const tempRoot = await fsp.mkdtemp(path.join(os.tmpdir(), 'trashvoid-service-gate-'))
  const filePath = path.join(tempRoot, 'update.cab')
  await fsp.writeFile(filePath, 'update')
  const oldTime = new Date(Date.now() - 48 * 60 * 60 * 1000)
  await fsp.utimes(filePath, oldTime, oldTime)
  t.after(() => fsp.rm(tempRoot, { recursive: true, force: true }))

  const trashed = []
  const result = await trashSafeItems([{
    id: 'windows-update-cache',
    name: 'update.cab',
    path: filePath,
    ruleId: 'windows.update-download-cache',
    ruleRoot: tempRoot,
    ruleMinAgeHours: 24,
    risk: 'caution',
    type: 'cache',
    itemKind: 'file',
    requiresServicesStopped: true,
    serviceNames: ['wuauserv', 'TrustedInstaller']
  }], async (target) => trashed.push(target), undefined, {
    allowCaution: true,
    runningServiceNames: new Set(['wuauserv'])
  })

  assert.equal(result.count, 0)
  assert.equal(result.failed, 1)
  assert.equal(result.results[0].status, 'service-running')
  assert.deepEqual(trashed, [])
})

test('Direct deletion reports deleted statuses without calling the recycle helper', async t => {
  const root = await fsp.mkdtemp(path.join(os.tmpdir(), 'tv-cleanup-direct-'))
  t.after(() => fsp.rm(root, { recursive: true, force: true }))
  const target = path.join(root, 'cache.tmp')
  await fsp.writeFile(target, 'cache')
  const trashed = [], deleted = []
  const result = await trashSafeItems([{ id: '1', path: target, risk: 'safe', type: 'cache', itemKind: 'file' }], async actual => {
    trashed.push(actual)
  }, undefined, { deleteMode: 'direct', deleteItem: async actual => { deleted.push(actual) } })
  assert.equal(result.count, 1)
  assert.equal(result.failed, 0)
  assert.equal(result.results[0].status, 'deleted')
  assert.deepEqual(deleted, [target])
  assert.deepEqual(trashed, [])
})

test('Direct deletion requires explicit consent for a caution target', async t => {
  const root = await fsp.mkdtemp(path.join(os.tmpdir(), 'tv-cleanup-direct-caution-'))
  t.after(() => fsp.rm(root, { recursive: true, force: true }))
  const target = path.join(root, 'cache.tmp')
  await fsp.writeFile(target, 'cache')
  const items = [{ id: '1', path: target, risk: 'caution', type: 'cache', itemKind: 'file' }]
  const recycle = async () => assert.fail('the recycle helper must not run')
  const options = { deleteMode: 'direct', deleteItem: require('./permanent-delete').deletePermanently }
  const blocked = await trashSafeItems(items, recycle, undefined, options)
  assert.equal(blocked.results[0].status, 'blocked')
  assert.equal(await fsp.readFile(target, 'utf8'), 'cache')
  const confirmed = await trashSafeItems(items, recycle, undefined, { ...options, allowCaution: true })
  assert.equal(confirmed.results[0].status, 'deleted')
  assert.equal(confirmed.count, 1)
  await assert.rejects(fsp.stat(target), { code: 'ENOENT' })
})

async function permissionFixture(t, count = 2) {
  const root = await fsp.mkdtemp(path.join(os.tmpdir(), 'tv-cleanup-permission-'))
  t.after(() => fsp.rm(root, { recursive: true, force: true }))
  const items = []
  for (let index = 0; index < count; index += 1) {
    const target = path.join(root, `cache-${index}.tmp`)
    await fsp.writeFile(target, 'cache')
    items.push({ id: String(index), path: target, risk: 'safe', type: 'cache', itemKind: 'file' })
  }
  const denied = () => { throw Object.assign(Error('denied'), { code: 'EACCES' }) }
  return { items, denied }
}

test('Items the current account cannot move are skipped without counting as failures', async t => {
  const { items, denied } = await permissionFixture(t)
  const result = await trashSafeItems(items, async () => denied(), undefined, {})
  assert.equal(result.count, 0)
  assert.equal(result.failed, 0)
  assert.equal(result.skipped.length, 2)
  assert.deepEqual(result.skipped.map(row => row.path), items.map(item => item.path))
  assert.match(result.skipped[0].reason, /当前账户没有足够的权限/)
  assert.ok(result.results.every(row => row.status === 'skipped'))
})

test('A skipped file keeps its original bytes on disk', async t => {
  const { items, denied } = await permissionFixture(t, 1)
  const result = await trashSafeItems(items, async () => denied(), undefined, {})
  assert.equal(result.results[0].status, 'skipped')
  assert.equal(await fsp.readFile(items[0].path, 'utf8'), 'cache')
})

test('Multi-directory validation and bundled recycle emit monotonic preparing and moving stage progress', async t => {
  const root = await fsp.mkdtemp(path.join(os.tmpdir(), 'tv-cleanup-stage-progress-'))
  t.after(() => fsp.rm(root, { recursive: true, force: true }))
  const { fileIdentity, statTimeMs } = require('./file-operation-guard')
  const { recycleQueuedFiles } = require('./recycle-bundle')
  const stagingBase = path.join(root, 'staging')
  const items = []
  for (let d = 0; d < 4; d++) {
    const dir = path.join(root, 'rule', `sub-${d}`)
    await fsp.mkdir(dir, { recursive: true })
    for (let f = 0; f < 5; f++) {
      const target = path.join(dir, `file-${f}.tmp`)
      await fsp.writeFile(target, 'cached-bytes')
      const stat = await fsp.lstat(target, { bigint: true })
      items.push({ id: `${d}-${f}`, name: `file-${f}.tmp`, path: target, ruleRoot: path.join(root, 'rule'),
        risk: 'safe', type: 'cache', itemKind: 'file', bytes: Number(stat.size), mtimeMs: statTimeMs(stat), fileIdentity: fileIdentity(stat) })
    }
  }
  const stages = [], itemEvents = []
  const result = await trashSafeItems(items, async () => assert.fail('single recycle fallback must not run'), entry => itemEvents.push(entry), {
    onStageProgress: event => stages.push(event),
    bundleRecycle: (queued, opts) => recycleQueuedFiles(queued, {
      stagingBase,
      recycleDirectory: async candidate => { await fsp.rm(candidate.path, { recursive: true, force: true }); return 'recycled' },
      recycleBatch: async chunk => chunk.map(() => 'recycled'),
      onProgress: opts?.onProgress
    })
  })
  assert.equal(result.count, 20)
  assert.equal(itemEvents.length, 20)
  assert.ok(stages.some(e => e.phase === 'preparing' && e.completed > 0 && e.completed <= 20 && e.percent >= 20 && e.percent <= 55))
  assert.ok(stages.some(e => e.phase === 'moving' && e.percent > 55 && e.percent <= 95))
  assert.equal(itemEvents.at(-1).percent, 100)
  for (let i = 1; i < stages.length; i++) assert.ok(stages[i].percent >= stages[i - 1].percent, 'preparing/moving stage percent must be monotonic')
})
