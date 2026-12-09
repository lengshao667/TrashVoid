const test = require('node:test')
const assert = require('node:assert/strict')
const path = require('node:path').win32
const { findHistoricalLeftovers, ownerInstalled, historyInstalled } = require('./historical-leftovers')
const { normalize } = require('./uninstall-residue-policy')

function fixture() {
  const environment = { APPDATA: 'C:\\Users\\Tester\\AppData\\Roaming', LOCALAPPDATA: 'C:\\Users\\Tester\\AppData\\Local', PROGRAMDATA: 'C:\\ProgramData' }
  const nodes = new Map()
  function add(target, kind = 'directory', bytes = 0) {
    const parent = path.dirname(target)
    if (parent !== target && !nodes.has(normalize(parent))) add(parent)
    nodes.set(normalize(target), { target, kind, size: bytes, dev: 1, ino: nodes.size + 1, mtimeMs: 1, ctimeMs: 1, birthtimeMs: 1, nlink: 1 })
  }
  for (const root of Object.values(environment)) add(root)
  const missing = () => Object.assign(Error('missing'), { code: 'ENOENT' })
  const filesystem = {
    lstat: async target => { const value = nodes.get(normalize(target)); if (!value) throw missing(); return { ...value, isDirectory: () => value.kind === 'directory', isFile: () => value.kind === 'file', isSymbolicLink: () => value.kind === 'link' } },
    readdir: async target => [...nodes.values()].filter(node => normalize(node.target) !== normalize(target) && normalize(path.dirname(node.target)) === normalize(target)).map(node => ({ name: path.basename(node.target), isFile: () => node.kind === "file", isDirectory: () => node.kind === "directory", isSymbolicLink: () => node.kind === "link" }))
  }
  return { environment, filesystem, add, nodes, scan: options => findHistoricalLeftovers({ registered: [], environment, filesystem, storageProbe: async () => ({ allowed: true }), ...options }) }
}

test('old data is discovered after every installation record has disappeared, without deletion authority', async () => {
  const f = fixture(), folder = f.environment.APPDATA + '\\Tencent\\WeChat'
  f.add(folder + '\\account.db', 'file', 901)
  const result = await f.scan()
  assert.equal(result.items.length, 1)
  assert.equal(result.items[0].owner, '微信'); assert.equal(result.items[0].bytes, 901)
  assert.equal(result.items[0].selectable, false); assert.equal(result.token, null)
  assert.match(result.items[0].reason, /不能证明软件已卸载/)
  assert.ok(!('fileIdentity' in result.items[0]))
})
test('known aliases, versioned names, package names and installed paths suppress live-app candidates', async () => {
  const f = fixture(), folder = f.environment.LOCALAPPDATA + '\\Google\\Chrome'
  f.add(folder + '\\profile.db', 'file', 800)
  for (const record of [{ name: 'Google Chrome 120.0' }, { name: 'Chrome.Package_1.0' }, { name: '其他名称', location: folder }, { name: '其他名称', location: folder + '\\Profile' }]) {
    assert.equal((await f.scan({ registered: [record] })).items.length, 0)
  }
  assert.ok(ownerInstalled('微信', [{ name: 'WeChat 4.0.1' }]))
  assert.ok(historyInstalled({ name: 'ExampleApp 1.0', location: 'D:\\Apps\\Example' }, [{ name: 'ExampleApp 2.0', location: 'E:\\New' }]))
})
test('same-name unknown software data can use a local uninstall record but remains read-only', async () => {
  const f = fixture(), folder = f.environment.APPDATA + '\\ExampleApp'
  f.add(folder + '\\settings.json', 'file', 50)
  const result = await f.scan({ catalogue: [], tracked: [{ record: { name: 'ExampleApp', location: 'D:\\Apps\\ExampleApp' } }] })
  assert.equal(result.items.length, 1); assert.equal(result.items[0].owner, 'ExampleApp')
  assert.match(result.items[0].evidence[0], /卸载记录.*没有卸载前/)
  assert.equal(result.items[0].selectable, false)
})
test('ignored, tracked-install and redirected folders are never added as old-data candidates', async () => {
  for (const mode of ['ignored', 'tracked', 'link', 'ancestor-link']) {
    const f = fixture(), folder = f.environment.APPDATA + '\\WeChat'
    f.add(folder + '\\data.db', 'file', 100)
    const options = {}
    if (mode === 'ignored') options.exclusions = [{ path: folder }]
    if (mode === 'tracked') options.tracked = [{ record: { name: '微信', location: folder } }]
    if (mode === 'link') f.nodes.get(normalize(folder)).kind = 'link'
    if (mode === 'ancestor-link') f.nodes.get(normalize(f.environment.APPDATA)).kind = 'link'
    assert.equal((await f.scan(options)).items.length, 0, mode)
  }
})
test('generic vendor, system, unknown and personal-document roots are not inferred as apps', async () => {
  const f = fixture()
  for (const name of ['Microsoft', 'Tencent', 'Unclear', 'Temp']) f.add(f.environment.APPDATA + '\\' + name + '\\data.bin', 'file', 100)
  f.add('C:\\Users\\Tester\\Documents\\WeChat\\chats.db', 'file', 900)
  assert.equal((await f.scan()).items.length, 0)
})
test('partial size and limits are explicit; failed inventory never implies an uninstalled app', async () => {
  const f = fixture(), folder = f.environment.APPDATA + '\\WeChat'
  for (let index = 0; index < 1502; index++) f.add(folder + '\\data-' + index + '.db', 'file', 1)
  const result = await f.scan()
  assert.equal(result.items[0].partial, true); assert.equal(result.items[0].bytes, 1500)
  assert.ok(result.partial); assert.ok(result.warnings.length)
  const limited = await f.scan({ maxDirectories: 0 })
  assert.ok(limited.partial); assert.equal(limited.items.length, 0)
  await assert.rejects(f.scan({ registered: null }), /安装清单/)
})

test('deep scan reaches custom folders on multiple drives without including unknown or redirected data', async () => {
  const f = fixture()
  const old = 'D:\\MyApps\\Archive\\Version 1\\Example Tool'
  const live = 'D:\\MyApps\\Archive\\Installed Tool'
  const second = 'E:\\Software\\nested\\subfolder\\WeChat'
  f.add(old + '\\settings.db', 'file', 80)
  f.add(live + '\\data.db', 'file', 90)
  f.add(second + '\\account.db', 'file', 900)
  f.add('E:\\Software\\unknown\\stuff.bin', 'file', 100)
  f.add('E:\\Documents\\WeChat\\document.db', 'file', 100)
  f.add('E:\\Elsewhere\\WeChat\\file.bin', 'file', 100)
  f.nodes.get(normalize('E:\\Elsewhere')).kind = 'link'
  const out = await f.scan({ deep: true, roots: ['D:\\', 'E:\\'], registered: [{ name: 'Installed Tool', location: live }],
    tracked: [{ record: { name: 'Example Tool', location: 'C:\\FormerInstall\\Example Tool' } }] })
  assert.deepEqual(out.items.map(row => row.owner).sort(), ['Example Tool', '微信'])
  assert.equal(out.token, null)
  assert.ok(out.items.every(row => row.selectable === false && row.sizeUnknown === true))
  assert.match(out.warnings.join(' '), /不扫描全注册表/)
})
test('deep scan stops explicitly on abort and reports snapshot limits', async () => {
  const f = fixture()
  f.add('D:\\Apps\\vendor\\WeChat\\account.db', 'file', 100)
  const limited = await f.scan({ deep: true, roots: ['D:\\'], maxDirectories: 1 })
  assert.equal(limited.partial, true)
  assert.match(limited.warnings.join(' '), /部分/)
  await assert.rejects(f.scan({ deep: true, roots: ['D:\\'], signal: AbortSignal.abort() }), { code: 'ABORT_ERR' })
})
