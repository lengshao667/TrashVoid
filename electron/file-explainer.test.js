const test = require('node:test')
const assert = require('node:assert/strict')
const path = require('node:path')
const { explainFile, buildPlainSummary } = require('./file-explainer')

const cases = [
  {
    name: 'Chrome GPU cache',
    input: { name: 'data_0', path: 'C:\\Users\\u\\AppData\\Local\\Google\\Chrome\\User Data\\Default\\GPUCache\\data_0' },
    kind: 'browser-gpu-cache',
    minConfidence: 0.95
  },
  {
    name: 'Edge code cache',
    input: { name: 'index-dir', path: 'C:\\Users\\u\\AppData\\Local\\Microsoft\\Edge\\User Data\\Default\\Code Cache\\index-dir' },
    kind: 'browser-code-cache',
    minConfidence: 0.95
  },
  {
    name: 'Crash dump',
    input: { name: 'app.dmp', path: 'C:\\Users\\u\\AppData\\Local\\CrashDumps\\app.dmp' },
    kind: 'crash-dump',
    minConfidence: 0.95
  },
  {
    name: 'Log file',
    input: { name: 'update.log', path: 'C:\\Temp\\update.log' },
    kind: 'log-file',
    minConfidence: 0.9
  },
  {
    name: 'Installer',
    input: { name: 'setup_x64.exe', path: 'C:\\Users\\u\\Downloads\\setup_x64.exe' },
    kind: 'installer',
    minConfidence: 0.85
  },
  {
    name: 'Partial download',
    input: { name: 'video.mp4.crdownload', path: 'C:\\Users\\u\\Downloads\\video.mp4.crdownload' },
    kind: 'partial-download',
    minConfidence: 0.95
  },
  {
    name: 'Windows update cache',
    input: { name: 'package.cab', path: 'C:\\Windows\\SoftwareDistribution\\Download\\package.cab' },
    kind: 'windows-update-cache',
    minConfidence: 0.98
  },
  {
    name: 'Shader cache',
    input: { name: 'D3DGraphics.ushaderprecache', path: 'C:\\ProgramData\\Game\\D3DGraphics.ushaderprecache' },
    kind: 'shader-cache',
    minConfidence: 0.9
  },
  {
    name: 'Thumbnail cache',
    input: { name: 'thumbcache_256.db', path: 'C:\\Users\\u\\AppData\\Local\\Microsoft\\Windows\\Explorer\\thumbcache_256.db' },
    kind: 'thumbnail-cache',
    minConfidence: 0.9
  },
  {
    name: 'Backup file',
    input: { name: 'settings.bak', path: 'D:\\Backup\\settings.bak' },
    kind: 'backup-file',
    minConfidence: 0.85
  },
  {
    name: 'Temporary file',
    input: { name: 'work.tmp', path: 'C:\\Users\\u\\AppData\\Local\\Temp\\work.tmp' },
    kind: 'temporary-file',
    minConfidence: 0.85
  },
  {
    name: 'Archive',
    input: { name: 'project.zip', path: 'C:\\Users\\u\\Downloads\\project.zip' },
    kind: 'archive',
    minConfidence: 0.9
  },
  {
    name: 'Opaque .dat in Temp requires confirmation',
    input: { name: 'a7f21c9b.dat', path: 'C:\\Users\\u\\AppData\\Local\\Temp\\a7f21c9b.dat' },
    kind: 'unknown',
    minConfidence: 0.2
  },
  {
    name: 'Unknown file remains honest',
    input: { name: 'a7f21c9b.dat', path: 'D:\\Misc\\a7f21c9b.dat' },
    kind: 'unknown',
    minConfidence: 0.2
  }
]

for (const testCase of cases) {
  test(testCase.name, () => {
    const explanation = explainFile(testCase.input)
    assert.equal(explanation.kind, testCase.kind)
    assert.ok(explanation.confidence >= testCase.minConfidence)
    assert.ok(explanation.what.length > 8)
    assert.ok(explanation.result.length > 8)
    assert.ok(Array.isArray(explanation.evidence))
  })
}

test('Cache-like directories do not grant a safe cache identity to unproven files', () => {
  const riskyNames = [
    'wallet.dat', 'my.ppk', 'key.kdb', 'export.1pux', 'vpn.ovpn', 'secret.wallet',
    'login.keychain', 'mail.olm', 'outlook.olk', 'msg.msf', 'store.dbx', '.netrc',
    'app.exe', 'photo.jpg', 'random.dat'
  ]
  const cacheRoots = [
    'C:\\Apps\\SomeApp\\Cache',
    'C:\\Users\\u\\AppData\\Local\\Temp',
    'C:\\Apps\\SomeApp\\ShaderCache',
    'C:\\Users\\u\\AppData\\Local\\Google\\Chrome\\User Data\\Default\\GPUCache'
  ]
  const safeKinds = new Set([
    'application-cache', 'browser-cache', 'browser-code-cache', 'browser-gpu-cache',
    'shader-cache', 'thumbnail-cache', 'temporary-directory-item', 'temporary-file'
  ])
  for (const root of cacheRoots) {
    for (const name of riskyNames) {
      const explanation = explainFile({ name, path: path.win32.join(root, name) })
      assert.equal(safeKinds.has(explanation.kind), false, `${root}\\${name} => ${explanation.kind}`)
    }
  }
  for (const name of ['cache.bin', 'session.tmp', 'f_000001', 'index']) {
    const explanation = explainFile({ name, path: `C:\\Apps\\SomeApp\\Cache\\${name}` })
    assert.equal(safeKinds.has(explanation.kind), true, name)
  }
})

test('Parent explanation is preserved when no stronger signal exists', () => {
  const explanation = explainFile({
    name: 'custom.bin',
    path: 'D:\\KnownApp\\custom.bin',
    parentWhat: '已知软件的数据目录。',
    parentResult: '这里只统计占用，不直接清理。'
  })

  assert.equal(explanation.kind, 'parent-context')
  assert.equal(explanation.source, 'directory-rule')
  assert.equal(explanation.what, '已知软件的数据目录。')
})

test('Application recognition complements folder explanation', () => {
  const cases = [
    ['D:\\ZenlessZoneZero Game', /游戏文件夹/],
    ['D:\\迅雷云盘', /迅雷云盘的本地文件目录/],
    ['D:\\微信web开发者工具', /开发者工具/],
    ['D:\\PyCharm 2025.3.3', /开发工具/],
    ['C:\\Program Files (x86)\\Microsoft\\Edge\\Application', /Microsoft Edge 浏览器/],
    ['C:\\Program Files\\Cisco Packet Tracer 7.1.1', /网络模拟工具/]
  ]
  for (const [target, wording] of cases) {
    const explanation = explainFile({ name: path.win32.basename(target), path: target, type: 'folder' })
    assert.equal(explanation.kind, 'application-folder')
    assert.match(explanation.what, wording)
    assert.match(explanation.result, /不建议整夹删除|需要移除请使用(?:系统)?卸载入口/)
  }
})

test('Executable components use their concrete local role instead of a generic program description', () => {
  const ags = explainFile({
    name: 'AdobeGCClient.exe',
    path: 'C:\\Program Files (x86)\\Common Files\\Adobe\\AdobeGCClient\\AdobeGCClient.exe'
  })
  assert.match(ags.what, /授权验证/)
  assert.equal(ags.kind, 'executable')
  const updater = explainFile({ name: 'AcmeUpdater.exe', path: 'D:\\Tools\\Acme\\AcmeUpdater.exe' })
  assert.match(updater.what, /更新组件|更新/)
})

test('Download and migration folders use their specific folder meaning', () => {
  const baidu = explainFile({ name: 'BaiduNetdiskDownload', path: 'D:\\BaiduNetdiskDownload', type: 'folder' })
  const migration = explainFile({ name: '电脑管家迁移文件', path: 'D:\\电脑管家迁移文件', type: 'folder' })
  assert.match(baidu.what, /百度网盘的本地下载目录/)
  assert.match(baidu.result, /已下载到本机的资料/)
  assert.match(migration.what, /应用迁移工作目录/)
  assert.match(migration.what, /不是游戏管理目录/)
})

test('Safe temporary files get one direct, everyday recommendation', () => {
  const explanation = explainFile({
    name: 'work.tmp',
    path: 'C:\\Users\\u\\AppData\\Local\\Temp\\work.tmp'
  })
  const summary = buildPlainSummary(explanation, 'safe')

  assert.match(summary, /^这是/)
  assert.match(summary, /建议删除/)
  assert.doesNotMatch(summary, /推测用途：|这是什么：|删了会怎样：/)
})

test('Personal media is never upgraded to a delete recommendation', () => {
  const explanation = explainFile({
    name: 'family.jpeg',
    path: 'C:\\Users\\u\\AppData\\Local\\Temp\\family.jpeg'
  })

  assert.match(buildPlainSummary(explanation, 'safe'), /不建议直接删除/)
})

test('Forbidden paths always say deletion is not recommended', () => {
  const explanation = explainFile({
    name: 'Windows',
    path: 'C:\\Windows',
    parentWhat: '系统运行需要的核心目录。'
  })

  assert.match(buildPlainSummary(explanation, 'forbidden'), /不建议删除/)
})

test('Installers use a conditional everyday recommendation', () => {
  const explanation = explainFile({
    name: 'setup_x64.exe',
    path: 'C:\\Users\\u\\Downloads\\setup_x64.exe'
  })
  const summary = buildPlainSummary(explanation, 'caution')

  assert.match(summary, /软件已经装好/)
  assert.match(summary, /建议删除/)
})

test('Unknown files remain conservative and point to AI recognition instead of a location lookup', () => {
  const explanation = explainFile({
    name: 'a7f21c9b.dat',
    path: 'D:\\Misc\\a7f21c9b.dat'
  })
  const summary = buildPlainSummary(explanation, 'safe')

  assert.match(summary, /先别删/)
  assert.match(summary, /AI 进一步识别/)
  assert.doesNotMatch(summary, /查找位置|查看位置/)
  assert.doesNotMatch(explanation.result, /查看所在位置|所属软件/)
})
