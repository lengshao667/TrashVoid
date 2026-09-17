const test = require('node:test')
const assert = require('node:assert/strict')
const fsp = require('node:fs/promises')
const path = require('node:path')
const {
  assessApplicationTransfer,
  collectManifest,
  executeTransfer,
  inspectTransferSource,
  prepareTransfer,
  protectedSourceReason,
  resolveSoftwareTransferSource
} = require('./transfer-manager')

async function createTestRoot(t) {
  const root = await fsp.mkdtemp(path.join(process.cwd(), '.trashvoid-transfer-test-'))
  t.after(() => fsp.rm(root, { recursive: true, force: true }))
  return root
}

async function removeAsRecycle(targetPath) {
  await fsp.rm(targetPath, { recursive: true, force: true })
}

test('file transfer copies, verifies and only then removes the original', async (t) => {
  const root = await createTestRoot(t)
  const sourceRoot = path.join(root, 'source')
  const destinationRoot = path.join(root, 'destination')
  await Promise.all([
    fsp.mkdir(sourceRoot),
    fsp.mkdir(destinationRoot)
  ])
  const sourcePath = path.join(sourceRoot, 'notes.txt')
  await fsp.writeFile(sourcePath, 'TrashVoid safe transfer')

  const plan = await prepareTransfer({ sourcePath, destinationRoot })
  const progress = []
  const result = await executeTransfer(plan, {
    trashItem: removeAsRecycle,
    onProgress: (item) => progress.push(item)
  })

  assert.equal(result.status, 'moved')
  assert.equal(await fsp.readFile(path.join(destinationRoot, 'notes.txt'), 'utf8'), 'TrashVoid safe transfer')
  await assert.rejects(fsp.access(sourcePath))
  assert.equal(progress.at(-1).percentage, 100)
  assert.ok(progress.some((item) => item.phase === 'verifying'))
})

test('directory transfer keeps a verified compatibility junction at the old path', async (t) => {
  const root = await createTestRoot(t)
  const sourcePath = path.join(root, 'PortableTool')
  const destinationRoot = path.join(root, 'destination')
  await fsp.mkdir(path.join(sourcePath, 'data'), { recursive: true })
  await fsp.mkdir(destinationRoot)
  await fsp.writeFile(path.join(sourcePath, 'tool.exe'), 'binary')
  await fsp.writeFile(path.join(sourcePath, 'data', 'settings.json'), '{"safe":true}')

  const plan = await prepareTransfer({ sourcePath, destinationRoot, contextType: 'software' })
  const result = await executeTransfer(plan, {
    trashItem: removeAsRecycle,
    runningCheck: async () => []
  })

  const destinationPath = path.join(destinationRoot, 'PortableTool')
  assert.equal(result.compatibilityLink, true)
  assert.equal((await fsp.lstat(sourcePath)).isSymbolicLink(), true)
  assert.equal(await fsp.realpath(sourcePath), await fsp.realpath(destinationPath))
  assert.equal(await fsp.readFile(path.join(sourcePath, 'data', 'settings.json'), 'utf8'), '{"safe":true}')
})

test('failure while recycling restores the original and removes the created copy', async (t) => {
  const root = await createTestRoot(t)
  const sourcePath = path.join(root, 'original.txt')
  const destinationRoot = path.join(root, 'destination')
  await fsp.writeFile(sourcePath, 'keep me')
  await fsp.mkdir(destinationRoot)
  const plan = await prepareTransfer({ sourcePath, destinationRoot })

  await assert.rejects(
    executeTransfer(plan, { trashItem: async () => { throw new Error('recycle unavailable') } }),
    /原位置已保留/
  )
  assert.equal(await fsp.readFile(sourcePath, 'utf8'), 'keep me')
  await assert.rejects(fsp.access(path.join(destinationRoot, 'original.txt')))
})

test('cancelling a copy removes only its temporary copy', async (t) => {
  const root = await createTestRoot(t)
  const sourcePath = path.join(root, 'large.bin')
  const destinationRoot = path.join(root, 'destination')
  await fsp.writeFile(sourcePath, Buffer.alloc(2 * 1024 * 1024, 7))
  await fsp.mkdir(destinationRoot)
  const plan = await prepareTransfer({ sourcePath, destinationRoot })
  const controller = new AbortController()

  await assert.rejects(executeTransfer(plan, {
    trashItem: removeAsRecycle,
    signal: controller.signal,
    onProgress: (progress) => {
      if (progress.phase === 'copying' && progress.completedBytes > 0) controller.abort()
    }
  }), { name: 'AbortError' })
  assert.equal((await fsp.stat(sourcePath)).size, 2 * 1024 * 1024)
  await assert.rejects(fsp.access(path.join(destinationRoot, 'large.bin')))
})

test('unsafe sources and installed software are blocked before transfer', async (t) => {
  if (process.env.SystemRoot) {
    await assert.rejects(inspectTransferSource(process.env.SystemRoot), /系统或软件管理/)
  }
  assert.match(protectedSourceReason('D:\\Program Files\\Example'), /系统或软件管理/)
  assert.match(protectedSourceReason('D:\\Users\\Example\\AppData\\Local\\Example'), /系统或软件管理/)
  const root = await createTestRoot(t)
  const sourcePath = path.join(root, 'linked-source')
  const actualPath = path.join(root, 'actual')
  await fsp.mkdir(actualPath)
  await fsp.symlink(actualPath, sourcePath, 'junction')
  await assert.rejects(collectManifest(sourcePath), /链接或目录联接/)

  const installed = resolveSoftwareTransferSource({ source: 'installed-registry', name: 'Example' })
  assert.equal(installed.status, 'blocked')
  assert.equal(installed.action, 'open-uninstall-settings')
})

test('application transfer assessment routes managed apps and permits confirmed portable apps', () => {
  assert.deepEqual(
    assessApplicationTransfer({ source: 'store-app', name: 'Store App' }).method,
    'windows'
  )
  const steam = assessApplicationTransfer({
    source: 'desktop-shortcut', name: 'Hogwarts Legacy', purposeCategory: 'game',
    executablePath: 'D:\\Steam\\steamapps\\common\\Hogwarts Legacy\\HogwartsLegacy.exe'
  })
  assert.equal(steam.status, 'external')
  assert.equal(steam.method, 'platform')
  assert.equal(steam.platform, 'Steam')
  const hoyoplay = assessApplicationTransfer({
    source: 'desktop-shortcut', name: '绝区零', publisher: 'miHoYo', purposeCategory: 'game',
    executablePath: 'D:\\ZenlessZoneZero Game\\ZenlessZoneZero.exe'
  })
  assert.equal(hoyoplay.status, 'external')
  assert.equal(hoyoplay.platform, 'HoYoPlay')
  const driver = assessApplicationTransfer({ name: 'Example Driver', purposeCategory: 'system-component' })
  assert.equal(driver.status, 'blocked')
  const portable = assessApplicationTransfer({
    source: 'downloaded-portable', name: 'PortableTool',
    executablePath: 'D:\\Download\\PortableTool\\PortableTool.exe'
  })
  assert.equal(portable.status, 'ready')
  assert.equal(portable.method, 'portable')
  assert.match(portable.safeguards.join(' '), /校验.*原位置.*回收站/)
})

test('cross-drive directory transfer keeps content and compatibility path', {
  skip: !process.env.TRASHVOID_TEST_SOURCE_ROOT || !process.env.TRASHVOID_TEST_DESTINATION_ROOT
}, async (t) => {
  const sourceBase = path.resolve(process.env.TRASHVOID_TEST_SOURCE_ROOT)
  const destinationBase = path.resolve(process.env.TRASHVOID_TEST_DESTINATION_ROOT)
  assert.notEqual(path.parse(sourceBase).root.toLowerCase(), path.parse(destinationBase).root.toLowerCase())
  const sourceContainer = await fsp.mkdtemp(path.join(sourceBase, '.trashvoid-cross-source-'))
  const destinationRoot = await fsp.mkdtemp(path.join(destinationBase, '.trashvoid-cross-target-'))
  assert.equal(path.relative(sourceBase, sourceContainer).startsWith('..'), false)
  assert.equal(path.relative(destinationBase, destinationRoot).startsWith('..'), false)
  t.after(async () => {
    await fsp.rm(sourceContainer, { recursive: true, force: true })
    await fsp.rm(destinationRoot, { recursive: true, force: true })
  })

  const sourcePath = path.join(sourceContainer, 'PortableTool')
  await fsp.mkdir(path.join(sourcePath, 'data'), { recursive: true })
  await fsp.writeFile(path.join(sourcePath, 'tool.exe'), Buffer.alloc(1024 * 1024, 3))
  await fsp.writeFile(path.join(sourcePath, 'data', 'settings.json'), '{"drive":"cross"}')

  const plan = await prepareTransfer({ sourcePath, destinationRoot })
  const result = await executeTransfer(plan, { trashItem: removeAsRecycle })
  const destinationPath = path.join(destinationRoot, 'PortableTool')
  assert.equal(result.status, 'moved')
  assert.equal(await fsp.realpath(sourcePath), await fsp.realpath(destinationPath))
  assert.equal(await fsp.readFile(path.join(sourcePath, 'data', 'settings.json'), 'utf8'), '{"drive":"cross"}')
})
