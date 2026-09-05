const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const {
  isLikelySoftwareExecutableName,
  mergeSoftwareEntries,
  softwareDirectoryForShortcut,
  measureSoftwareDirectory
} = require('./software-catalog')
const { makeCategory, measureCandidates, removeSoftwareOverlap } = require('./scanner')

test('Software executable names exclude installers and background helpers', () => {
  assert.equal(isLikelySoftwareExecutableName('TrashVoid.exe'), true)
  assert.equal(isLikelySoftwareExecutableName('CC Switch.exe'), true)
  assert.equal(isLikelySoftwareExecutableName('Clash Verge_2.4.7_x64-setup.exe'), false)
  assert.equal(isLikelySoftwareExecutableName('迅雷游戏安装包.exe'), false)
  assert.equal(isLikelySoftwareExecutableName('Uninstall TrashVoid.exe'), false)
  assert.equal(isLikelySoftwareExecutableName('crashpad_handler.exe'), false)
  assert.equal(isLikelySoftwareExecutableName('readme.txt'), false)
})

test('Desktop shortcut definition wins when the same program is also in Downloads', () => {
  const target = 'D:\\Download\\TrashVoid\\TrashVoid.exe'
  const desktop = { name: 'TrashVoid', executablePath: target, source: 'desktop-shortcut' }
  const portable = { name: 'TrashVoid', executablePath: target, source: 'downloaded-portable' }
  const merged = mergeSoftwareEntries([desktop], [portable])

  assert.equal(merged.length, 1)
  assert.equal(merged[0].source, 'desktop-shortcut')
})

test('Shortcut software size root is the executable containing directory', () => {
  assert.equal(
    softwareDirectoryForShortcut('D:\\Apps\\TrashVoid\\TrashVoid.exe'),
    path.normalize('D:\\Apps\\TrashVoid')
  )
  assert.equal(softwareDirectoryForShortcut('D:\\Apps\\TrashVoid\\readme.txt'), '')
})

test('Shortcut software size includes every regular file below its directory', async (context) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'trashvoid-software-size-'))
  context.after(() => fs.rm(root, { recursive: true, force: true }))
  await fs.mkdir(path.join(root, 'resources'))
  await fs.writeFile(path.join(root, 'App.exe'), Buffer.alloc(11))
  await fs.writeFile(path.join(root, 'resources', 'app.asar'), Buffer.alloc(29))

  const result = await measureSoftwareDirectory(root)

  assert.equal(result.bytes, 40)
  assert.equal(result.fileCount, 2)
  assert.equal(result.partial, false)
})

test('Disk scan uses the measured shortcut directory size instead of executable size', async (context) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'trashvoid-software-scan-'))
  context.after(() => fs.rm(root, { recursive: true, force: true }))
  const executablePath = path.join(root, 'App.exe')
  await fs.writeFile(executablePath, Buffer.alloc(11))

  const [result] = await measureCandidates([{
    id: 'app',
    category: 'apps',
    root: executablePath,
    measurementOverride: {
      bytes: 40,
      fileCount: 2,
      folderCount: 0,
      unreadableCount: 0,
      partial: false
    }
  }])

  assert.equal(result.bytes, 40)
  assert.equal(result.fileCount, 2)
})

test('Software category count represents software entries rather than contained files', () => {
  const category = makeCategory('apps', '软件', 'caution', '', [
    { id: 'one', category: 'apps', root: 'D:\\One.exe', bytes: 40, fileCount: 2 },
    { id: 'two', category: 'apps', root: 'D:\\Two.exe', bytes: 900, fileCount: 80 }
  ])

  assert.equal(category.count, 2)
})

test('Software bytes are not counted again inside the containing folder', () => {
  const result = removeSoftwareOverlap([
    { id: 'downloads', category: 'files', root: 'D:\\Download', bytes: 1000, sizeGb: 0, fileCount: 10 },
    { id: 'app', category: 'apps', root: 'D:\\Download\\Tool\\Tool.exe', bytes: 300, sizeGb: 0, fileCount: 1 }
  ])

  assert.equal(result[0].bytes, 700)
  assert.equal(result[0].fileCount, 9)
  assert.equal(result[1].bytes, 300)
})
