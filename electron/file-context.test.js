const test = require('node:test')
const assert = require('node:assert/strict')
const { contextFor, publicFeatures } = require('./file-context')
const { explainFile, buildPlainSummary } = require('./file-explainer')
const { software, formats } = require('./file-knowledge')
const { explainAdvancedFile } = require('./advanced-tools')
const path = require('node:path')

test('Every format has an explanation, consequence and conservative risk handling', () => {
  const seen = new Set()
  for (const [kind, , extensions] of formats) {
    for (const extension of extensions.split(' ')) {
      assert.ok(!seen.has(extension), `Duplicate extension: ${extension}`)
      seen.add(extension)
      const explanation = explainFile({ path: `D:\\Personal\\cache.${extension}` })
      assert.equal(explanation.kind, kind, extension)
      assert.ok(explanation.what && explanation.result && explanation.evidence.length, extension)
      assert.match(buildPlainSummary(explanation, 'forbidden'), /不建议删除/, extension)
      assert.doesNotMatch(buildPlainSummary(explanation, 'safe'), /放心删|建议删除，需要时会自动生成/, extension)
    }
  }
})

test('Extension-like folders are never explained as files', () => {
  for (const [, , extensions] of formats) {
    for (const extension of extensions.split(' ')) {
      const target = `D:\\Personal\\archive.${extension}`
      assert.equal(contextFor(target, 'folder').extension, '')
      const expectedKind = ['opvault', 'agilekeychain'].includes(extension) ? 'security-data' : 'unknown'
      assert.equal(explainFile({ path: target, type: 'folder' }).kind, expectedKind, extension)
    }
  }
})

test('Known software matches complete directory components, never filename substrings', () => {
  for (const [token] of software) {
    assert.ok(contextFor(`D:\\Apps\\${token}\\content.dat`).owner, token)
    assert.equal(contextFor(`D:\\Apps\\not-${token.replaceAll('\\', '-')}-copy\\content.dat`).owner, '', token)
  }
  assert.equal(contextFor('D:\\Downloads\\chrome').owner, '')
  assert.equal(contextFor('D:\\Google\\Chrome\\file.dat').owner, 'Google Chrome')
  assert.equal(contextFor('D:\\Adobe\\Adobe Photoshop\\file.dat').owner, 'Adobe Photoshop')
})

test('Sensitive directory contexts win over misleading names and extensions', () => {
  for (const [target, kind] of [
    ['C:\\Windows\\WinSxS\\cache.log', 'system-data'],
    ['C:\\Windows\\Installer\\unused.msi', 'system-data'],
    ['C:\\pagefile.sys', 'system-data'],
    ['D:\\Work\\.ssh\\cache.tmp', 'security-data'],
    ['D:\\Work\\.env.production', 'security-data'],
    ['D:\\xwechat_files\\user\\Cache\\photo.jpg', 'chat-data'],
    ['D:\\Telegram Desktop\\tdata\\temp.bin', 'chat-data'],
    ['C:\\Users\\u\\OneDrive - Company\\cache.tmp', 'cloud-data'],
    ['D:\\Code\\node_modules\\cache.log', 'development-dependency'],
    ['D:\\Repo\\.git\\objects\\data.tmp', 'development-dependency'],
    ['D:\\Tool\\settings\\cache.tmp', 'software-config'],
    ['D:\\Tool\\plugins\\cache.dll', 'software-plugin'],
    ['D:\\Google\\Chrome\\User Data\\Default\\History', 'account-data'],
    ['D:\\Google\\Chrome\\User Data\\Default\\Service Worker\\CacheStorage\\data', 'account-data']
  ]) {
    const explanation = explainFile({ path: target })
    assert.equal(explanation.kind, kind, target)
    assert.doesNotMatch(buildPlainSummary(explanation, 'safe'), /建议删除/, target)
  }
})

test('Extensionless project files and non-game formats receive specific explanations', () => {
  for (const [name, kind, phrase] of [
    ['Dockerfile', 'development-source', 'Docker'],
    ['pnpm-lock.yaml', 'development-dependency', 'pnpm'],
    ['requirements.txt', 'development-dependency', 'Python'],
    ['package.json', 'software-config', 'Node.js'],
    ['report.xlsx', 'document', 'Excel'],
    ['archive.pst', 'mail-data', '邮件'],
    ['recording.flac', 'media-file', '音频'],
    ['drawing.dwg', 'design-project', 'CAD'],
    ['ext4.vhdx', 'virtual-disk', '磁盘'],
    ['model.safetensors', 'ai-model', 'AI'],
    ['passwords.kdbx', 'security-data', '密码库']
  ]) {
    const explanation = explainFile({ path: `D:\\Personal\\${name}` })
    assert.equal(explanation.kind, kind, name)
    assert.ok(explanation.what.includes(phrase), name)
  }
})

test('Unknown files stay unknown and public features never reveal personal names', () => {
  assert.equal(explainFile({ path: 'D:\\Personal\\unrecognized.dat' }).kind, 'unknown')
  assert.equal(explainFile({ path: 'D:\\Personal\\History' }).kind, 'unknown')
  assert.equal(contextFor('D:/Google/Chrome/../Unrelated/data.dat').owner, '')
  const features = publicFeatures('C:\\Users\\private-user\\秘密项目\\薪酬表.xlsx')
  assert.doesNotMatch(JSON.stringify(features), /private-user|秘密项目|薪酬/)
  assert.equal(features.extension, '.xlsx')
  assert.match(features.category, /Excel/)
})

test('Known cache exceptions and unknown software association remain intact', () => {
  assert.equal(explainFile({ path: 'C:\\Users\\u\\AppData\\Local\\Microsoft\\Windows\\Explorer\\thumbcache_32.db' }).kind, 'thumbnail-cache')
  assert.equal(explainFile({ path: 'C:\\Windows\\SoftwareDistribution\\Download\\data.cab' }).kind, 'windows-update-cache')
  assert.equal(explainFile({ path: 'D:\\Data\\thumbcache_32.db' }).kind, 'database')
  const explanation = explainFile({ path: 'D:\\Apps\\Obsidian\\unrecognized.dat' })
  assert.equal(explanation.kind, 'unknown')
  assert.match(explanation.what, /Obsidian.*尚未确认/)
})

test('Advanced and search explanations do not mark personal data in Temp safe', () => {
  const tempRoot = process.env.TEMP
  if (!tempRoot) return
  for (const name of ['report.xlsx', 'mail.pst', 'model.gguf', 'secret.pem']) {
    const result = explainAdvancedFile(path.join(tempRoot, name))
    assert.equal(result.risk, 'caution', name)
    assert.doesNotMatch(result.plainSummary, /建议删除/, name)
  }
})

test('Folder purposes and user settings are recognized without reading contents', () => {
  assert.match(explainFile({ path: 'D:\\Downloads', type: 'folder' }).what, /下载文件夹/)
  assert.equal(explainFile({ path: 'D:\\project\\.vscode\\settings.json' }).kind, 'software-config')
  assert.equal(explainFile({ path: 'C:\\Users\\u\\NTUSER.DAT' }).kind, 'system-data')
})

test('Windows resource folders have precise purposes and protected children', () => {
  const examples = [
    ['C:\\Windows\\Cursors', /鼠标指针/],
    ['C:\\Windows\\Fonts', /字体/],
    ['C:\\Windows\\Media', /系统声音/],
    ['C:\\Windows\\Web\\Wallpaper', /壁纸/],
    ['C:\\Windows\\Resources\\Themes', /主题/]
  ]
  for (const [target, purpose] of examples) {
    const folder = explainFile({ path: target, type: 'folder' })
    assert.equal(folder.kind, 'system-data')
    assert.equal(folder.owner, 'Windows')
    assert.match(folder.what, purpose)
    assert.equal(folder.preserve, true)
  }
  const cursor = explainFile({ path: 'C:\\Windows\\Cursors\\aero_arrow.cur', type: 'file' })
  assert.equal(cursor.kind, 'system-data')
  assert.match(cursor.what, /鼠标指针/)
  const unrelated = explainFile({ path: 'C:\\Windows\\Cursors\\notes.txt', type: 'file' })
  assert.equal(unrelated.kind, 'system-data')
  assert.match(unrelated.what, /具体作用仍需/)
  assert.equal(explainFile({ path: 'D:\\User\\Cursors', type: 'folder' }).kind, 'unknown')
  assert.doesNotMatch(explainFile({ path: 'C:\\Windows\\CursorsBackup', type: 'folder' }).what, /鼠标指针/)
  assert.equal(explainFile({ path: 'C:\\Windows\\SoftwareDistribution\\Download\\data.cab', type: 'file' }).kind, 'windows-update-cache')
  assert.match(explainFile({ path: 'C:\\Windows\\Unlisted', type: 'folder' }).what, /具体功能尚未核实/)
  assert.equal(explainFile({ path: 'D:\\User\\busy.ani', type: 'file' }).kind, 'cursor-resource')
})
