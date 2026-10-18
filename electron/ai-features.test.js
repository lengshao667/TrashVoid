const test = require('node:test')
const assert = require('node:assert/strict')
const { publicFeatures, publicApplicationFeatures } = require('./ai-features')
const {
  buildInstalledSoftwareLocations, clearInstalledSoftwareIndex, setInstalledSoftwareLocations
} = require('./installed-software-index')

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

test('A path shape carries the public structure of a location without any personal part', () => {
  const systemDrive = String(process.env.SystemRoot || 'C:\\').slice(0, 2).toUpperCase()
  const dataDrive = /^C:$/i.test(systemDrive) ? 'D:' : 'C:'
  const features = publicFeatures(`${systemDrive}\\Users\\someone\\AppData\\Local\\保密软件\\Cache\\item.dat`)
  assert.equal(features.pathShape, '<系统盘>\\Users\\<用户>\\AppData\\Local\\<目录>\\Cache\\')
  assert.equal(features.software, '未确定')
  assert.match(features.pathShapeNote, /占位符/)
  // A folder the user named themselves is refused wherever it appears.
  assert.equal(publicFeatures(`${dataDrive}\\someone\\Anything\\file.dat`).pathShape, '<数据盘>\\<目录>\\<目录>\\')
  assert.equal(publicFeatures(`${systemDrive}\\Windows\\System32\\drivers\\etc\\hosts`).pathShape, '<系统盘>\\Windows\\System32\\drivers\\<目录>\\')
  // Public product words stay, so "D:\Program Files\JianyingPro\Cache" keeps its structure.
  assert.equal(publicFeatures(`${dataDrive}\\Program Files\\JianyingPro\\Cache\\v.dat`).pathShape, '<数据盘>\\Program Files\\JianyingPro\\Cache\\')
})

test('An installer is described by role, and its raw name never leaves the machine', () => {
  for (const name of ['setup.exe', 'unins000.exe', 'install-x64.exe', 'Update.exe']) {
    assert.equal(publicFeatures(`D:\\Downloads\\${name}`).fileNameKind, '安装程序或卸载程序', name)
  }
  for (const name of ['MySecretProduct.exe', '张三的简历.exe', 'data.bin', 'secret-record.exe']) {
    assert.equal(publicFeatures(`D:\\Downloads\\${name}`).fileNameKind, '', name)
  }
  const features = publicFeatures('D:\\Downloads\\MySecretProduct-Setup.exe')
  assert.doesNotMatch(JSON.stringify(features), /MySecretProduct/i)
})

test('Installation ownership never makes an unknown directory name public', () => {
  clearInstalledSoftwareIndex()
  try {
    setInstalledSoftwareLocations(buildInstalledSoftwareLocations([
      { name: '某截图工具 - 14.44.35211', location: 'D:\\Tools\\SnapThing', identityVerified: true },
      { name: '某财务软件', location: 'D:\\安装程序\\财务通', identityVerified: true }
    ]).locations)
    // The readable registered software name is retained; its private directory is not.
    const known = publicFeatures('D:\\Tools\\SnapThing\\Cache\\thumb.idx')
    assert.equal(known.pathShape, '<数据盘>\\<目录>\\<目录>\\Cache\\')
    assert.equal(known.software, '某截图工具')
    assert.doesNotMatch(JSON.stringify(known), /SnapThing/)
    // Chinese and English directory names follow the same public allowlist rule.
    const localized = publicFeatures('D:\\安装程序\\财务通\\Backup\\2026.mdb')
    assert.equal(localized.pathShape, '<数据盘>\\<目录>\\<目录>\\Backup\\')
    assert.equal(localized.software, '某财务软件')
    assert.doesNotMatch(JSON.stringify(localized), /财务通/)
    // Knowing one application is installed must not make any other folder public.
    assert.equal(publicFeatures('D:\\Tools\\MySecretProduct\\Cache\\a.dat').pathShape, '<数据盘>\\<目录>\\<目录>\\Cache\\')
    assert.equal(publicFeatures('D:\\Tools\\MySecretProduct\\data.bin').pathShape, '<数据盘>\\<目录>\\<目录>\\')
  } finally {
    clearInstalledSoftwareIndex()
  }
  // With no installation record at all the folder goes back to being private.
  assert.equal(publicFeatures('D:\\Tools\\SnapThing\\Cache\\thumb.idx').pathShape, '<数据盘>\\<目录>\\<目录>\\Cache\\')
})

test('Chinese identity words and private ASCII identifiers cannot bypass path redaction', () => {
  try {
    setInstalledSoftwareLocations(buildInstalledSoftwareLocations([
      { name: '财务通', identityVerified: true, location: 'D:\\Apps\\财务通' },
      { name: 'InternalTool', identityVerified: true, location: 'D:\\Clients\\ClientSecret42' }
    ]).locations)
    const chinese = publicFeatures('D:\\Apps\\财务通\\cache\\setup.exe')
    assert.equal(chinese.software, '财务通')
    assert.doesNotMatch(chinese.pathShape, /财务通/)
    const english = publicFeatures('D:\\Clients\\ClientSecret42\\cache\\setup.exe')
    assert.equal(english.software, 'InternalTool')
    assert.doesNotMatch(JSON.stringify(english), /ClientSecret42/)
  } finally { clearInstalledSoftwareIndex() }
})

test('Every outgoing feature field rejects or redacts embedded local paths', () => {
  const secret = 'C:\\Users\\Alice\\PrivateApp'
  const features = publicFeatures('D:\\Unknown\\data.qzx', { type: 'file', resolvedExplanation: {
    kind: 'unknown', owner: secret, what: `来源：${secret}`, result: `先核对 ${secret}`, preserve: true
  } })
  assert.equal(features.software, '未确定')
  assert.doesNotMatch(JSON.stringify(features), /Alice|PrivateApp|[CD]:/i)
  assert.throws(() => publicApplicationFeatures({ name: secret, source: 'installed-registry', identityVerified: true }), /名称无法/)
})
