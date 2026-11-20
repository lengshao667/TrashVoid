const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { execFile } = require('node:child_process')
const { promisify } = require('node:util')
const { inspectStoragePath, stateDecision, readWindowsPathStates, readWindowsSiblingStates } = require('./file-storage-state')
const { fileIdentity, sameIdentity, validateFileSnapshot, hashFileSnapshot, sampleFileSnapshot, statTimeMs } = require('./file-operation-guard')
const { readFileSignature } = require('./file-signature')
const { readIdentityMetadata } = require('./identity-metadata')
const { readFolderOverview } = require('./folder-overview')
const { createFileInspector } = require('./file-inspector')
const { collectCleanupEntries } = require('./scanner')
const { buildCleanupGroups } = require('./cleanup-rules')
const { trashSafeItems } = require('./cleanup-engine')
const { measureFolderSize } = require('./folder-size')
const { scanCapacity } = require('./capacity-scanner')
const { setStorageRoots } = require('./cloud-storage')
const { readWindowsArchitecture, readWindowsSubsystem, measureSoftwareDirectory } = require('./software-catalog')
const { createApplicationIconEnricher } = require('./application-icons')
const { scanTree, noLinks } = require('./uninstall-residue-policy')
const { digestFile } = require('./uninstall-residue-manager')

const execFileAsync = promisify(execFile)
const windows = process.platform === 'win32'
async function fixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'trashvoid-storage-boundary-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  return root
}
async function setFixtureAttributes(target, offline) {
  const script = String.raw`
$tvTarget = $env:TV_STORAGE_FIXTURE
if ($tvTarget -notmatch '^[A-Z]:\\.*\\trashvoid-storage-boundary-[^\\]+\\') { throw 'Not an isolated storage fixture' }
$tvFlags = [int][IO.File]::GetAttributes($tvTarget)
if ($env:TV_FIXTURE_OFFLINE -eq '1') { $tvFlags = $tvFlags -bor 0x1000 } else { $tvFlags = $tvFlags -band (-bnot 0x1000) }
[IO.File]::SetAttributes($tvTarget, [IO.FileAttributes]$tvFlags)
`
  await execFileAsync(path.win32.join(process.env.SystemRoot || 'C:\\Windows', 'System32/WindowsPowerShell/v1.0/powershell.exe'),
    ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')],
    { windowsHide: true, timeout: 10000, env: { ...process.env, TV_STORAGE_FIXTURE: target, TV_FIXTURE_OFFLINE: offline ? '1' : '0' } })
}
async function snapshot(target) {
  const stat = await fs.lstat(target, { bigint: true })
  return { path: target, bytes: Number(stat.size), mtimeMs: statTimeMs(stat), fileIdentity: fileIdentity(stat) }
}

test('An unavailable metadata probe fails closed without calling it a system file', async () => {
  const result = await inspectStoragePath(path.join(os.tmpdir(), 'cache.tmp'), { reader: async () => { throw Error('probe unavailable') } })
  assert.equal(result.allowed, false)
  assert.equal(result.code, 'ESTORAGE')
  assert.match(result.message, /本次没有操作/)
  assert.equal(result.context, undefined)
})

test('Attribute failures distinguish access denied, busy files and disconnected locations', () => {
  assert.match(stateDecision({ state: 'unreadable', errorCode: 5 }).message, /没有权限/)
  for (const code of [2, 3, 21, 1167]) assert.match(stateDecision({ state: 'unreadable', errorCode: code }).message, /磁盘/)
  assert.match(stateDecision({ state: 'unreadable', errorCode: 32 }).message, /正在使用/)
  assert.equal(stateDecision({ state: 'network', attributes: 0 }).context.kind, 'remote-data')
  for (const state of ['offline', 'reparse']) {
    const result = stateDecision({ state, attributes: state === 'offline' ? 4096 : 1024 })
    assert.equal(result.allowed, false)
    assert.equal(result.context.preserve, true)
    assert.notEqual(result.context.kind, 'system-data')
  }
})

test('Offline, unpinned and recall flags protect contents but ordinary readonly/system flags do not invent a cloud identity', () => {
  for (const attributes of [0x1000, 0x40000, 0x100000, 0x400000]) {
    assert.equal(stateDecision({ state: 'local', attributes }).context.kind, 'cloud-data')
  }
  for (const attributes of [0x1, 0x4, 0x10, 0x20, 0x800, 0x80000]) {
    assert.equal(stateDecision({ state: 'local', attributes }).allowed, true)
  }
})

test('An actual isolated Windows read denial produces an unreadable signature, not a verified type', { skip: !windows }, async t => {
  const root = await fixture(t), target = path.join(root, 'denied.png')
  await fs.writeFile(target, Buffer.from('89504e470d0a1a0a', 'hex'))
  const script = String.raw`
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
$tvTarget = $env:TV_STORAGE_FIXTURE
if ($tvTarget -notmatch '^[A-Z]:\\.*\\trashvoid-storage-boundary-[^\\]+\\denied\.png$') { throw 'Not an isolated permission fixture' }
$tvAcl = [IO.File]::GetAccessControl($tvTarget, [Security.AccessControl.AccessControlSections]::Access)
if ($env:TV_FIXTURE_RESTORE) {
  $tvAcl.SetSecurityDescriptorSddlForm($env:TV_FIXTURE_RESTORE, [Security.AccessControl.AccessControlSections]::Access)
} else {
  [Console]::WriteLine($tvAcl.Sddl)
  $tvSid = [Security.Principal.WindowsIdentity]::GetCurrent().User
  $tvAcl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($tvSid, [Security.AccessControl.FileSystemRights]::ReadData, [Security.AccessControl.AccessControlType]::Deny))
}
[IO.File]::SetAccessControl($tvTarget, $tvAcl)
`
  const run = sddl => execFileAsync(path.win32.join(process.env.SystemRoot || 'C:\\Windows', 'System32/WindowsPowerShell/v1.0/powershell.exe'),
    ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')],
    { windowsHide: true, timeout: 10000, env: { ...process.env, TV_STORAGE_FIXTURE: target, TV_FIXTURE_RESTORE: sddl || '' } })
  let original
  try {
    original = (await run()).stdout.trim()
    assert.match(original, /D:/)
    await assert.rejects(fs.readFile(target), error => ['EACCES', 'EPERM'].includes(error.code))
    const result = await readFileSignature(target)
    assert.equal(result.status, 'unreadable'); assert.equal(result.readBytes, 0)
  } finally { if (original) await run(original) }
  assert.equal((await fs.readFile(target)).length, 8)
})

test('Registered sync roots remain protected even if Windows attribute lookup is unavailable', async t => {
  const root = await fixture(t)
  setStorageRoots([{ path: root, kind: 'cloud' }])
  t.after(() => setStorageRoots([]))
  let called = false
  const result = await inspectStoragePath(path.join(root, 'photo.jpg'), { reader: async () => { called = true; throw Error('unavailable') } })
  assert.equal(called, false)
  assert.equal(result.context.kind, 'cloud-data')
})

test('64-bit file and volume identities are not rounded into the same value', () => {
  const before = { dev: 9007199254740992n, ino: 9007199254740992n, ctimeMs: 1 }
  const identity = fileIdentity(before)
  assert.equal(identity.exact, true)
  assert.equal(sameIdentity(before, identity), true)
  assert.equal(sameIdentity({ ...before, ino: before.ino + 1n }, identity), false)
  assert.equal(sameIdentity({ ...before, dev: before.dev + 1n }, identity), false)
})

test('The Windows probe is read-only, accepts Unicode literal paths and does not execute path text', { skip: !windows }, async t => {
  const root = await fixture(t), target = path.join(root, '资料 $tv-not-a-command [1].tmp')
  await fs.writeFile(target, 'fixture')
  const before = await fs.lstat(target)
  const rows = await readWindowsPathStates([target, path.join(root, 'missing.tmp')])
  assert.equal(rows[0].state, 'local')
  assert.equal(rows[1].state, 'unreadable')
  assert.equal(rows[1].errorCode, 2)
  const after = await fs.lstat(target)
  assert.deepEqual([after.size, after.mtimeMs, after.ctimeMs], [before.size, before.mtimeMs, before.ctimeMs])
})

test('Compiled storage probe falls back safely and preserves link and missing-path results', { skip: !windows }, async t => {
  const root = await fixture(t), data = path.join(root, 'data'), link = path.join(root, 'link')
  await fs.mkdir(data); await fs.writeFile(path.join(data, 'file.txt'), 'fixture'); await fs.symlink(data, link, 'junction')
  const modulePath = path.join(__dirname, 'file-storage-state.js')
  const code = String.raw`
const fs=require('node:fs'),cp=require('node:child_process'),crypto=require('node:crypto'),path=require('node:path');
const mode=process.argv[1],root=process.argv[2],modulePath=process.argv[3],read=fs.readFileSync,spawn=cp.spawn;let compiled=false;
fs.readFileSync=(target,...args)=>{if(typeof target==='string'&&target.endsWith('storage-probe-precompiled.json')){if(mode==='missing')throw Object.assign(Error('missing'),{code:'ENOENT'});let value=JSON.parse(read(target,...args));if(mode==='stale')value.sourceSha256='0'.repeat(64);if(mode==='invalid'){value.assembly=Buffer.from('invalid').toString('base64');value.assemblySha256=crypto.createHash('sha256').update('invalid').digest('hex')}return JSON.stringify(value)}return read(target,...args)};
cp.spawn=(exe,args,options)=>{compiled=Buffer.from(args[args.indexOf('-EncodedCommand')+1],'base64').toString('utf16le').includes('[Reflection.Assembly]::Load');return spawn(exe,args,options)};
const {readWindowsPathStates}=require(modulePath);readWindowsPathStates([path.join(root,'data','file.txt'),path.join(root,'data','missing'),path.join(root,'link','file.txt')]).then(rows=>console.log(JSON.stringify({compiled,states:rows.map(x=>x.state)}))).catch(e=>{console.error(e);process.exitCode=1})`
  for (const mode of ['valid', 'missing', 'stale', 'invalid']) {
    const { stdout } = await execFileAsync(process.execPath, ['-e', code, mode, root, modulePath], { windowsHide: true, timeout: 15000 })
    const result = JSON.parse(stdout.trim())
    assert.deepEqual(result.states, ['local', 'unreadable', 'reparse'])
    assert.equal(result.compiled, mode === 'valid' || mode === 'invalid')
  }
})

test('Scan-only sibling batches recheck parent storage flags and reject mixed parents', { skip: !windows }, async t => {
  const root = await fixture(t), directory = path.join(root, 'siblings')
  await fs.mkdir(directory)
  const target = path.join(directory, 'sample.tmp'), missing = path.join(directory, 'missing.tmp')
  await fs.writeFile(target, 'fixture')
  assert.equal((await readWindowsSiblingStates([target]))[0].state, 'local')
  await assert.rejects(readWindowsSiblingStates([target, path.join(root, 'other.tmp')]), /同一文件夹/)
  try {
    await setFixtureAttributes(directory, true)
    assert.deepEqual((await readWindowsSiblingStates([target, missing])).map(row => row.state), ['offline', 'offline'], 'an offline parent must block even the child existence lookup')
  } finally { await setFixtureAttributes(directory, false) }
})

test('Online-only file attributes skip signature and sibling identity reads and disable deletion', { skip: !windows }, async t => {
  let target
  t.after(() => target && setFixtureAttributes(target, false))
  const root = await fixture(t); target = path.join(root, 'image.png')
  await fs.writeFile(target, Buffer.from('89504e470d0a1a0a', 'hex'))
  await setFixtureAttributes(target, true)
  const state = await inspectStoragePath(target)
  assert.equal(state.allowed, false)
  assert.equal(state.context.kind, 'cloud-data')
  const signature = await readFileSignature(target)
  assert.equal(signature.status, 'skipped'); assert.equal(signature.readBytes, 0)
  assert.equal(await readWindowsArchitecture(target), '')
  assert.equal(await readWindowsSubsystem(target), null)
  assert.equal(await noLinks(target), false)
  await assert.rejects(digestFile(target), /不会下载或删除/)
  const residue = await scanTree(root)
  assert.equal(residue.files.length, 0); assert.equal(residue.partial, true)
  let projected = false
  assert.equal(await readIdentityMetadata(target, () => { projected = true; return 'identity' }), null)
  assert.equal(projected, false)
  const inspector = createFileInspector({ trashItem: () => { throw Error('Must not delete') } })
  const result = await inspector.inspect(target, 1)
  assert.equal(result.canDelete, false); assert.equal(result.roleKind, 'cloud-data')
  assert.match(result.what, /按需存储/)
  await assert.rejects(inspector.trash(result.id, 1))
  assert.equal((await fs.lstat(target)).size, 8)
})

test('Icon and Shell fallbacks cannot read an offline app just to obtain its image', { skip: !windows }, async t => {
  let target
  t.after(() => target && setFixtureAttributes(target, false))
  const root = await fixture(t); target = path.join(root, 'icon.png')
  await fs.writeFile(target, 'not used'); await setFixtureAttributes(target, true)
  let imageReads = 0, shellReads = 0
  const enrich = createApplicationIconEnricher({ filesystem: fs,
    app: { getFileIcon() { imageReads++; throw Error('Must not read') } },
    nativeImage: { createFromPath() { imageReads++; throw Error('Must not read') } },
    readWindowsArchitecture: async () => '',
    readShellIcons: async items => { shellReads += items.length; return { icons: new Map(), msiPaths: new Map() } } })
  const [item] = await enrich([{ id: 'offline-app', name: 'Fixture', iconPath: target, executablePath: target }])
  assert.equal(imageReads, 0); assert.equal(shellReads, 0); assert.equal(item.iconDataUrl, undefined)
})

test('Mutation rechecks an offline flag even after a warm ordinary-file probe', { skip: !windows }, async t => {
  let target
  t.after(() => target && setFixtureAttributes(target, false))
  const root = await fixture(t); target = path.join(root, 'cache.tmp')
  await fs.writeFile(target, 'same cached data')
  const item = await snapshot(target)
  assert.equal((await inspectStoragePath(target)).allowed, true)
  await setFixtureAttributes(target, true)
  await assert.rejects(validateFileSnapshot(item), /不会下载或删除/)
  await assert.rejects(hashFileSnapshot(item), /不会下载或删除/)
  await assert.rejects(sampleFileSnapshot(item), /不会下载或删除/)
  let trashed = false
  const result = await trashSafeItems([{ ...item, id: 'offline', type: 'cache', risk: 'safe', itemKind: 'file' }], () => { trashed = true })
  assert.equal(trashed, false); assert.equal(result.count, 0); assert.equal(result.bytes, 0)
  assert.match(result.results[0].reason, /不会下载或删除/)
})

test('A virtual directory is never measured, and only an opt-in scan refuses to walk into it', { skip: !windows }, async t => {
  let directory
  t.after(() => directory && setFixtureAttributes(directory, false))
  const root = await fixture(t); directory = path.join(root, 'virtual')
  await fs.mkdir(directory); await fs.writeFile(path.join(directory, 'cache.tmp'), 'payload')
  await setFixtureAttributes(directory, true)
  assert.equal((await readWindowsPathStates([path.join(directory, 'cache.tmp')]))[0].state, 'offline')
  assert.equal((await readFolderOverview(directory)).status, 'skipped')
  await assert.rejects(measureFolderSize(directory), /不会下载或删除/)
  await assert.rejects(measureSoftwareDirectory(directory), /不会下载或删除/)

  // The default capacity scan only measures sizes. It no longer asks Windows for every
  // directory's attributes (that cost one helper round trip per folder and dominated the
  // whole scan), so a directory marked offline only by its attribute word is still walked.
  // Nothing is downloaded and nothing is removed here; every destructive path keeps its own
  // full storage check, which the assertions above and below still guard.
  const fast = await scanCapacity(root)
  assert.equal(fast.files, 1); assert.equal(fast.bytes, 7); assert.equal(fast.partial, false)

  // Opting back into per-directory probing restores the strict walk.
  const strict = await scanCapacity(root, { directoryProbe: inspectStoragePath })
  assert.equal(strict.files, 0); assert.equal(strict.bytes, 0); assert.equal(strict.partial, true)
  assert.equal(strict.unreadable, 1)
})

test('Daily cleanup preserves scan identity through grouping and rejects a same-name replacement', async t => {
  const root = await fixture(t), target = path.join(root, 'cache.tmp')
  await fs.writeFile(target, 'old-cache')
  const collection = await collectCleanupEntries([{ id: 'fixture', root, name: 'cache', type: 'cache', risk: 'safe', ruleRisk: 'safe', cleanupCandidate: true }], {}, undefined)
  assert.equal(collection.entries.length, 1)
  const item = buildCleanupGroups(collection.entries).flatMap(group => group.items)[0]
  assert.equal(item.fileIdentity.exact, true)
  await fs.rename(target, path.join(root, 'old.tmp'))
  await fs.writeFile(target, 'new-cache')
  await fs.utimes(target, new Date(), new Date(item.mtimeMs))
  let moved = false
  const result = await trashSafeItems([item], () => { moved = true })
  assert.equal(moved, false); assert.equal(result.count, 0)
  assert.match(result.results[0].reason, /文件已经变化/)
  assert.equal(await fs.readFile(target, 'utf8'), 'new-cache')
})

test('Permissions and missing files never count as cleanup successes or freed space', async t => {
  const root = await fixture(t), target = path.join(root, 'cache.tmp')
  await fs.writeFile(target, 'payload')
  const item = { ...(await snapshot(target)), id: 'fixture', type: 'cache', risk: 'safe', itemKind: 'file' }
  const denied = await trashSafeItems([item], () => { throw Object.assign(Error('denied'), { code: 'EACCES' }) })
  assert.equal(denied.count, 0); assert.equal(denied.bytes, 0); assert.equal(denied.failed, 0)
  assert.equal(denied.skipped.length, 1); assert.equal(denied.results[0].status, 'skipped')
  assert.match(denied.skipped[0].reason, /当前账户没有足够的权限/)
  assert.equal(await fs.readFile(target, 'utf8'), 'payload')
  await fs.unlink(target)
  const missing = await trashSafeItems([item], () => { throw Error('Must not delete') })
  assert.equal(missing.count, 0); assert.equal(missing.bytes, 0)
  assert.match(missing.results[0].reason, /位置已不存在|磁盘已断开/)
})

test('Daily cleanup checks identity again after the asynchronous cancellation check', async t => {
  const root = await fixture(t), target = path.join(root, 'cache.tmp')
  await fs.writeFile(target, 'old-cache')
  const item = { ...(await snapshot(target)), id: 'fixture', type: 'cache', risk: 'safe', itemKind: 'file' }
  let checks = 0, moved = false
  const result = await trashSafeItems([item], () => { moved = true }, undefined, { shouldContinue: async () => {
    if (++checks === 2) {
      await fs.rename(target, path.join(root, 'old.tmp')); await fs.writeFile(target, 'new-cache')
      await fs.utimes(target, new Date(), new Date(item.mtimeMs))
    }
    return true
  } })
  assert.equal(moved, false); assert.equal(result.count, 0)
  assert.match(result.results[0].reason, /文件已经变化/)
})

test('Container cleanup does not move a child replaced during the cancellation check', async t => {
  const root = await fixture(t), target = path.join(root, 'cache.tmp')
  await fs.writeFile(target, 'old-cache')
  let checks = 0, moved = false
  const result = await trashSafeItems([{ path: root, id: 'fixture', type: 'cache', risk: 'safe' }], () => { moved = true }, undefined,
    { shouldContinue: async () => {
      if (++checks === 3) { await fs.rename(target, path.join(root, 'old.tmp')); await fs.writeFile(target, 'new-cache') }
      return true
    } })
  assert.equal(moved, false); assert.equal(result.count, 0); assert.equal(result.failed, 1)
  assert.match(result.results[0].reason, /文件已经变化/)
})

test('A changed or disconnected scan root marks capacity results as partial', async t => {
  const root = await fixture(t)
  await fs.writeFile(path.join(root, 'cache.tmp'), 'payload')
  let moved = false
  // The scan no longer probes every directory, so the side effect must come from the
  // filesystem itself: the root disappears the moment it is opened for enumeration.
  const result = await scanCapacity(root, { filesystem: {
    lstat: target => fs.lstat(target),
    opendir: async target => {
      if (!moved && path.resolve(target) === path.resolve(root)) {
        moved = true
        await fs.rename(root, root + '-moved')
        t.after(() => fs.rm(root + '-moved', { recursive: true, force: true }))
      }
      return fs.opendir(target)
    }
  } })
  assert.equal(result.rootChanged, true); assert.equal(result.partial, true)
  assert.equal(result.files, 0)
  assert.equal(result.issues.some(issue => issue.reason === 'root-changed'), true)
})

test('Cold protection-helper initialization does not consume the residue traversal budget', async t => {
  const root = await fixture(t)
  await fs.writeFile(path.join(root, 'engine.dll'), 'fixture')
  let clock = 0, calls = 0
  const result = await scanTree(root, { maxMs: 1500, now: () => clock,
    storageProbe: async () => { if (++calls === 1) clock += 2000; return { allowed: true } } })
  assert.equal(result.partial, false); assert.equal(result.files.length, 1)
  assert.equal(result.files[0].bytes, 7)
})

test('Concurrent native probes do not mix successful and missing path results', { skip: !windows }, async t => {
  const root = await fixture(t), file = path.join(root, '中文_😀.tmp')
  await fs.writeFile(file, 'fixture')
  const [normal, missing, folder] = await Promise.all([
    readWindowsPathStates([file]), readWindowsPathStates([path.join(root, 'missing.tmp')]), readWindowsPathStates([root])
  ])
  assert.equal(normal[0].state, 'local'); assert.equal(folder[0].state, 'local')
  assert.equal(stateDecision(missing[0]).allowed, false)
})

test('Sibling probes retain each parent protection boundary and reject mixed-parent calls', { skip: !windows }, async t => {
  const root = await fixture(t), other = path.join(root, 'other'), link = path.join(root, 'linked')
  await fs.mkdir(other); await fs.writeFile(path.join(other, 'cache.tmp'), 'fixture')
  await fs.symlink(other, link, 'junction')
  const [normal, blocked] = await Promise.all([
    readWindowsSiblingStates([path.join(other, 'cache.tmp')]), readWindowsSiblingStates([path.join(link, 'cache.tmp')])
  ])
  assert.equal(normal[0].state, 'local'); assert.equal(blocked[0].state, 'reparse')
  await assert.rejects(readWindowsSiblingStates([path.join(root, 'one.tmp'), path.join(other, 'cache.tmp')]), /同一文件夹/)
})

test('Native probes retain all rows in bounded requests and snapshot caller-owned arrays', { skip: !windows }, async t => {
  const root = await fixture(t), file = path.join(root, 'cache.tmp'); await fs.writeFile(file, 'fixture')
  const results = await Promise.all(Array.from({ length: 3 }, () => readWindowsSiblingStates(Array(64).fill(file))))
  for (const result of results) { assert.equal(result.length, 64); assert.ok(result.every(row => row.state === 'local')) }
  const paths = [file], pending = readWindowsPathStates(paths); paths[0] = path.join(root, 'missing.tmp')
  assert.equal((await pending)[0].state, 'local')
})

test('Native probes never reuse an older allowed verdict after attributes change', { skip: !windows }, async t => {
  const root = await fixture(t), file = path.join(root, 'cache.tmp'); await fs.writeFile(file, 'fixture')
  assert.equal((await inspectStoragePath(file)).allowed, true)
  try {
    await setFixtureAttributes(file, true)
    const [direct, sibling] = await Promise.all([inspectStoragePath(file), readWindowsSiblingStates([file])])
    assert.equal(direct.allowed, false); assert.equal(sibling[0].state, 'offline')
  } finally { await setFixtureAttributes(file, false) }
  assert.equal((await inspectStoragePath(file)).allowed, true)
})

test('A native helper startup failure rejects all probes instead of granting access', { skip: !windows }, async t => {
  const root = await fixture(t), modulePath = path.join(__dirname, 'file-storage-state.js')
  const code = `const cp=require('node:child_process'),spawn=cp.spawn;cp.spawn=(_exe,args,options)=>spawn(${JSON.stringify(path.join(root, 'missing-helper.exe'))},args,options);const {inspectStoragePath}=require(${JSON.stringify(modulePath)});Promise.all([inspectStoragePath(${JSON.stringify(root)}),inspectStoragePath(${JSON.stringify(root)})]).then(rows=>{if(rows.some(row=>row.allowed))process.exitCode=1;console.log(JSON.stringify(rows.map(row=>({allowed:row.allowed,code:row.code}))))}).catch(()=>{process.exitCode=1})`
  const { stdout } = await execFileAsync(process.execPath, ['-e', code], { windowsHide: true, timeout: 15000 })
  const results = JSON.parse(stdout)
  assert.equal(results.length, 2); assert.ok(results.every(row => row.allowed === false && row.code === 'ESTORAGE'))
})

