const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const path = require('node:path')
const os = require('node:os')
const { execFile } = require('node:child_process')
const { promisify } = require('node:util')
const exec = promisify(execFile)
const { scanNativeIndex, nativeStat, supportedHost } = require('./native-index-scan')
const { buildIndex } = require('./unified-index-scan')
const { indexReader, indexWriter } = require('./unified-index-store')
const { setStorageRoots, storageRoots } = require('./cloud-storage')
async function fixture(t) {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'trashvoid-native-index-')), root = path.join(base, 'data')
  await fs.mkdir(root)
  t.after(async () => { assert.equal(path.dirname(base), os.tmpdir()); assert.ok(path.basename(base).startsWith('trashvoid-native-index-')); await fs.rm(base, { recursive: true, force: true }) })
  return { base, root }
}
function records(filename) {
  const reader = indexReader(filename)
  try { return { state: reader.state, files: [...reader.files()].map(({ id, ...row }) => JSON.stringify(row)).sort(), folders: [...reader.capacityFolders()].map(row => [row.path, row.mtime]).sort((a,b) => a[0].localeCompare(b[0])) } }
  finally { reader.close() }
}

test('Native metadata decoder retains unsigned identities, negative timestamps and rejects invalid data', () => {
  const stat = nativeStat({ attributes: 32, stat: ['4294967295','18446744073709551614','99','2','0','116444736000000001','116444736000000002'] })
  assert.equal(stat.ino, 18446744073709551614n); assert.equal(stat.size, 99n); assert.equal(stat.mtimeNs, 100n)
  assert.equal(stat.birthtimeNs, -11644473600000000000n)
  assert.equal(stat.isFile(), true)
  for (const value of [{ attributes: 1024, stat: [] }, { attributes: 32, stat: ['0','0','-1','1','0','0','0'] }]) assert.throws(() => nativeStat(value))
})

test('Opt-in native profiling preserves exact records and reports measured stages instead of invented zeros', { skip: !supportedHost() }, async t => {
  const f = await fixture(t)
  await fs.mkdir(path.join(f.root, 'nested'))
  for (let i = 0; i < 6; i++) await fs.writeFile(path.join(f.root, 'nested', i + '.tmp'), 'synthetic metadata sample')
  const initial = await fs.lstat(f.root, { bigint: true }), plain = path.join(f.base, 'plain.sqlite'), profiled = path.join(f.base, 'profiled.sqlite')
  const before = await scanNativeIndex(f.root, plain, { initial })
  const after = await scanNativeIndex(f.root, profiled, { initial, profiling: true })
  assert.deepEqual(records(plain).files, records(profiled).files)
  assert.deepEqual(records(plain).folders, records(profiled).folders)
  assert.equal(before.nativeProfile, undefined); assert.equal(before.resources, undefined)
  const p = after.nativeProfile
  assert.equal(p.measured, true); assert.equal(p.cumulativeTimingsOverlap, true)
  assert.ok(p.bulkCalls > 0); assert.ok(p.bulkEntries >= 6); assert.ok(p.attributeCalls > 0); assert.ok(p.ancestorCalls > 0); assert.ok(p.queryCalls >= 1)
  assert.equal(p.js.fileWrites, 6); assert.ok(p.js.outputBytes > 0); assert.ok(p.js.frames > 0)
  for (const field of ['attributeMs', 'ancestorMs', 'metadataQueryMs', 'enumerationMs', 'bulkMs', 'serializationMs', 'pipeWriteMs', 'pipeReplyWaitMs', 'replyParseMs', 'fallbackMs']) assert.ok(Number.isFinite(p[field]) && p[field] >= 0, field)
  assert.match(p.sourceSha256, /^[a-f0-9]{64}$/)
  assert.ok(after.resources.helperPeakWorkingSetBytes > 0); assert.ok(after.resources.nodePeakRssSampledBytes > 0)
  assert.equal(after.resources.compilerChildCpu, null, 'an unmeasured compiler process is not reported as zero CPU')
})

test('Native stream matches Node enumeration, all exact file fields and every directory', { skip: !supportedHost() }, async t => {
  const f = await fixture(t), nested = path.join(f.root, "中文_İ_😀_[%]_o'clock", 'nested')
  await fs.mkdir(nested, { recursive: true }); await fs.mkdir(path.join(f.root, 'empty'))
  for (let i = 0; i < 130; i++) await fs.writeFile(path.join(nested, i + '.txt'), 'fixture-' + i)
  await fs.link(path.join(nested, '0.txt'), path.join(f.root, 'hardlink.txt'))
  const native = path.join(f.base, 'native.sqlite'), generic = path.join(f.base, 'generic.sqlite')
  const state = await scanNativeIndex(f.root, native, { initial: await fs.lstat(f.root, { bigint: true }) })
  assert.ok(state, 'Current Windows must support the tested metadata API')
  await buildIndex(f.root, generic, { probe: async () => ({ allowed: true }) })
  const first = records(native), second = records(generic)
  assert.deepEqual(first.files, second.files); assert.deepEqual(first.folders, second.folders)
  for (const key of ['files','directories','partial','linksSkipped']) assert.equal(first.state[key], second.state[key])
  assert.equal(state.files, 131)
})

test('Native stream retains exact JS cloud protection and does not follow junctions', { skip: !supportedHost() }, async t => {
  const f = await fixture(t), cloud = path.join(f.root, '云盘_İ_😀'), link = path.join(f.root, 'linked')
  await fs.mkdir(cloud); await fs.writeFile(path.join(cloud, 'keep.txt'), 'keep')
  await fs.symlink(cloud, link, 'junction'); await fs.writeFile(path.join(f.root, 'normal.txt'), 'normal')
  const previous = storageRoots(); setStorageRoots([{ kind: 'cloud', path: cloud }]); t.after(() => setStorageRoots(previous))
  const filename = path.join(f.base, 'protected.sqlite')
  const state = await scanNativeIndex(f.root, filename, { initial: await fs.lstat(f.root, { bigint: true }) })
  assert.equal(state.files, 1); assert.equal(state.linksSkipped, 1); assert.equal(state.partial, true)
  assert.equal(records(filename).files.length, 1)
  assert.equal(await fs.readFile(path.join(cloud, 'keep.txt'), 'utf8'), 'keep')
})

test('Native scope exclusions are not entered or turned into deletion candidates', { skip: !supportedHost() }, async t => {
  const f = await fixture(t), ignored = path.join(f.root, 'ignored')
  await fs.mkdir(ignored); await fs.writeFile(path.join(ignored, 'keep.txt'), 'keep'); await fs.writeFile(path.join(f.root, 'normal.txt'), 'normal')
  const filename = path.join(f.base, 'excluded.sqlite')
  const state = await scanNativeIndex(f.root, filename, { initial: await fs.lstat(f.root, { bigint: true }), excludedRoots: [ignored] })
  assert.equal(state.files, 1); assert.equal(state.directories, 1); assert.equal(state.partial, false)
  assert.equal(records(filename).folders.some(row => row[0] === ignored), false)
})

test('A directory replaced by a junction after discovery is blocked before enumeration', { skip: !supportedHost() }, async t => {
  const f = await fixture(t), victim = path.join(f.root, 'victim'), moved = path.join(f.root, 'moved'), outside = path.join(f.base, 'outside')
  await fs.mkdir(victim); await fs.mkdir(outside); await fs.writeFile(path.join(outside, 'must-not-enter.txt'), 'private fixture')
  let replaced = false
  const filename = path.join(f.base, 'changed.sqlite')
  const state = await scanNativeIndex(f.root, filename, { initial: await fs.lstat(f.root, { bigint: true }), writerFactory: target => {
    const writer = indexWriter(target)
    return { ...writer, directory: async (target, stat, parent) => {
      if (target === victim && !replaced) { replaced = true; await fs.rename(victim, moved); await fs.symlink(outside, victim, 'junction') }
      return writer.directory(target, stat, parent)
    } }
  } })
  assert.equal(replaced, true); assert.equal(state.partial, true)
  assert.equal(records(filename).files.some(row => row.includes('must-not-enter.txt')), false)
})

test('Native cancellation waits for an active asynchronous writer before closing it', { skip: !supportedHost() }, async t => {
  const f = await fixture(t), controller = new AbortController()
  await fs.writeFile(path.join(f.root, 'one.txt'), 'one')
  let active = 0, closed = false, finished = false
  await assert.rejects(scanNativeIndex(f.root, path.join(f.base, 'cancelled.sqlite'), { initial: await fs.lstat(f.root, { bigint: true }), signal: controller.signal,
    writerFactory: target => {
      const writer = indexWriter(target)
      return { ...writer, file: async (...args) => {
        active++; controller.abort()
        try { await new Promise(resolve => setTimeout(resolve, 100)); assert.equal(closed, false); return writer.file(...args) } finally { active-- }
      }, finish: state => { finished = true; return writer.finish(state) }, close: () => { assert.equal(active, 0); closed = true; writer.close() } }
    } }), { code: 'ABORT_ERR' })
  assert.equal(closed, true); assert.equal(finished, false)
})

test('Native write errors cannot become successful partial records', { skip: !supportedHost() }, async t => {
  const f = await fixture(t); await fs.writeFile(path.join(f.root, 'one.txt'), 'one')
  let closed = false, finished = false
  await assert.rejects(scanNativeIndex(f.root, path.join(f.base, 'failed.sqlite'), { initial: await fs.lstat(f.root, { bigint: true }), writerFactory: target => {
    const writer = indexWriter(target)
    return { ...writer, file: () => { throw Object.assign(Error('fixture disk full'), { code: 'ENOSPC' }) },
      finish: state => { finished = true; return writer.finish(state) }, close: () => { closed = true; writer.close() } }
  } }), { code: 'ENOSPC' })
  assert.equal(closed, true); assert.equal(finished, false)
})

test('Cancellation after helper exit waits for asynchronous database finalization', { skip: !supportedHost() }, async t => {
  const f = await fixture(t), controller = new AbortController()
  await fs.writeFile(path.join(f.root, 'one.tmp'), 'fixture')
  let finalizing = false, finalized = false, closed = false
  await assert.rejects(scanNativeIndex(f.root, path.join(f.base, 'cancel-finalize.sqlite'), { initial: await fs.lstat(f.root, { bigint: true }), signal: controller.signal,
    writerFactory: filename => {
      const writer = indexWriter(filename)
      return { ...writer, finish: async state => {
        finalizing = true; controller.abort()
        try { await new Promise(resolve => setTimeout(resolve, 100)); assert.equal(closed, false); writer.finish(state); finalized = true }
        finally { finalizing = false }
      }, close: () => { assert.equal(finalizing, false); closed = true; writer.close() } }
    }
  }), { code: 'ABORT_ERR' })
  assert.equal(finalizing, false); assert.equal(finalized, true)
})

test('A replaced native scan root cannot complete or promote its candidate', { skip: !supportedHost() }, async t => {
  const f = await fixture(t); await fs.writeFile(path.join(f.root, 'one.txt'), 'one')
  let replaced = false
  await assert.rejects(scanNativeIndex(f.root, path.join(f.base, 'replaced.sqlite'), { initial: await fs.lstat(f.root, { bigint: true }), writerFactory: target => {
    const writer = indexWriter(target)
    return { ...writer, file: async (...args) => {
      if (!replaced) { replaced = true; await fs.rename(f.root, path.join(f.base, 'original')); await fs.mkdir(f.root) }
      return writer.file(...args)
    } }
  } }), /磁盘已变化/)
  assert.equal(replaced, true)
})

test('Unsupported Windows versions leave no candidate and permit the existing fallback', async t => {
  const f = await fixture(t); t.mock.method(os, 'release', () => '10.0.19045')
  const filename = path.join(f.base, 'unsupported.sqlite')
  assert.equal(await scanNativeIndex(f.root, filename, { initial: await fs.lstat(f.root, { bigint: true }) }), null)
  await assert.rejects(fs.access(filename), { code: 'ENOENT' })
})

test('Native stream preserves long names, pre-epoch times and large sparse logical sizes', { skip: !supportedHost() }, async t => {
  const f = await fixture(t)
  let folder = f.root
  for (let i = 0; i < 5; i++) folder = path.join(folder, '中文_😀_long-folder-' + i + '-'.repeat(30))
  await fs.mkdir(folder, { recursive: true })
  const short = path.join(f.root, 'large.bin'), target = path.join(folder, 'large.bin'); await fs.writeFile(short, '')
  await exec(path.join(process.env.SystemRoot, 'System32', 'fsutil.exe'), ['sparse', 'setflag', short], { windowsHide: true, timeout: 10000 })
  await fs.truncate(short, 4 * 1024 ** 3 + 17)
  await fs.rename(short, target)
  const old = path.join(f.root, 'old.txt'); await fs.writeFile(old, 'old')
  await fs.utimes(old, new Date('1969-12-31T12:34:56Z'), new Date('1969-12-31T12:34:56Z'))
  const filename = path.join(f.base, 'long.sqlite')
  await scanNativeIndex(f.root, filename, { initial: await fs.lstat(f.root, { bigint: true }) })
  const reader = indexReader(filename)
  try {
    const actual = await fs.lstat(target, { bigint: true }), row = reader.file(target)
    assert.equal(row.bytes, Number(actual.size)); assert.equal(row.mtimeNs, String(actual.mtimeNs)); assert.equal(row.ctimeNs, String(actual.ctimeNs))
    assert.equal(row.fileIdentity.ino, String(actual.ino)); assert.equal(reader.page().total, 2)
    assert.equal(reader.file(old).mtimeNs, String((await fs.lstat(old, { bigint: true })).mtimeNs))
  } finally { reader.close() }
})

test('Native offline checks and enumeration denials remain explicit and do not enter protected contents', { skip: !supportedHost() }, async t => {
  const f = await fixture(t), offline = path.join(f.root, 'offline.tmp'), denied = path.join(f.root, 'denied')
  await fs.writeFile(offline, 'fixture'); await fs.mkdir(denied); await fs.writeFile(path.join(denied, 'keep.txt'), 'keep')
  const powershell = path.join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe')
  const script = String.raw`
$ErrorActionPreference='Stop'
$tvFixture=$env:TV_NATIVE_FIXTURE
if($tvFixture -notmatch '\\trashvoid-native-index-[^\\]+\\data$'){throw 'Not an isolated fixture'}
$tvFile=Join-Path $tvFixture 'offline.tmp'
$tvFolder=Join-Path $tvFixture 'denied'
$tvSid=[Security.Principal.WindowsIdentity]::GetCurrent().User
$tvRule=[Security.AccessControl.FileSystemAccessRule]::new($tvSid,[Security.AccessControl.FileSystemRights]::ListDirectory,[Security.AccessControl.AccessControlType]::Deny)
$tvAcl=[IO.Directory]::GetAccessControl($tvFolder)
if($env:TV_NATIVE_RESTORE -eq '1'){
  [IO.File]::SetAttributes($tvFile,[IO.FileAttributes]([int][IO.File]::GetAttributes($tvFile) -band (-bnot 0x1000)))
  $tvAcl.RemoveAccessRuleSpecific($tvRule)
}else{
  [IO.File]::SetAttributes($tvFile,[IO.FileAttributes]([int][IO.File]::GetAttributes($tvFile) -bor 0x1000))
  $tvAcl.AddAccessRule($tvRule)
}
[IO.Directory]::SetAccessControl($tvFolder,$tvAcl)
`
  const change = restore => exec(powershell, ['-NoLogo','-NoProfile','-NonInteractive','-EncodedCommand', Buffer.from(script,'utf16le').toString('base64')],
    { windowsHide: true, timeout: 10000, env: { ...process.env, TV_NATIVE_FIXTURE: f.root, TV_NATIVE_RESTORE: restore ? '1' : '0' } })
  try {
    await change(false)
    const filename = path.join(f.base, 'denied.sqlite')
    const state = await scanNativeIndex(f.root, filename, { initial: await fs.lstat(f.root, { bigint: true }) })
    assert.equal(state.partial, true); assert.equal(state.files, 0); assert.ok(state.permissions >= 1); assert.ok(state.unreadable >= 2)
    assert.equal(records(filename).files.length, 0)
  } finally { await change(true) }
  assert.equal(await fs.readFile(path.join(denied, 'keep.txt'), 'utf8'), 'keep')
})

test('A missing native metadata API falls back before creating the record file', { skip: !supportedHost() }, async t => {
  const f = await fixture(t), readerPath = path.join(__dirname, 'native-index-reader.cs'), readFile = fs.readFile
  const source = await readFile(readerPath, 'utf8')
  t.mock.method(fs, 'readFile', (target, ...args) => target === readerPath
    ? Promise.resolve(source.replace('api-ms-win-core-file-l2-1-4.dll', 'tv-test-missing-metadata-api.dll')) : readFile(target, ...args))
  const filename = path.join(f.base, 'missing-api.sqlite')
  assert.equal(await scanNativeIndex(f.root, filename, { initial: await fs.lstat(f.root, { bigint: true }) }), null)
  await assert.rejects(fs.access(filename), { code: 'ENOENT' })
})

test('Out-of-scope metadata from a faulty helper is rejected before promotion', { skip: !supportedHost() }, async t => {
  const f = await fixture(t), readerPath = path.join(__dirname, 'native-index-reader.cs'), readFile = fs.readFile
  await fs.writeFile(path.join(f.root, 'escape.txt'), 'fixture')
  const source = await readFile(readerPath, 'utf8')
  const modified = source.replace('static void WriteName(string name) {', 'static void WriteName(string name) { if (name == "escape.txt") name = @"..\\outside-native-scope\\escape.txt";')
  assert.notEqual(modified, source)
  t.mock.method(fs, 'readFile', (target, ...args) => target === readerPath ? Promise.resolve(modified) : readFile(target, ...args))
  await assert.rejects(scanNativeIndex(f.root, path.join(f.base, 'invalid.sqlite'), { initial: await fs.lstat(f.root, { bigint: true }) }), /范围外/)
})

test('Malformed native frames cannot write their valid prefix or finish an index', { skip: !supportedHost() }, async t => {
  const edits = [
    source => source.replace('output.Write(bytes, 0, length); output.Flush();', 'if (kind == 2) { output.Write(bytes, 0, length - 1); output.Flush(); throw new OperationCanceledException(); } output.Write(bytes, 0, length); output.Flush();'),
    source => source.replace('output.Write((uint)length);', 'output.Write((uint)(kind == 2 ? length + 8 : length));'),
    source => source.replace('recordWriter.Write((ulong)frame.id);', 'recordWriter.Write(name == "bad.tmp" ? UInt64.MaxValue : (ulong)frame.id);'),
    source => source.replace('recordWriter.Write((ulong)frame.parent);', 'recordWriter.Write(name == "bad.tmp" ? 999999UL : (ulong)frame.parent);'),
    source => source.replace('static void WriteName(string name) {', 'static void WriteName(string name) { if (name == "bad.tmp") name = @"..\\escape.tmp";'),
    source => source.replace('recordWriter.Write(attributes);', 'recordWriter.Write(name == "bad.tmp" ? 0x400u : attributes);'),
    source => source.replace('recordWriter.Write(size);', 'recordWriter.Write(name == "bad.tmp" ? -1L : size);')
  ]
  for (let index = 0; index < edits.length; index++) await t.test(String(index), async sub => {
    const f = await fixture(sub), readerPath = path.join(__dirname, 'native-index-reader.cs'), readFile = fs.readFile
    await fs.writeFile(path.join(f.root, 'good.tmp'), 'fixture'); await fs.writeFile(path.join(f.root, 'bad.tmp'), 'fixture')
    const source = await readFile(readerPath, 'utf8'), modified = edits[index](source)
    assert.notEqual(source, modified)
    sub.mock.method(fs, 'readFile', (target, ...args) => target === readerPath ? Promise.resolve(modified) : readFile(target, ...args))
    let writes = 0, finished = false
    await assert.rejects(scanNativeIndex(f.root, path.join(f.base, 'invalid.sqlite'), { initial: await fs.lstat(f.root, { bigint: true }), writerFactory: filename => {
      const writer = indexWriter(filename)
      return { ...writer, file: (...args) => { writes++; return writer.file(...args) }, finish: state => { finished = true; return writer.finish(state) } }
    } }))
    assert.equal(writes, 0); assert.equal(finished, false)
  })
})

test('A done marker cannot finalize the index before trailing or truncated output is checked', { skip: !supportedHost() }, async t => {
  for (const trailer of ['output.Write((byte)1); output.Flush();', 'WriteFrame("{\\\"type\\\":\\\"progress\\\",\\\"pendingDirectories\\\":0}");']) await t.test(trailer, async sub => {
    const f = await fixture(sub), readerPath = path.join(__dirname, 'native-index-reader.cs'), readFile = fs.readFile
    await fs.writeFile(path.join(f.root, 'one.tmp'), 'fixture')
    const source = await readFile(readerPath, 'utf8')
    const modified = source.replace('} catch (DllNotFoundException)', trailer + '\n    } catch (DllNotFoundException)')
    assert.notEqual(source, modified)
    sub.mock.method(fs, 'readFile', (target, ...args) => target === readerPath ? Promise.resolve(modified) : readFile(target, ...args))
    let finished = false
    await assert.rejects(scanNativeIndex(f.root, path.join(f.base, 'trailing.sqlite'), { initial: await fs.lstat(f.root, { bigint: true }), writerFactory: filename => {
      const writer = indexWriter(filename)
      return { ...writer, finish: state => { finished = true; return writer.finish(state) } }
    } }))
    assert.equal(finished, false)
  })
})

test('Native integrated scan keeps every page beyond the first result page', { skip: !supportedHost() }, async t => {
  const f = await fixture(t)
  for (let i = 0; i < 123; i++) await fs.writeFile(path.join(f.root, i + '.txt'), 'fixture')
  const filename = path.join(f.base, 'integrated.sqlite')
  const state = await buildIndex(f.root, filename, { native: true })
  assert.equal(state.scanMethod, 'windows-native-metadata-stream'); assert.equal(state.files, 123)
  const reader = indexReader(filename)
  try { assert.equal(reader.page().total, 123); assert.equal(reader.page(f.root, { offset: 100, limit: 50 }).items.length, 23) }
  finally { reader.close() }
})
