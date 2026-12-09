const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { randomUUID, randomBytes, createCipheriv, createDecipheriv } = require('node:crypto')
const { promisify } = require('node:util')
const { execFile } = require('node:child_process')
const { normalize, inside, rootProblem, statStamp, sameStamp, classifyFile, validRegistrySnapshot, referenceTarget, registryFingerprint, RUN_KEYS, APP_PATHS } = require('./uninstall-residue-policy')
const { createUninstallResidueManager, digestFile, registryOwned } = require('./uninstall-residue-manager')
const { createRecoveryStore } = require('./residue-recovery-store')
const { createWindowsResidueAdapter } = require('./windows-residue')

const root = 'C:\\Apps\\ResidueTest'
const app = { name: 'Residue Test', registryKey: 'HKCU\\Uninstall\\ResidueTest', location: root, executablePath: root + '\\app.exe' }
const startup = () => ({ kind: 'registry-value', hive: 'HKCU', view: 'Registry64', key: RUN_KEYS[0], values: [{ name: 'ResidueTest', type: 'String', value: '"' + app.executablePath + '" --start' }], subKeys: [] })
const appPath = () => ({ ...startup(), kind: 'registry-key', key: APP_PATHS + 'app.exe', values: [{ name: '', type: 'String', value: app.executablePath }] })

function fixture(options = {}) {
  const nodes = new Map(), records = new Map(), registered = [app], exclusions = [], snapshots = [startup(), appPath()], bin = [], events = []
  let inode = 1, clock = 100000, references = { complete: true, items: [] }, busy = false
  const missing = () => Object.assign(new Error('missing'), { code: 'ENOENT' })
  function add(target, kind = 'file', content = 'fixture') {
    const value = { target, kind, content, ino: inode++, dev: 1, size: kind === 'file' ? content.length : 0, nlink: 1, birthtimeMs: 1, mtimeMs: 1, ctimeMs: 1 }
    nodes.set(normalize(target), value)
    return value
  }
  for (const directory of ['C:\\', 'C:\\Apps', root, root + '\\config', root + '\\plugins', 'C:\\$Recycle.Bin', 'C:\\$Recycle.Bin\\Fixture']) add(directory, 'directory')
  add(app.executablePath); add(root + '\\engine.dll'); add(root + '\\app.log'); add(root + '\\settings.json'); add(root + '\\config\\user.pak'); add(root + '\\plugins\\plugin.dll')
  const filesystem = {
    lstat: async target => {
      const item = nodes.get(normalize(target)); if (!item) throw missing()
      return { ...item, isFile: () => item.kind === 'file', isDirectory: () => item.kind === 'directory', isSymbolicLink: () => item.kind === 'link' }
    },
    readdir: async target => [...nodes.values()].filter(item => normalize(path.win32.dirname(item.target)) === normalize(target) && normalize(item.target) !== normalize(target)).map(item => ({ name: path.win32.basename(item.target) }))
  }
  const store = {
    save: async value => { events.push('save'); if (options.save) await options.save(value, events); records.set(value.id, structuredClone(value)) },
    read: async id => structuredClone(records.get(id)),
    list: async () => ({ records: [...records.values()].map(value => structuredClone(value)), warnings: [] })
  }
  const same = (a, b) => a.kind === b.kind && a.key === b.key && a.view === b.view
  const registry = {
    capture: async () => structuredClone(snapshots),
    references: async () => structuredClone(references),
    read: async snapshot => structuredClone(snapshots.find(item => same(item, snapshot)) || null),
    remove: async snapshot => {
      const index = snapshots.findIndex(item => same(item, snapshot))
      if (index < 0) return { status: 'missing' }
      if (registryFingerprint(snapshots[index]) !== registryFingerprint(snapshot)) return { status: 'changed' }
      events.push('remove-registry'); snapshots.splice(index, 1); return { status: 'removed' }
    },
    restore: async snapshot => {
      const existing = snapshots.find(item => same(item, snapshot))
      if (existing) return { status: registryFingerprint(existing) === registryFingerprint(snapshot) ? 'already-present' : 'conflict' }
      snapshots.push(structuredClone(snapshot)); events.push('restore-registry'); return { status: 'restored' }
    }
  }
  const dependencies = { registry, store, filesystem, storageProbe: async () => ({ allowed: true }), now: () => clock, listRegisteredApps: async () => registered, listExclusions: async () => exclusions,
    operationBusy: () => busy,
    hashFile: async (target, stamp) => { if (options.hash) await options.hash(target, stamp); return nodes.get(normalize(target))?.content || '' },
    captureRecycleBinState: async () => ({ roots: ['C:\\$Recycle.Bin\\Fixture'], metadataPaths: [] }),
    findNewRecycleItems: async targets => bin.filter(item => targets.some(target => normalize(target) === normalize(item.originalPath))),
    trashItem: async (target, identity) => {
      assert.ok([...records.values()].some(record => record.items.some(item => item.snapshot.path === target && item.hash)), 'hash and encrypted journal saved before trash')
      events.push('trash'); const item = nodes.get(normalize(target)), payloadPath = 'C:\\$Recycle.Bin\\Fixture\\$R' + bin.length
      assert.equal(identity.ino, String(item.ino)); assert.equal(identity.dev, String(item.dev))
      add(payloadPath, 'file', item.content); nodes.delete(normalize(target)); bin.push({ originalPath: target, bytes: item.size, payloadPath })
      if (options.trash) await options.trash()
    },
    restoreRecycleBinItems: async items => ({ results: items.map(item => {
      assert.ok(!nodes.has(normalize(item.originalPath)), 'never overwrite a new file')
      add(item.originalPath, 'file', nodes.get(normalize(item.payloadPath)).content); nodes.delete(normalize(item.payloadPath)); events.push('restore-file')
      return { status: 'restored' }
    }) }), onChanged: async () => events.push('changed'), ...options.dependencies }
  const manager = createUninstallResidueManager(dependencies)
  async function removed() {
    const baseline = await manager.capture(app)
    registered.splice(0); nodes.delete(normalize(app.executablePath))
    return { baseline, preview: await manager.preview(app, baseline, 7) }
  }
  return { manager, dependencies, removed, add, nodes, records, registered, exclusions, snapshots, bin, events,
    advance: ms => { clock += ms }, setReferences: value => { references = value }, setBusy: value => { busy = value } }
}

test('All measured residue can be inspected beyond 300 without widening the 100-item cleanup limit', async () => {
  const f = fixture()
  for (let index = 0; index < 350; index++) f.add(root + '\\module-' + String(index).padStart(4, '0') + '.dll')
  const { preview } = await f.removed()
  assert.ok(preview.items.length > 300)
  const late = preview.items.find(item => item.name === 'module-0349.dll')
  assert.ok(late?.selectable)
  assert.ok(preview.items.every(item => !('snapshot' in item)))
  await assert.rejects(f.manager.clean(preview.token, preview.items.filter(item => item.selectable).slice(0, 101).map(item => item.id), 7), /1 至 100/)
  const result = await f.manager.clean(preview.token, [late.id], 7)
  assert.equal(result.cleaned, 1)
  assert.equal(f.bin.length, 1)
})

test('preview permits unchanged program/log residue but not settings, plugins or unknown files', async () => {
  const f = fixture(), { preview } = await f.removed()
  assert.deepEqual(preview.items.filter(item => item.selectable && item.kind === 'file').map(item => item.name).sort(), ['app.log', 'engine.dll'])
  assert.equal(preview.items.filter(item => item.selectable && item.kind !== 'file').length, 2)
  assert.ok(preview.items.every(item => !('snapshot' in item)))
})

test('new, modified, hardlinked and excluded files cannot be selected', async () => {
  const f = fixture(), { baseline } = await f.removed()
  f.add(root + '\\new.dll'); f.nodes.get(normalize(root + '\\engine.dll')).mtimeMs++
  f.nodes.get(normalize(root + '\\app.log')).nlink = 2
  f.exclusions.push({ path: root + '\\settings.json' })
  const preview = await f.manager.preview(app, baseline, 7)
  assert.equal(preview.items.filter(item => item.kind === 'file' && item.selectable).length, 0)
  assert.ok(preview.items.find(item => item.name === 'settings.json').reason.includes('忽略'))
})

test('system, personal, shared, broad, managed and ignored roots are blocked', () => {
  for (const location of ['C:\\', 'C:\\Windows\\Tool', 'C:\\ProgramData\\Tool', 'C:\\Apps', 'C:\\Program Files', 'C:\\Users\\Tester\\Downloads\\Tool', '\\\\host\\Tool']) {
    assert.ok(rootProblem({ ...app, location }, [], [], { environment: { USERPROFILE: 'C:\\Users\\Tester' } }), location)
  }
  assert.ok(rootProblem({ ...app, source: 'appx' }))
  assert.ok(rootProblem(app, [{ location: root + '\\Other' }]))
  assert.ok(rootProblem(app, [], [{ path: 'C:\\Apps' }]))
  assert.equal(rootProblem(app, [app], [], { ignoreSelf: true }), '')
  assert.equal(inside(root + 'Other', root), false)
})

test('registry allowlist protects HKLM, extra values, child keys and unrelated startup commands', () => {
  assert.ok(validRegistrySnapshot(startup())); assert.ok(validRegistrySnapshot(appPath()))
  for (const snapshot of [{ ...startup(), hive: 'HKLM' }, { ...startup(), key: 'Software\\Vendor' }, { ...appPath(), subKeys: ['Child'] }, { ...appPath(), key: APP_PATHS + 'child\\app.exe' }, { ...appPath(), values: [...appPath().values, { name: 'Profile', type: 'String', value: 'user data' }] }]) assert.equal(validRegistrySnapshot(snapshot), false)
  assert.equal(registryOwned({ ...appPath(), values: [...appPath().values, { name: 'Path', type: 'String', value: 'C:\\Other' }] }, root), false)
  assert.equal(referenceTarget({ ...startup(), values: [{ name: 'test', type: 'ExpandString', value: '"%APPROOT%\\app.exe" /start' }] }, { APPROOT: root }), app.executablePath)
})

test('game libraries and user data under an old launcher are preserved', () => {
  for (const suffix of ['steamapps\\common\\game.exe', 'games\\game.dll', 'shared\\tool.exe', 'accounts\\secret.log', 'mods\\content.pak']) {
    const item = { path: root + '\\' + suffix, stamp: ['1'], links: 1 }
    assert.equal(classifyFile(item, app, item).selectable, false)
  }
})

test('root-level chat logs, settings and backups remain protected despite program or temporary extensions', () => {
  for (const name of ['chat.log', 'messages.log', 'history.log', 'session.tmp', 'userdata.tmp', 'settings.dll', 'license.dll', 'backup.exe', '存档.tmp', '聊天记录.log', '账号配置.tmp']) {
    const item = { path: root + '\\' + name, stamp: ['1'], links: 1 }
    assert.equal(classifyFile(item, app, item).selectable, false, name)
  }
})

test('ambiguous PAK containers do not become removable program residue from extension alone', () => {
  const item = { path: root + '\\content.pak', stamp: ['1'], links: 1 }
  assert.equal(classifyFile(item, app, item).selectable, false)
})

test('links, changed root, restart and incomplete/live references block file cleanup', async () => {
  for (const mode of ['link', 'new-root', 'restart', 'incomplete', 'process']) {
    const f = fixture(), { baseline } = await f.removed()
    if (mode === 'link') f.nodes.get(normalize(root)).kind = 'link'
    if (mode === 'new-root') f.nodes.get(normalize(root)).ino++
    if (mode === 'incomplete') f.setReferences({ complete: false, items: [] })
    if (mode === 'process') f.setReferences({ complete: true, items: [{ kind: 'process', name: 'app.exe' }] })
    const preview = await f.manager.preview(app, baseline, 7, { restartRequired: mode === 'restart' })
    assert.equal(preview.items.filter(item => item.kind === 'file' && item.selectable).length, 0, mode)
    if (mode === 'restart') assert.ok(preview.items.every(item => !item.selectable))
  }
})

test('changed registry or existing program is never offered as stale registry residue', async () => {
  const f = fixture(), { baseline } = await f.removed()
  f.snapshots[0].values[0].value += ' --changed'
  let preview = await f.manager.preview(app, baseline, 7)
  assert.equal(preview.items.find(item => item.name === 'ResidueTest').selectable, false)
  f.add(app.executablePath)
  preview = await f.manager.preview(app, baseline, 7)
  assert.equal(preview.items.filter(item => item.kind !== 'file' && item.selectable).length, 0)
})

test('cleanup requires sender-owned unexpired selection and rejects protected or duplicate IDs', async () => {
  const f = fixture(), { preview } = await f.removed(), id = preview.items.find(item => item.selectable).id
  await assert.rejects(f.manager.clean(preview.token, [id], 8), /过期/)
  await assert.rejects(f.manager.clean(preview.token, [], 7), /1 至 100/)
  await assert.rejects(f.manager.clean(preview.token, [id, id], 7), /1 至 100/)
  await assert.rejects(f.manager.clean(preview.token, [preview.items.find(item => !item.selectable).id], 7), /不可清理/)
  f.advance(11 * 60 * 1000)
  await assert.rejects(f.manager.clean(preview.token, [id], 7), /过期/)
  assert.deepEqual(f.events, [])
})

test('journal saved before mutations; recycle and typed registry recovery survive manager recreation', async () => {
  const f = fixture(), { preview } = await f.removed()
  const result = await f.manager.clean(preview.token, preview.items.filter(item => item.selectable).map(item => item.id), 7)
  assert.equal(result.cleaned, 4); assert.equal(f.events[0], 'save')
  const restoredManager = createUninstallResidueManager(f.dependencies)
  assert.equal((await restoredManager.history()).records[0].pending, 4)
  const restored = await restoredManager.restore(result.backupId)
  assert.equal(restored.restored, 4); assert.equal(restored.skipped, 0)
  assert.equal(f.snapshots.length, 2)
  assert.equal((await restoredManager.history()).records[0].pending, 0)
})

test('A moved residue file still schedules record updates if the recovery journal fails afterwards', async () => {
  const updates = []
  const f = fixture({ save: async (_journal, events) => { if (events.includes('trash')) throw Error('disk full') },
    dependencies: { afterTrash: paths => updates.push(...paths) } })
  const { preview } = await f.removed()
  const item = preview.items.find(value => value.name === 'engine.dll')
  const result = await f.manager.clean(preview.token, [item.id], 7)
  assert.equal(result.cleaned, 1)
  assert.match(result.warning, /恢复记录更新失败/)
  assert.deepEqual(updates, [root + '\\engine.dll'])
})

test('initial backup failure leaves all files and registry intact', async () => {
  const f = fixture({ save: async () => { throw Error('disk full') } }), { preview } = await f.removed()
  await assert.rejects(f.manager.clean(preview.token, preview.items.filter(item => item.selectable).map(item => item.id), 7), /disk full/)
  assert.equal(f.bin.length, 0); assert.equal(f.snapshots.length, 2); assert.equal(f.manager.busy(), false)
})

test('uncertain post-mutation failure stops remaining cleanup and retains recoverable prepared journal', async () => {
  const f = fixture({ trash: async () => { throw Error('response lost') } }), { preview } = await f.removed()
  const result = await f.manager.clean(preview.token, preview.items.filter(item => item.kind === 'file' && item.selectable).map(item => item.id), 7)
  assert.equal(f.bin.length, 1); assert.ok(result.warning)
  assert.ok((await f.manager.history()).records[0].incomplete)
  const restore = await f.manager.restore(result.backupId)
  assert.equal(restore.restored, 1)
})

test('journal failure after mutation stops later items and supports backup recovery', async () => {
  const f = fixture({ save: async (value, events) => { if (events.filter(event => event === 'save').length === 3) throw Error('disk full') } }), { preview } = await f.removed()
  const result = await f.manager.clean(preview.token, preview.items.filter(item => item.kind === 'file' && item.selectable).map(item => item.id), 7)
  assert.equal(f.bin.length, 1); assert.match(result.warning, /停止/)
  assert.equal((await f.manager.restore(result.backupId)).restored, 1)
})

test('fresh checks protect changes, active references and reinstallation after preview', async () => {
  for (const mode of ['file', 'references', 'registration', 'same-name']) {
    const f = fixture(), { preview } = await f.removed(), target = preview.items.find(item => item.name === 'engine.dll')
    if (mode === 'file') f.nodes.get(normalize(target.target)).mtimeMs++
    if (mode === 'references') f.setReferences({ complete: false, items: [] })
    if (mode === 'registration') f.registered.push(app)
    if (mode === 'same-name') f.registered.push({ ...app, registryKey: 'different', location: 'C:\\Other' })
    if (mode === 'file') assert.equal((await f.manager.clean(preview.token, [target.id], 7)).cleaned, 0)
    else await assert.rejects(f.manager.clean(preview.token, [target.id], 7))
    assert.equal(f.bin.length, 0, mode)
  }
})

test('long hash triggers fresh dependency check before moving file', async () => {
  let f
  f = fixture({ hash: async () => { f.advance(3000); f.setReferences({ complete: true, items: [{ kind: 'process', name: 'new.exe' }] }) } })
  const { preview } = await f.removed(), target = preview.items.find(item => item.name === 'engine.dll')
  assert.equal((await f.manager.clean(preview.token, [target.id], 7)).cleaned, 0)
  assert.equal(f.bin.length, 0)
})

test('restore skips new same-name files, changed payloads and missing recycle entries', async () => {
  for (const mode of ['conflict', 'changed', 'missing', 'root-changed']) {
    const f = fixture(), { preview } = await f.removed(), target = preview.items.find(item => item.name === 'engine.dll')
    const result = await f.manager.clean(preview.token, [target.id], 7)
    if (mode === 'conflict') f.add(target.target, 'file', 'new user content')
    if (mode === 'changed') f.nodes.get(normalize(f.bin[0].payloadPath)).content = 'different'
    if (mode === 'missing') { f.nodes.delete(normalize(f.bin[0].payloadPath)); f.bin.splice(0) }
    if (mode === 'root-changed') f.nodes.get(normalize(root)).ino++
    const restored = await f.manager.restore(result.backupId)
    assert.equal(restored.restored, 0, mode); assert.equal(restored.skipped, 1, mode)
    if (mode === 'conflict') assert.equal(f.nodes.get(normalize(target.target)).content, 'new user content')
  }
})

test('restore never overwrites changed registry; reinstalled app blocks recovery', async () => {
  const f = fixture(), { preview } = await f.removed(), target = preview.items.find(item => item.name === 'ResidueTest')
  const result = await f.manager.clean(preview.token, [target.id], 7)
  f.snapshots.push({ ...startup(), values: [{ ...startup().values[0], value: 'C:\\Other\\app.exe' }] })
  assert.equal((await f.manager.restore(result.backupId)).results[0].status, 'conflict')
  f.registered.push(app)
  await assert.rejects(f.manager.restore(result.backupId), /重新安装/)
})

test('concurrent uninstall prevents cleanup and restore', async () => {
  const f = fixture(), { preview } = await f.removed()
  f.setBusy(true)
  await assert.rejects(f.manager.clean(preview.token, [preview.items[0].id], 7), /正在进行/)
  await assert.rejects(f.manager.restore(randomUUID()), /正在进行/)
})

function encryptedFixture() {
  const key = randomBytes(32)
  return { isEncryptionAvailable: () => true,
    encryptString: text => { const iv = randomBytes(12), cipher = createCipheriv('aes-256-gcm', key, iv); const encrypted = Buffer.concat([cipher.update(text, 'utf8'), cipher.final()]); return Buffer.concat([iv, cipher.getAuthTag(), encrypted]) },
    decryptString: buffer => { const cipher = createDecipheriv('aes-256-gcm', key, buffer.subarray(0, 12)); cipher.setAuthTag(buffer.subarray(12, 28)); return Buffer.concat([cipher.update(buffer.subarray(28)), cipher.final()]).toString('utf8') } }
}

test('encrypted recovery store persists across restart, detects corruption, and rejects path traversal', async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'trashvoid-residue-test-'))
  t.after(() => fs.rm(directory, { recursive: true, force: true }))
  const encryption = encryptedFixture(), store = createRecoveryStore({ directory, encryption })
  const record = { id: randomUUID(), version: 1, app: { name: 'PrivateApp', root }, createdAt: Date.now(), items: [] }
  await store.save(record); record.items.push({ kind: 'file', state: 'cleaned' }); await store.save(record)
  const file = path.join(directory, record.id + '.json'), data = await fs.readFile(file, 'utf8')
  assert.equal(data.includes('PrivateApp'), false); assert.equal(data.includes(root), false)
  const reopened = createRecoveryStore({ directory, encryption })
  assert.deepEqual(await reopened.read(record.id), record)
  await assert.rejects(reopened.read('../outside'), /编号/)
  const envelope = JSON.parse(data), bytes = Buffer.from(envelope.encrypted, 'base64'); bytes[30] ^= 0xff
  await fs.writeFile(file, JSON.stringify({ ...envelope, encrypted: bytes.toString('base64') }))
  await assert.rejects(reopened.read(record.id), /损坏/)
  assert.equal((await reopened.list()).warnings.length, 1)
})

test('unavailable encryption refuses cleanup journal', async () => {
  const store = createRecoveryStore({ directory: 'unused', encryption: { isEncryptionAvailable: () => false } })
  await assert.rejects(store.save({ id: randomUUID() }), /无法加密/)
})

test('digest verification uses async file reads and rejects changed metadata', async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'trashvoid-residue-hash-'))
  t.after(() => fs.rm(directory, { recursive: true, force: true }))
  const target = path.join(directory, 'fixture.dll'); await fs.writeFile(target, 'abc')
  assert.equal(await digestFile(target), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad')
  await assert.rejects(digestFile(target, ['different']), /变化/)
})

test('native adapter scopes payload, filters unrelated capture and fails closed on reference query error', async () => {
  const seen = [], adapter = createWindowsResidueAdapter({ run: async (file, args, options) => {
    const payload = JSON.parse(Buffer.from(options.env.TRASHVOID_RESIDUE_PAYLOAD, 'base64').toString('utf8')); seen.push(payload)
    assert.ok(options.windowsHide); assert.ok(args.includes('-EncodedCommand'))
    assert.equal(options.env.PSModulePath.toLowerCase(), 'c:\\windows\\system32\\windowspowershell\\v1.0\\modules')
    if (payload.action === 'references') throw Error('denied')
    return { stdout: JSON.stringify({ ok: true, result: [startup(), { ...startup(), values: [{ ...startup().values[0], value: 'C:\\Other\\app.exe' }] }] }) }
  } })
  assert.equal((await adapter.capture(app)).length, 1)
  assert.deepEqual(seen[0].executables, ['app.exe'])
  await assert.rejects(adapter.remove({ ...startup(), hive: 'HKLM' }), /范围/)
  assert.deepEqual(await adapter.references(root), { complete: false, items: [] })
})

test('strict ownership includes hidden components and never accepts a partial or failed source result', async () => {
  let failed = false
  const adapter = createWindowsResidueAdapter({ run: async (_file, _args, options) => {
    const payload = JSON.parse(Buffer.from(options.env.TRASHVOID_RESIDUE_PAYLOAD, 'base64').toString('utf8'))
    assert.equal(payload.action, 'owners')
    return { stdout: JSON.stringify(failed ? { ok: false, error: 'access denied' } : { ok: true, result: [{ name: 'Hidden Component', registryKey: 'HKEY_LOCAL_MACHINE\\Component', displayicon: root + '\\component.exe' }] }) }
  } })
  assert.equal((await adapter.registeredApps())[0].location, root)
  failed = true
  await assert.rejects(adapter.registeredApps(), /access denied/)
})

test('Persistent Windows owners query returns live installations across consecutive calls', { skip: process.platform !== 'win32' }, async () => {
  const adapter = createWindowsResidueAdapter()
  const first = await adapter.registeredApps()
  const second = await adapter.registeredApps()
  assert.ok(Array.isArray(first) && first.length > 0)
  assert.equal(second.length, first.length)
})

test('PowerShell helper parses and rejects unsafe registry scopes without running any registry operations', { skip: process.platform !== 'win32' }, async () => {
  const file = path.join(__dirname, 'windows-residue.ps1').replaceAll("'", "''")
  const script = `$tokens=$null; $errors=$null
    $source=[System.IO.File]::ReadAllText('${file}',[System.Text.Encoding]::UTF8)
    $ast=[System.Management.Automation.Language.Parser]::ParseInput($source,[ref]$tokens,[ref]$errors)
    if($errors.Count){throw ($errors | Out-String)}
    $appPaths='Software\\Microsoft\\Windows\\CurrentVersion\\App Paths'
    $runKeys=@('Software\\Microsoft\\Windows\\CurrentVersion\\Run','Software\\Microsoft\\Windows\\CurrentVersion\\RunOnce')
    $function=$ast.Find({param($node) $node -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $node.Name -eq 'Assert-Scope'},$true)
    . ([scriptblock]::Create($function.Extent.Text))
    $item='${JSON.stringify(appPath()).replaceAll("'", "''")}' | ConvertFrom-Json
    Assert-Scope $item
    foreach($badKey in @('Software\\Vendor', ($appPaths+'\\child\\app.exe'))) {
      $item.key=$badKey; $rejected=$false
      try { Assert-Scope $item } catch {$rejected=$true}
      if(-not $rejected){throw 'unsafe key accepted'}
    }
    'scope checks passed'`
  const { stdout } = await promisify(execFile)('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')], { windowsHide: true, timeout: 10000 })
  assert.match(stdout, /scope checks passed/)
})

test('Residue proof preserves 64-bit identities and nanoseconds instead of rounding them together', () => {
  const first = { dev: 3029733930n, ino: 13229323906131427n, size: 43n, mtimeNs: 1792254493318325100n, ctimeNs: 1792254493318325100n, birthtimeNs: 1792254493307769800n }
  const second = { ...first, ino: first.ino + 1n }
  assert.equal(Number(first.ino), Number(second.ino), 'the regression covers an actual floating-point collision')
  assert.equal(statStamp(first)[1], String(first.ino))
  assert.equal(sameStamp(statStamp(first), statStamp(second)), false)
  assert.equal(sameStamp(statStamp(first), statStamp({ ...first, mtimeNs: first.mtimeNs + 1n })), false)
  assert.throws(() => statStamp({ ...first, ino: Number(first.ino) }), /精度不足/)
})

function useExactStats(f) {
  const lstat = f.dependencies.filesystem.lstat
  f.dependencies.filesystem.lstat = async (target, options) => {
    const value = await lstat(target)
    if (!options?.bigint) return value
    return { ...value, dev: BigInt(value.dev), ino: BigInt(value.ino), size: BigInt(value.size), nlink: BigInt(value.nlink),
      mtimeNs: BigInt(value.mtimeMs) * 1000000n, ctimeNs: BigInt(value.ctimeMs) * 1000000n, birthtimeNs: BigInt(value.birthtimeMs) * 1000000n }
  }
}
test('Fresh residue capture and revalidation reject a replacement differing only in low identity bits', async () => {
  const f = fixture(); useExactStats(f)
  const node = f.nodes.get(normalize(root + '\\engine.dll')); node.ino = 13229323906131427n
  const { baseline, preview } = await f.removed(), file = preview.items.find(item => item.name === 'engine.dll')
  assert.equal(baseline.tree.files.find(item => item.path === file.target).stamp[1], '13229323906131427')
  assert.equal(file.selectable, true)
  node.ino += 1n
  assert.equal((await f.manager.clean(preview.token, [file.id], 7)).cleaned, 0)
  assert.equal(f.bin.length, 0)
})
test('Low-precision legacy file records remain visible but cannot authorize cleanup against exact stats', async () => {
  const f = fixture(), baseline = await f.manager.capture(app)
  useExactStats(f); f.registered.splice(0); f.nodes.delete(normalize(app.executablePath))
  const result = await f.manager.preview(app, baseline, 7)
  assert.ok(result.items.filter(item => item.kind === 'file').every(item => !item.selectable))
  assert.ok(result.warnings.some(value => /旧文件记录没有保存足够的信息/.test(value)))
})

test('An old rounded root identity cannot authorize automatic restoration', async () => {
  const f = fixture(); useExactStats(f)
  const directory = f.nodes.get(normalize(root)); directory.ino = 13229323906131427n
  const { preview } = await f.removed(), file = preview.items.find(item => item.name === 'engine.dll')
  const result = await f.manager.clean(preview.token, [file.id], 7)
  assert.equal(result.cleaned, 1)
  f.records.get(result.backupId).baselineRootStamp = [String(directory.dev), String(Number(directory.ino)), '1']
  const restored = await f.manager.restore(result.backupId)
  assert.equal(restored.restored, 0); assert.equal(restored.results[0].status, 'unsafe-path')
  assert.ok(f.nodes.has(normalize(f.bin[0].payloadPath)), 'the recoverable payload remains in the bin')
})
