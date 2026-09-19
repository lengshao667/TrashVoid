const test = require('node:test')
const assert = require('node:assert/strict')
const fsp = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { trashSafeItems, selectDuplicateFilesToTrash } = require('./cleanup-engine')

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
