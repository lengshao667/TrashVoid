const test = require('node:test')
const assert = require('node:assert/strict')
const {
  isLikelySoftwareExecutableName,
  mergeSoftwareEntries
} = require('./software-catalog')
const { removeSoftwareOverlap } = require('./scanner')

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

test('Software bytes are not counted again inside the containing folder', () => {
  const result = removeSoftwareOverlap([
    { id: 'downloads', category: 'files', root: 'D:\\Download', bytes: 1000, sizeGb: 0, fileCount: 10 },
    { id: 'app', category: 'apps', root: 'D:\\Download\\Tool\\Tool.exe', bytes: 300, sizeGb: 0, fileCount: 1 }
  ])

  assert.equal(result[0].bytes, 700)
  assert.equal(result[0].fileCount, 9)
  assert.equal(result[1].bytes, 300)
})
