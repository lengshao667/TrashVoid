const test = require('node:test')
const assert = require('node:assert/strict')
const { publicFeatures } = require('./ai-features')

test('AI receives locally recognized cache semantics and canonical software identity', () => {
  const gpu = publicFeatures('C:\\Users\\private-user\\AppData\\Local\\Google\\Chrome\\User Data\\Default\\GPUCache\\data_0')
  assert.equal(gpu.kind, 'browser-gpu-cache')
  assert.match(gpu.category, /图形渲染缓存/)
  assert.equal(gpu.software, 'Google Chrome')
  const shader = publicFeatures('C:\\ProgramData\\Hogwarts Legacy\\D3DGraphics\\private.ushaderprecache')
  assert.equal(shader.kind, 'shader-cache')
  assert.match(shader.category, /着色器缓存/)
  const steam = publicFeatures('D:\\Users\\private-user\\Steam.exe')
  const origin = publicFeatures('C:\\Program Files\\OriginLab\\OriginPro\\Origin.exe')
  assert.equal(steam.software, 'Steam')
  assert.equal(steam.softwarePurpose, '游戏平台')
  assert.equal(origin.software, 'OriginPro')
  assert.equal(origin.softwarePurpose, '数据分析与绘图')
})

test('AI features preserve sensitive roles, unknowns and folder identity', () => {
  assert.equal(publicFeatures('D:\\Games\\Hogwarts Legacy\\SaveGames\\cache.sav').preserve, true)
  assert.equal(publicFeatures('D:\\Apps\\Discord\\settings\\cache.ini').kind, 'software-config')
  const folder = publicFeatures('D:\\private-user\\photos.zip', { type: 'folder' })
  assert.equal(folder.objectType, '文件夹')
  assert.equal(folder.extension, '不适用（文件夹）')
  assert.notEqual(folder.kind, 'archive')
  assert.equal(folder.preserve, true)
  assert.notDeepEqual(publicFeatures('D:\\Tool\\cache\\a.bin'), publicFeatures('D:\\Tool\\data\\a.bin'))
  assert.equal(publicFeatures('D:\\private-user\\private-launcher.exe').software, '未确定')
})

test('Expanded AI features never include personal names, paths or raw executable names', () => {
  for (const target of [
    'C:\\Users\\private-user\\秘密项目\\薪酬表.xlsx',
    'D:\\private-user\\MySecretProduct.exe',
    'D:\\private-user\\Cache\\secret-record.bin'
  ]) {
    assert.doesNotMatch(JSON.stringify(publicFeatures(target)), /private-user|秘密项目|薪酬表|MySecretProduct|secret-record|[CD]:/i)
  }
})
