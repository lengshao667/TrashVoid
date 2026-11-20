const test = require('node:test')
const assert = require('node:assert/strict')
const {
  buildInstalledSoftwareLocations,
  createInstalledSoftwareIndex,
  clearInstalledSoftwareIndex,
  installedSoftwareLocationCount,
  installedSoftwareLocations,
  lookupInstalledSoftwareOwner,
  setInstalledSoftwareLocations
} = require('./installed-software-index')
const { contextFor } = require('./file-context')
const { explainFile } = require('./file-explainer')
const { fileActionPolicy } = require('./file-action-policy')

test.afterEach(() => clearInstalledSoftwareIndex())

test('Worker snapshots preserve ambiguous ownership without exposing mutable index state', () => {
  const original = buildInstalledSoftwareLocations([
    { name: 'First Fixture', location: 'D:\\Vendor\\SharedApp', identityVerified: true },
    { name: 'Second Fixture', location: 'D:\\Vendor\\SharedApp', identityVerified: true }
  ]).locations
  setInstalledSoftwareLocations(original)
  const snapshot = installedSoftwareLocations()
  assert.equal(snapshot[0].ambiguous, true)
  snapshot[0].names.pop()
  assert.equal(lookupInstalledSoftwareOwner('D:\\Vendor\\SharedApp\\file.tmp').names.length, 2)
  setInstalledSoftwareLocations(installedSoftwareLocations())
  assert.equal(lookupInstalledSoftwareOwner('D:\\Vendor\\SharedApp\\file.tmp').ambiguous, true)
})

test('An install record names the owner of files and folders inside its own directory', () => {
  const built = buildInstalledSoftwareLocations([
    { name: '某某办公软件', location: 'D:\\Some Vendor\\SomeProduct\\', identityVerified: true }
  ])
  assert.deepEqual(built.locations, [{ directory: 'd:\\some vendor\\someproduct', name: '某某办公软件' }])

  setInstalledSoftwareLocations(built.locations)
  assert.equal(lookupInstalledSoftwareOwner('D:\\Some Vendor\\SomeProduct\\Cache').name, '某某办公软件')
  assert.equal(lookupInstalledSoftwareOwner('D:\\Some Vendor\\SomeProduct\\Cache\\item.dat').name, '某某办公软件')
  assert.equal(lookupInstalledSoftwareOwner('D:\\Some Vendor\\SomeProduct').name, '某某办公软件')
})

test('A nearby directory is never claimed by a lookalike name', () => {
  setInstalledSoftwareLocations(buildInstalledSoftwareLocations([
    { name: '某某办公软件', location: 'D:\\Some Vendor\\SomeProduct', identityVerified: true }
  ]).locations)
  assert.equal(lookupInstalledSoftwareOwner('D:\\Some Vendor\\SomeProduct Copy\\Cache'), null)
  assert.equal(lookupInstalledSoftwareOwner('D:\\Some Vendor\\SomeProductBeta\\Cache'), null)
  assert.equal(lookupInstalledSoftwareOwner('D:\\Some Vendor'), null)
  assert.equal(lookupInstalledSoftwareOwner('D:\\Elsewhere\\SomeProduct'), null)
})

test('Container locations are refused so one launcher cannot claim every folder underneath', () => {
  const built = buildInstalledSoftwareLocations([
    { name: 'Steam', location: 'C:\\Program Files (x86)', identityVerified: true },
    { name: '某启动器', location: 'C:\\Program Files', identityVerified: true },
    { name: '某启动器', location: 'D:\\Games', identityVerified: true },
    { name: '某启动器', location: 'D:\\', identityVerified: true },
    { name: '某启动器', location: 'C:\\Users\\someone', identityVerified: true },
    { name: '某启动器', location: 'C:\\Users\\someone\\AppData\\Local', identityVerified: true },
    { name: '某启动器', location: 'C:\\Users\\someone\\Desktop', identityVerified: true },
    { name: '某启动器', location: 'C:\\Windows\\System32', identityVerified: true },
    { name: 'Steam', location: 'D:\\SteamLibrary\\steamapps\\common', identityVerified: true }
  ])
  assert.deepEqual(built.locations, [])
})

test('A real application folder is kept even when it sits under a container', () => {
  const built = buildInstalledSoftwareLocations([
    { name: '某编辑器', location: 'C:\\Users\\someone\\AppData\\Local\\Programs\\SomeEditor', identityVerified: true },
    { name: '某游戏', location: 'D:\\SteamLibrary\\steamapps\\common\\SomeGame', identityVerified: true }
  ])
  assert.deepEqual(built.locations.map(item => item.directory), [
    'c:\\users\\someone\\appdata\\local\\programs\\someeditor',
    'd:\\steamlibrary\\steamapps\\common\\somegame'
  ])
})

test('An executable path stands in for its own folder and a verified record beats a shortcut', () => {
  const built = buildInstalledSoftwareLocations([
    { name: '某工具', executablePath: 'D:\\Tools\\SomeTool\\SomeTool.exe', identityVerified: false },
    { name: '某工具（正式登记）', executablePath: 'D:\\Tools\\SomeTool\\SomeTool.exe', identityVerified: true }
  ])
  assert.deepEqual(built.locations, [{ directory: 'd:\\tools\\sometool', name: '某工具（正式登记）' }])
})

test('A display name with a version tail keeps its readable part and an unreadable name is dropped', () => {
  setInstalledSoftwareLocations(buildInstalledSoftwareLocations([
    { name: '某软件 - 14.44.35211', location: 'D:\\Vendor\\Product', identityVerified: true }
  ]).locations)
  assert.equal(lookupInstalledSoftwareOwner('D:\\Vendor\\Product\\cache').name, '某软件')

  setInstalledSoftwareLocations(buildInstalledSoftwareLocations([
    { name: '某软件 (x64) - 14.4.0', location: 'D:\\Vendor\\Product', identityVerified: true }
  ]).locations)
  assert.equal(lookupInstalledSoftwareOwner('D:\\Vendor\\Product\\cache').name, '某软件 (x64)')

  // A registry field that reads like a whole sentence is refused, not truncated into the
  // middle of a user-facing explanation.
  assert.deepEqual(buildInstalledSoftwareLocations([
    { name: '这是一条长得完全不像软件名称而像一句说明文字的登记项，用来验证它不会被塞进用户读的句子里', location: 'D:\\Vendor\\Product', identityVerified: true }
  ]).locations, [])
  assert.deepEqual(buildInstalledSoftwareLocations([
    { name: 'Microsoft Visual C++ 2015-2022 Redistributable (x64) Runtime Package', location: 'D:\\Vendor\\Product', identityVerified: true }
  ]).locations, [])
  assert.deepEqual(buildInstalledSoftwareLocations([
    { name: '   ', location: 'D:\\Vendor\\Product', identityVerified: true }
  ]).locations, [])
})

test('A rebuilt index replaces the previous one instead of accumulating stale records', () => {
  setInstalledSoftwareLocations([{ directory: 'D:\\Old\\Product', name: '旧软件' }])
  assert.equal(installedSoftwareLocationCount(), 1)
  setInstalledSoftwareLocations([{ directory: 'D:\\New\\Product', name: '新软件' }])
  assert.equal(installedSoftwareLocationCount(), 1)
  assert.equal(lookupInstalledSoftwareOwner('D:\\Old\\Product\\cache'), null)
  assert.equal(lookupInstalledSoftwareOwner('D:\\New\\Product\\cache').name, '新软件')
  clearInstalledSoftwareIndex()
  assert.equal(lookupInstalledSoftwareOwner('D:\\New\\Product\\cache'), null)
})

test('The explanation is the only thing the owner name changes', () => {
  const target = 'D:\\Some Vendor\\SomeProduct\\cache\\payload.dat'
  const withoutIndex = explainFile({ path: target })
  const contextWithoutIndex = contextFor(target, 'file')

  setInstalledSoftwareLocations([{ directory: 'd:\\some vendor\\someproduct', name: '某某软件' }])
  const withIndex = explainFile({ path: target })
  const contextWithIndex = contextFor(target, 'file')

  assert.equal(withIndex.owner, '某某软件')
  assert.equal(contextWithIndex.owner, '某某软件')
  assert.match(contextWithIndex.ownerEvidence, /本机安装记录/)
  assert.doesNotMatch(contextWithIndex.ownerEvidence, /已知软件名称/)
  // The conclusion source is unchanged, so a scan can still tell how much was verified.
  assert.equal(withIndex.kind, withoutIndex.kind)
  assert.equal(withIndex.source, withoutIndex.source)
  assert.equal(Boolean(withIndex.preserve), Boolean(withoutIndex.preserve))
  assert.match(withIndex.what, /某某软件/)
  assert.match(withIndex.what, /尚未确认/)
})

test('Identifying an owner never grants or removes deletion permission', () => {
  const files = ['payload.dat', 'trace.log', 'notes.txt', 'photo.jpg', 'bundle.zip', 'setup.exe']
  for (const name of files) {
    const target = `D:\\Some Vendor\\SomeProduct\\cache\\${name}`
    const withoutIndex = explainFile({ path: target })
    setInstalledSoftwareLocations([{ directory: 'd:\\some vendor\\someproduct', name: '某某软件' }])
    const withIndex = explainFile({ path: target })
    clearInstalledSoftwareIndex()

    const item = explanation => ({
      path: target, kind: 'file', bytes: 2048, mtimeMs: 1700000000000,
      roleKind: explanation.kind, formatKind: explanation.kind, preserve: explanation.preserve === true
    })
    const before = fileActionPolicy(item(withoutIndex), { apps: [], exclusions: [] })
    const after = fileActionPolicy(item(withIndex), { apps: [], exclusions: [] })
    assert.equal(after.canDelete, before.canDelete, name)
  }
})

test('The owner name is never invented from a directory name alone', () => {
  const built = buildInstalledSoftwareLocations([
    { name: '某软件', location: 'D:\\Vendor\\SomeProduct', identityVerified: true }
  ])
  setInstalledSoftwareLocations(built.locations)
  // Nothing in the index, nothing to report: an unnamed folder stays unnamed.
  assert.equal(contextFor('D:\\Vendor\\SomeProduct\\file.dat', 'file').owner, '某软件')
  assert.equal(contextFor('D:\\Vendor\\SomeProduct Beta\\file.dat', 'file').owner, '')
  assert.equal(contextFor('D:\\Unregistered\\Anything\\file.dat', 'file').owner, '')
})

test('Unverified shortcuts, icon folders and size folders are not installation evidence', () => {
  const built = buildInstalledSoftwareLocations([
    { name: '便携候选', source: 'shortcut', identityVerified: false, location: 'D:\\Vendor\\Portable' },
    { name: '图标候选', identityVerified: true, iconPath: 'D:\\Shared\\Icons\\app.ico', sizePath: 'D:\\Shared\\Measurements' },
    { name: '正式应用', identityVerified: true, location: 'D:\\Vendor\\Product', iconPath: 'D:\\Shared\\Icons\\app.ico' }
  ])
  assert.deepEqual(built.locations, [{ directory: 'd:\\vendor\\product', name: '正式应用' }])
})

test('Shared installation roots are ambiguous regardless of enumeration order', () => {
  const entries = ['AppOne', 'AppTwo'].map(name => ({ name, identityVerified: true, location: 'D:\\Shared\\Product' }))
  const first = buildInstalledSoftwareLocations(entries).locations
  assert.deepEqual(first, buildInstalledSoftwareLocations([...entries].reverse()).locations)
  setInstalledSoftwareLocations([{ directory: 'D:\\Shared', name: '父软件' }, ...first])
  const hit = lookupInstalledSoftwareOwner('D:\\Shared\\Product\\cache')
  assert.equal(hit.name, '')
  assert.equal(hit.ambiguous, true)
  assert.match(hit.evidence, /不能确定唯一归属/)
  assert.equal(contextFor('D:\\Shared\\Product\\data.dat', 'file').owner, '')
})

test('A specific registered game beats a launcher ancestor, not an exact curated identity', () => {
  setInstalledSoftwareLocations(buildInstalledSoftwareLocations([
    { name: '未收录的游戏', identityVerified: true, location: 'D:\\Steam\\steamapps\\common\\UnexpectedGame' },
    { name: '不同登记名', identityVerified: true, location: 'D:\\Apps\\Google\\Chrome' }
  ]).locations)
  assert.equal(contextFor('D:\\Steam\\steamapps\\common\\UnexpectedGame\\content.dat', 'file').owner, '未收录的游戏')
  assert.equal(contextFor('D:\\Apps\\Google\\Chrome\\content.dat', 'file').owner, 'Google Chrome')
  assert.equal(contextFor('C:\\Windows\\System32\\kernel32.dll', 'file').role.kind, 'system-data')
  const system = explainFile({ path: 'C:\\Windows\\System32\\kernel32.dll' })
  assert.equal(fileActionPolicy({ path: 'C:\\Windows\\System32\\kernel32.dll', kind: 'file', roleKind: system.kind, bytes: 2048 }, { apps: [], exclusions: [] }).canDelete, false)
})

test('Malformed registry names cannot carry local paths into software identity', () => {
  for (const name of ['C:\\Users\\Alice\\PrivateApp', '\\\\server\\private\\app', 'file:///C:/Users/Alice/PrivateApp']) {
    assert.deepEqual(buildInstalledSoftwareLocations([{ name, identityVerified: true, location: 'D:\\Vendor\\Tool' }]).locations, [])
  }
})

test('Old snapshots and basic snapshots cannot overwrite a current detailed index', () => {
  const inventory = { revision: () => 2 }
  const index = createInstalledSoftwareIndex({ inventory })
  const entry = name => [{ name, identityVerified: true, location: `D:\\Vendor\\${name}` }]
  index.apply({ revision: 2, phase: 'complete', items: entry('NewApp') })
  index.apply({ revision: 1, phase: 'complete', items: entry('OldApp') })
  index.apply({ revision: 2, phase: 'basic', items: entry('BasicApp') })
  assert.equal(lookupInstalledSoftwareOwner('D:\\Vendor\\NewApp\\cache').name, 'NewApp')
  assert.equal(lookupInstalledSoftwareOwner('D:\\Vendor\\OldApp\\cache'), null)
  assert.equal(lookupInstalledSoftwareOwner('D:\\Vendor\\BasicApp\\cache'), null)
  index.invalidate()
  assert.equal(installedSoftwareLocationCount(), 0)
})

test('Index requests deduplicate, invalidate and reject late results after uninstall', async () => {
  let revision = 0, calls = 0, releaseOld
  const snapshot = name => ({ revision, phase: 'basic', items: [{ name, identityVerified: true, location: `D:\\Vendor\\${name}` }] })
  const oldSnapshot = snapshot('OldApp')
  const inventory = { revision: () => revision, basic: () => {
    calls++
    return calls === 1 ? new Promise(resolve => { releaseOld = resolve }) : Promise.resolve(snapshot('NewApp'))
  } }
  const index = createInstalledSoftwareIndex({ inventory })
  const pending = index.ensure()
  assert.equal(index.ensure(), pending)
  await Promise.resolve()
  revision++
  index.invalidate()
  const current = await index.ensure()
  releaseOld(oldSnapshot)
  assert.deepEqual(await pending, current)
  assert.equal(calls, 2)
  assert.equal(lookupInstalledSoftwareOwner('D:\\Vendor\\OldApp\\cache'), null)
  assert.equal(lookupInstalledSoftwareOwner('D:\\Vendor\\NewApp\\cache').name, 'NewApp')
})

test('An empty completed index is cached, not rebuilt on every scan', async () => {
  let calls = 0
  const index = createInstalledSoftwareIndex({ inventory: { revision: () => 0, basic: async () => { calls++; return { revision: 0, phase: 'basic', items: [] } } } })
  await index.ensure(); await index.ensure()
  assert.equal(calls, 1)
})

test('Context-dependent format recognition still preserves data and cannot open deletion', () => {
  const target = 'D:\\Vendor\\NumericalTool\\result.mat'
  const before = explainFile({ path: target })
  setInstalledSoftwareLocations(buildInstalledSoftwareLocations([{ name: 'MATLAB', identityVerified: true, location: 'D:\\Vendor\\NumericalTool' }]).locations)
  const after = explainFile({ path: target })
  const item = explanation => ({ path: target, kind: 'file', bytes: 2048, roleKind: explanation.kind, preserve: explanation.preserve === true })
  assert.equal(fileActionPolicy(item(before), { apps: [], exclusions: [] }).canDelete, false)
  assert.equal(fileActionPolicy(item(after), { apps: [], exclusions: [] }).canDelete, false)
})

test('Registered third-party applications under Windows are not mistaken for system ownership', () => {
  setInstalledSoftwareLocations(buildInstalledSoftwareLocations([
    { name: '第三方工具', identityVerified: true, location: 'C:\\Windows\\VendorProduct' },
    { name: '冒充系统目录', identityVerified: true, location: 'C:\\Windows\\System32\\VendorProduct' }
  ]).locations)
  assert.equal(contextFor('C:\\Windows\\VendorProduct\\data.qzx', 'file').owner, '第三方工具')
  assert.equal(lookupInstalledSoftwareOwner('C:\\Windows\\System32\\VendorProduct\\data.qzx'), null)
  assert.equal(contextFor('C:\\Windows\\System32\\VendorProduct\\data.qzx', 'file').role.kind, 'system-data')
})
