const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const {
  attributeSharedSizes,
  isLikelySoftwareExecutableName,
  mergeSoftwareEntries,
  softwareDirectoryForShortcut,
  measureSoftwareDirectory
} = require('./software-catalog')
const { makeCategory, measureCandidates, removeSoftwareOverlap } = require('./scanner')
const {
  mergeInstalledSoftware,
  decodeWindowsRegistryOutput,
  executablePathFromRegistryValue,
  locationFromRegistryRecord
} = require('./advanced-tools')
const { buildCleanupGroups } = require('./cleanup-rules')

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

test('Desktop games sharing one launcher remain separate when launch arguments differ', () => {
  const launcher = 'D:\\miHoYo Launcher\\launcher.exe'
  const merged = mergeSoftwareEntries([
    { name: '崩坏：星穹铁道', executablePath: launcher, launchArguments: '--game=hkrpg_cn', source: 'desktop-shortcut' },
    { name: '绝区零', executablePath: launcher, launchArguments: '--game=nap_cn', source: 'desktop-shortcut' }
  ], [])
  assert.equal(merged.length, 2)
  assert.deepEqual(new Set(merged.map((item) => item.name)), new Set(['崩坏：星穹铁道', '绝区零']))
})

test('Shortcut software size root is the executable containing directory', () => {
  assert.equal(
    softwareDirectoryForShortcut('D:\\Apps\\TrashVoid\\TrashVoid.exe'),
    path.normalize('D:\\Apps\\TrashVoid')
  )
  assert.equal(softwareDirectoryForShortcut('D:\\Apps\\TrashVoid\\readme.txt'), '')
  assert.equal(softwareDirectoryForShortcut('D:\\blender-launcher.exe'), '')
  assert.equal(softwareDirectoryForShortcut('D:\\Users\\qsrgu\\Steam.exe'), '')
  assert.equal(softwareDirectoryForShortcut('D:\\Downloads\\Tool.exe'), '')
  assert.equal(softwareDirectoryForShortcut('D:\\PyCharm 2025.3.3\\bin\\pycharm64.exe'), path.normalize('D:\\PyCharm 2025.3.3'))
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

test('Shared and nested software folders are counted only once in the category total', () => {
  const items = [
    { id: 'one', category: 'apps', root: 'D:\\Tool\\one.exe', sizePath: 'D:\\Tool', bytes: 100, fileCount: 10 },
    { id: 'two', category: 'apps', root: 'D:\\Tool\\two.exe', sizePath: 'D:\\Tool', bytes: 100, fileCount: 10 },
    { id: 'child', category: 'apps', root: 'D:\\Tool\\addon\\addon.exe', sizePath: 'D:\\Tool\\addon', bytes: 20, fileCount: 2 }
  ]
  const category = makeCategory('apps', '软件', 'caution', '', items)
  assert.equal(category.bytes, 100)
  const adjusted = removeSoftwareOverlap([{ id: 'parent', category: 'files', root: 'D:\\', bytes: 250, fileCount: 25 }, ...items])
  assert.equal(adjusted[0].bytes, 150)
  assert.equal(category.files.length, 3)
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

test('Installed software without a desktop shortcut is included from registry records', () => {
  const result = mergeInstalledSoftware([
    { name: '桌面软件', executablePath: 'C:\\Apps\\Desktop\\Desktop.exe', source: 'desktop-shortcut' }
  ], [
    { id: 'registry-a', name: '后台没有快捷方式的软件', location: 'C:\\Program Files\\Hidden App', iconPath: 'C:\\Program Files\\Hidden App\\app.exe', estimatedBytes: 9 * 1024 ** 2, uninstallAvailable: true },
    { id: 'registry-b', name: '重复桌面软件', location: 'C:\\Apps\\Desktop', estimatedBytes: 20, uninstallAvailable: true }
  ])
  assert.equal(result.length, 2)
  const registryEntry = result.find((item) => item.source === 'installed-registry')
  assert.equal(registryEntry.bytes, 9 * 1024 ** 2)
  assert.equal(registryEntry.sizeScope, 'registry-estimate')
  assert.equal(registryEntry.iconPath, 'C:\\Program Files\\Hidden App\\app.exe')
  assert.equal(result[0], registryEntry)
})

test('Start menu apps fill gaps without splitting a registered application suite', () => {
  const result = mergeInstalledSoftware([
    { id: 'start-excel', name: 'Excel', executablePath: 'C:\\Program Files\\Microsoft Office\\root\\Office16\\EXCEL.EXE', source: 'start-menu' },
    { id: 'start-chrome', name: 'Google Chrome', executablePath: 'C:\\Users\\Example\\AppData\\Local\\Google\\Chrome\\Application\\chrome.exe', source: 'start-menu' }
  ], [
    { id: 'registry-office', name: 'Microsoft Office', location: 'C:\\Program Files\\Microsoft Office', estimatedBytes: 500, uninstallAvailable: true }
  ])
  assert.equal(result.some((item) => item.name === 'Excel'), false)
  assert.equal(result.some((item) => item.name === 'Microsoft Office'), true)
  assert.equal(result.some((item) => item.name === 'Google Chrome'), true)
})

test('Different executable copies remain supplemental candidates without changing another program location', () => {
  const result = mergeInstalledSoftware([
    { id: 'desktop-app', name: 'TrashVoid', executablePath: 'D:\\Apps\\TrashVoid\\TrashVoid.exe', source: 'desktop-shortcut' },
    { id: 'portable-a', name: 'TrashVoid', executablePath: 'D:\\Downloads\\TrashVoid-a.exe', source: 'downloaded-portable' },
    { id: 'portable-b', name: 'TrashVoid', executablePath: 'D:\\Downloads\\TrashVoid-b.exe', source: 'downloaded-portable' }
  ], [])
  assert.equal(result.length, 3)
  assert.equal(result.find(item => item.id === 'desktop-app').executablePath, 'D:\\Apps\\TrashVoid\\TrashVoid.exe')
  assert.ok(result.every(item => item.identityVerified === false && item.uninstallAvailable === false))
})

test('Registry software is decoded, de-duplicated by product name and gets a fallback location', () => {
  assert.equal(decodeWindowsRegistryOutput(Buffer.from([0xd6, 0xd0])), '中')
  assert.equal(decodeWindowsRegistryOutput(Buffer.from('家庭和学生版', 'utf8')), '家庭和学生版')
  assert.equal(executablePathFromRegistryValue('"C:\\Apps\\Steam\\Steam.exe",0'), 'C:\\Apps\\Steam\\Steam.exe')
  assert.equal(locationFromRegistryRecord({ displayicon: '"C:\\Apps\\Steam\\Steam.exe",0' }), 'C:\\Apps\\Steam')

  const result = mergeInstalledSoftware([
    { name: 'Steam', executablePath: 'D:\\Steam\\Steam.exe', source: 'desktop-shortcut', bytes: 17 * 1024 ** 3 }
  ], [
    { id: 'registry-steam', name: 'Steam', location: '', estimatedBytes: 10 * 1024 ** 3, uninstallAvailable: true },
    { id: 'registry-中文', name: '中文软件', location: 'C:\\Apps\\Chinese', estimatedBytes: 2, uninstallAvailable: true }
  ])
  assert.equal(result.filter((item) => item.name === 'Steam').length, 1)
  assert.equal(result.find((item) => item.name === '中文软件').source, 'installed-registry')
})

test('Cleanup results are ordered by size within every risk group', () => {
  const groups = buildCleanupGroups([
    { id: 'small', name: 'small', root: 'C:\\Temp\\small', bytes: 10, sizeGb: 0, risk: 'safe', type: 'file' },
    { id: 'large', name: 'large', root: 'C:\\Temp\\large', bytes: 1000, sizeGb: 0, risk: 'safe', type: 'file' },
    { id: 'middle', name: 'middle', root: 'C:\\Temp\\middle', bytes: 100, sizeGb: 0, risk: 'caution', type: 'file' }
  ])
  assert.deepEqual(groups.find((group) => group.key === 'safe').items.map((item) => item.name), ['large', 'small'])
  assert.deepEqual(groups.find((group) => group.key === 'caution').items.map((item) => item.name), ['middle'])
})

test('One measured folder is charged to a single application, not to every shortcut', () => {
  const shared = 'D:\miHoYo Launcher'
  const entries = [
    { name: '崩坏：星穹铁道', sizePath: shared, bytes: 88.27 * 1024 ** 3, sizeGb: 88.27, sizeScope: 'shortcut-directory' },
    { name: '绝区零', sizePath: shared, bytes: 88.27 * 1024 ** 3, sizeGb: 88.27, sizeScope: 'shortcut-directory' },
    { name: 'Other App', sizePath: 'D:\Other', bytes: 1024, sizeGb: 0.000001, sizeScope: 'shortcut-directory' }
  ]
  const result = attributeSharedSizes(entries)
  const [owner, sharedApp, other] = result
  assert.equal(owner.bytes, 88.27 * 1024 ** 3)
  assert.equal(owner.sharedDirectory, true)
  assert.equal(owner.sharedCount, 2)
  assert.equal(sharedApp.bytes, null)
  assert.equal(sharedApp.sizeScope, 'shared-directory')
  assert.equal(sharedApp.sharedWith, '崩坏：星穹铁道')
  assert.equal(other.bytes, 1024)
  assert.equal(result.reduce((total, item) => total + (item.bytes || 0), 0), 88.27 * 1024 ** 3 + 1024)
})
