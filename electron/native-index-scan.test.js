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

test('Native scanning never accepts a changed root identity, including a requested fast mode', { skip: !supportedHost() }, async t => {
  const f = await fixture(t), initial = await fs.lstat(f.root, { bigint: true })
  const stale = Object.assign(Object.create(Object.getPrototypeOf(initial)), initial, { ino: initial.ino + 1n })
  const result = await scanNativeIndex(f.root, path.join(f.base, 'stale.sqlite'), { initial: stale, mft: true })
  assert.equal(result, null)
  await assert.rejects(fs.lstat(path.join(f.base, 'stale.sqlite')), error => error.code === 'ENOENT')
})

test('A requested fast mode still uses verified directory enumeration and preserves hardlinks', { skip: !supportedHost() }, async t => {
  const f = await fixture(t), one = path.join(f.root, 'one.tmp'), two = path.join(f.root, 'two.tmp')
  await fs.writeFile(one, 'fixture'); await fs.link(one, two)
  const sourcePath = path.join(__dirname, 'native-index-reader.cs'), readFile = fs.readFile, source = await readFile(sourcePath, 'utf8')
  const marker = '      profiling = request.profiling;'
  assert.ok(source.includes(marker))
  const modified = source.replace(marker, '      if (request.mode != "walk") throw new ArgumentException("raw mode is disabled");\n' + marker)
  t.mock.method(fs, 'readFile', (target, ...args) => target === sourcePath ? Promise.resolve(modified) : readFile(target, ...args))
  const filename = path.join(f.base, 'walk.sqlite')
  const state = await scanNativeIndex(f.root, filename, { initial: await fs.lstat(f.root, { bigint: true }), mft: true })
  assert.equal(state.files, 2); assert.equal(state.partial, false)
  const reader = indexReader(filename)
  try { assert.equal(reader.file(one).links, 2); assert.equal(reader.file(two).links, 2) } finally { reader.close() }
})

test('Native scan keeps distinct 128-bit identities with matching lower halves', { skip: !supportedHost() }, async t => {
  const f = await fixture(t), one = path.join(f.root, 'one.tmp'), two = path.join(f.root, 'two.tmp')
  await fs.writeFile(one, 'same'); await fs.writeFile(two, 'same')
  const sourcePath = path.join(__dirname, 'native-index-reader.cs'), readFile = fs.readFile, source = await readFile(sourcePath, 'utf8')
  const marker = '          string name = Marshal.PtrToStringUni(new IntPtr(at.ToInt64() + 88), Marshal.ReadInt32(at, 60) / 2);'
  assert.ok(source.includes(marker))
  const modified = source.replace(marker, marker + '\n          if (name == "one.tmp") { ino = 42; inoHigh = 1; } else if (name == "two.tmp") { ino = 42; inoHigh = 2; }')
  t.mock.method(fs, 'readFile', (target, ...args) => target === sourcePath ? Promise.resolve(modified) : readFile(target, ...args))
  const filename = path.join(f.base, 'extended.sqlite'), state = await scanNativeIndex(f.root, filename, { initial: await fs.lstat(f.root, { bigint: true }) })
  assert.equal(state.partial, false); assert.equal(state.files, 2); assert.equal(state.wideIdentity, true)
  const reader = indexReader(filename)
  try {
    const first = reader.file(one), second = reader.file(two)
    assert.equal(first.fileIdentity.ino, String((1n << 64n) | 42n))
    assert.equal(second.fileIdentity.ino, String((2n << 64n) | 42n))
    assert.equal(first.links, 1); assert.equal(second.links, 1); assert.equal(reader.measure(f.root).bytes, 8)
    await assert.rejects(require('./file-operation-guard').validateFileSnapshot(first), /身份暂时无法完整核对/)
  } finally { reader.close() }
})

test('Native scan refuses a directory whose high identity half changes after discovery', { skip: !supportedHost() }, async t => {
  const f = await fixture(t), folder = path.join(f.root, 'high-folder')
  await fs.mkdir(folder); await fs.writeFile(path.join(folder, 'unseen.tmp'), 'fixture')
  const sourcePath = path.join(__dirname, 'native-index-reader.cs'), readFile = fs.readFile, source = await readFile(sourcePath, 'utf8')
  const marker = '          string name = Marshal.PtrToStringUni(new IntPtr(at.ToInt64() + 88), Marshal.ReadInt32(at, 60) / 2);'
  assert.ok(source.includes(marker))
  const modified = source.replace(marker, marker + '\n          if (name == "high-folder") inoHigh = 1;')
  t.mock.method(fs, 'readFile', (target, ...args) => target === sourcePath ? Promise.resolve(modified) : readFile(target, ...args))
  const filename = path.join(f.base, 'changed-high.sqlite'), state = await scanNativeIndex(f.root, filename, { initial: await fs.lstat(f.root, { bigint: true }) })
  assert.equal(state.partial, true); assert.equal(state.unreadable, 1); assert.equal(state.wideIdentity, true)
  const reader = indexReader(filename)
  try { assert.equal(reader.file(path.join(folder, 'unseen.tmp')), null); assert.ok(reader.issues().some(issue => issue.path === folder)) }
  finally { reader.close() }
})

test('A 128-bit entry that needs an unverified fallback remains explicitly partial', { skip: !supportedHost() }, async t => {
  const f = await fixture(t), target = path.join(f.root, 'unverified.tmp'); await fs.writeFile(target, 'fixture')
  const sourcePath = path.join(__dirname, 'native-index-reader.cs'), readFile = fs.readFile, source = await readFile(sourcePath, 'utf8')
  const marker = '          string name = Marshal.PtrToStringUni(new IntPtr(at.ToInt64() + 88), Marshal.ReadInt32(at, 60) / 2);'
  const compatibility = 'if (CompatibleTime(birth) && CompatibleTime(write) && CompatibleTime(change)) {'
  assert.ok(source.includes(marker)); assert.ok(source.includes(compatibility))
  const modified = source.replace(marker, marker + '\n          if (name == "unverified.tmp") inoHigh = 1;')
    .replace(compatibility, 'if (name != "unverified.tmp" && CompatibleTime(birth) && CompatibleTime(write) && CompatibleTime(change)) {')
  t.mock.method(fs, 'readFile', (file, ...args) => file === sourcePath ? Promise.resolve(modified) : readFile(file, ...args))
  const filename = path.join(f.base, 'unverified.sqlite'), state = await scanNativeIndex(f.root, filename, { initial: await fs.lstat(f.root, { bigint: true }) })
  assert.equal(state.partial, true); assert.equal(state.unreadable, 1); assert.equal(state.wideIdentity, true)
  const reader = indexReader(filename)
  try { assert.equal(reader.file(target), null); assert.ok(reader.issues().some(issue => issue.path === target && issue.code === 'EIDENTITY')) }
  finally { reader.close() }
})

test('A wide-identity filesystem cannot silently fall back to a narrow scanner', { skip: !supportedHost() }, async t => {
  const f = await fixture(t); await fs.writeFile(path.join(f.root, 'sample.tmp'), 'fixture')
  const sourcePath = path.join(__dirname, 'native-index-reader.cs'), readFile = fs.readFile, source = await readFile(sourcePath, 'utf8')
  const marker = '      int error;\n      StatInfo initial;'
  const check = 'if (!Ancestors(request.root, out error) || !Query(request.root, out initial) ||'
  assert.ok(source.includes(marker)); assert.ok(source.includes(check))
  const modified = source.replace(marker, '      narrowFallbackSafe = false;\n' + marker)
    .replace(check, 'if (!Ancestors(request.root, out error) || !Query(request.root, out initial) || !narrowFallbackSafe ||')
  t.mock.method(fs, 'readFile', (file, ...args) => file === sourcePath ? Promise.resolve(modified) : readFile(file, ...args))
  const filename = path.join(f.base, 'must-not-fallback.sqlite')
  await assert.rejects(buildIndex(f.root, filename), /原生扫描|文件系统|身份/)
  await assert.rejects(fs.access(filename), { code: 'ENOENT' })
})

test('Compiled scanner matches its source and safely falls back when unavailable or invalid', { skip: !supportedHost() }, async t => {
  const { createHash } = require('node:crypto'), sha = bytes => createHash('sha256').update(bytes).digest('hex')
  const f = await fixture(t), filename = path.join(__dirname, 'native-index-precompiled.json'), originalRead = fs.readFile
  const source = await fs.readFile(path.join(__dirname, 'native-index-reader.cs')), compiled = JSON.parse(await fs.readFile(filename, 'utf8'))
  assert.equal(compiled.sourceSha256, sha(source)); assert.equal(compiled.assemblySha256, sha(Buffer.from(compiled.assembly, 'base64')))
  await fs.writeFile(path.join(f.root, 'sample.txt'), 'sample')
  const initial = await fs.lstat(f.root, { bigint: true }), baseline = path.join(f.base, 'baseline.sqlite')
  await scanNativeIndex(f.root, baseline, { initial })
  const variants = [
    ['missing', null], ['source mismatch', { ...compiled, sourceSha256: '0'.repeat(64) }],
    ['corrupt assembly', { ...compiled, assembly: Buffer.from('invalid').toString('base64'), assemblySha256: sha('invalid') }]
  ]
  for (const [name, value] of variants) await t.test(name, async sub => {
    sub.mock.method(fs, 'readFile', (target, ...args) => {
      if (target !== filename) return originalRead(target, ...args)
      if (value === null) return Promise.reject(Object.assign(Error('missing'), { code: 'ENOENT' }))
      return Promise.resolve(JSON.stringify(value))
    })
    const output = path.join(f.base, name.replace(/ /g, '-') + '.sqlite')
    const result = await scanNativeIndex(f.root, output, { initial })
    assert.equal(result.files, 1)
    assert.deepEqual(records(output).files, records(baseline).files)
    assert.deepEqual(records(output).folders, records(baseline).folders)
  })
  await t.test('a CRLF source copy uses the safe source fallback', async sub => {
    const sourcePath = path.join(__dirname, 'native-index-reader.cs')
    sub.mock.method(fs, 'readFile', (target, ...args) => target === sourcePath
      ? Promise.resolve(source.toString('utf8').replace(/\r?\n/g, '\r\n')) : originalRead(target, ...args))
    const output = path.join(f.base, 'crlf.sqlite')
    const result = await scanNativeIndex(f.root, output, { initial })
    assert.equal(result.files, 1)
    assert.deepEqual(records(output).files, records(baseline).files)
  })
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

test('Native enumeration reads every buffer of a large directory', { skip: !supportedHost() }, async t => {
  const f = await fixture(t), count = 2400, directory = path.join(f.root, 'large-directory')
  await fs.mkdir(directory)
  for (let start = 0; start < count; start += 32) {
    await Promise.all(Array.from({ length: Math.min(32, count - start) }, (_, offset) =>
      fs.writeFile(path.join(directory, `item-${String(start + offset).padStart(4, '0')}-${'长'.repeat(100)}.tmp`), 'fixture')))
  }
  const native = path.join(f.base, 'large-native.sqlite'), generic = path.join(f.base, 'large-generic.sqlite')
  const state = await scanNativeIndex(f.root, native, { initial: await fs.lstat(f.root, { bigint: true }), profiling: true })
  assert.equal(state.files, count); assert.equal(state.partial, false)
  assert.ok(state.nativeProfile.bulkCalls >= 4, 'directory must require multiple enumeration requests')
  await buildIndex(f.root, generic, { probe: async () => ({ allowed: true }), native: false })
  assert.deepEqual(records(native).files, records(generic).files)
  assert.deepEqual(records(native).folders, records(generic).folders)
})

test('A failed later directory buffer leaves a partial result instead of claiming completeness', { skip: !supportedHost() }, async t => {
  const f = await fixture(t), directory = path.join(f.root, 'fail-later')
  await fs.mkdir(directory)
  for (let start = 0; start < 80; start += 16) await Promise.all(Array.from({ length: 16 }, (_, offset) =>
    fs.writeFile(path.join(directory, `item-${start + offset}-${'长'.repeat(80)}.tmp`), 'fixture')))
  const readerPath = path.join(__dirname, 'native-index-reader.cs'), readFile = fs.readFile, source = await readFile(readerPath, 'utf8')
  const loop = '      while (true) {\n        long started = Tick(); if (profiling) Interlocked.Increment(ref bulkCalls);'
  const error = '        int error = more ? 0 : Marshal.GetLastWin32Error();'
  assert.ok(source.includes(loop)); assert.ok(source.includes(error))
  const modified = source.replace('const int BulkBufferBytes = 256 * 1024;', 'const int BulkBufferBytes = 4096;')
    .replace(loop, '      int fixturePage = 0;\n' + loop)
    .replace(error, error + '\n        if (frame.name == "fail-later" && more && ++fixturePage == 2) { more = false; error = 5; }')
  t.mock.method(fs, 'readFile', (target, ...args) => target === readerPath ? Promise.resolve(modified) : readFile(target, ...args))
  const filename = path.join(f.base, 'partial-buffer.sqlite')
  const state = await scanNativeIndex(f.root, filename, { initial: await fs.lstat(f.root, { bigint: true }) })
  assert.equal(state.partial, true); assert.equal(state.unreadable, 1)
  assert.ok(state.files > 0 && state.files < 80)
  const reader = indexReader(filename)
  try { assert.deepEqual(reader.issues().map(({ path: target, code }) => [target, code]), [[directory, 'EACCES']]) }
  finally { reader.close() }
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

test('A replaced directory with an unknown discovered identity cannot follow a junction', { skip: !supportedHost() }, async t => {
  const f = await fixture(t), victim = path.join(f.root, 'victim'), moved = path.join(f.root, 'moved'), outside = path.join(f.base, 'outside')
  await fs.mkdir(victim); await fs.mkdir(outside); await fs.writeFile(path.join(outside, 'private.txt'), 'private')
  const readerPath = path.join(__dirname, 'native-index-reader.cs'), readFile = fs.readFile, source = await readFile(readerPath, 'utf8')
  const line = 'var child = new Frame { id = Interlocked.Increment(ref nextId), parent = frame.id, path = prefix + name, name = name, ino = ino, inoHigh = inoHigh };'
  assert.ok(source.includes(line))
  const modified = source.replace(line, line + '\n            if (name == "victim") { child.ino = 0; child.inoHigh = 0; }')
  t.mock.method(fs, 'readFile', (target, ...args) => target === readerPath ? Promise.resolve(modified) : readFile(target, ...args))
  let replaced = false
  const filename = path.join(f.base, 'unknown-identity.sqlite')
  const state = await scanNativeIndex(f.root, filename, { initial: await fs.lstat(f.root, { bigint: true }), writerFactory: target => {
    const writer = indexWriter(target)
    return { ...writer, directory: async (target, stat, parent) => {
      if (target === victim && !replaced) { replaced = true; await fs.rename(victim, moved); await fs.symlink(outside, victim, 'junction') }
      return writer.directory(target, stat, parent)
    } }
  } })
  assert.equal(replaced, true); assert.equal(state.partial, true)
  assert.equal(records(filename).files.some(row => row.includes('private.txt')), false)
  assert.equal(await fs.readFile(path.join(outside, 'private.txt'), 'utf8'), 'private')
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
  const f = await fixture(t); t.mock.method(os, 'release', () => '6.3.9600')
  const filename = path.join(f.base, 'unsupported.sqlite')
  assert.equal(await scanNativeIndex(f.root, filename, { initial: await fs.lstat(f.root, { bigint: true }) }), null)
  await assert.rejects(fs.access(filename), { code: 'ENOENT' })
})

test('Windows 10 compatibility uses handle metadata when the newer API is unavailable', { skip: !supportedHost() }, async t => {
  const f = await fixture(t), directory = path.join(f.root, '资料'), outside = path.join(f.base, 'outside')
  await fs.mkdir(directory); await fs.mkdir(outside)
  await fs.writeFile(path.join(directory, '原件.tmp'), 'fixture')
  await fs.link(path.join(directory, '原件.tmp'), path.join(directory, '硬链接.tmp'))
  const old = path.join(directory, '旧时间.tmp'); await fs.writeFile(old, 'old')
  await fs.utimes(old, new Date('1969-12-31T12:34:56Z'), new Date('1969-12-31T12:34:56Z'))
  await fs.writeFile(path.join(outside, 'protected.txt'), 'keep')
  await fs.symlink(outside, path.join(f.root, 'junction'), 'junction')
  const initial = await fs.lstat(f.root, { bigint: true }), baseline = path.join(f.base, 'modern.sqlite')
  await scanNativeIndex(f.root, baseline, { initial })
  const expected = records(baseline), readerPath = path.join(__dirname, 'native-index-reader.cs'), readFile = fs.readFile
  const source = await readFile(readerPath, 'utf8')
  t.mock.method(os, 'release', () => '10.0.19045')
  for (const mode of ['missing-library', 'unsupported-information-class']) await t.test(mode, async sub => {
    const modified = mode === 'missing-library' ? source.replace('api-ms-win-core-file-l2-1-4.dll', 'tv-test-missing-metadata-api.dll')
      : source.replace('static bool Query(string path, out StatInfo info) {', '[DllImport("kernel32.dll", SetLastError=true)] static extern void SetLastError(uint code);\n  static bool SimulatedUnavailable(out StatInfo info) { info = default(StatInfo); SetLastError(87); return false; }\n  static bool Query(string path, out StatInfo info) {')
        .replace('if (GetFileInformationByName(Native(path), 3, out info, (uint)Marshal.SizeOf(typeof(StatInfo))))', 'if (SimulatedUnavailable(out info))')
    assert.notEqual(modified, source)
    sub.mock.method(fs, 'readFile', (target, ...args) => target === readerPath ? Promise.resolve(modified) : readFile(target, ...args))
    const filename = path.join(f.base, mode + '.sqlite'), state = await scanNativeIndex(f.root, filename, { initial })
    assert.equal(state.scanMethod, 'windows-native-metadata-stream'); assert.equal(state.files, 3)
    assert.equal(state.linksSkipped, 1)
    assert.deepEqual(records(filename).files, expected.files)
    assert.deepEqual(records(filename).folders, expected.folders)
    assert.equal(await fs.readFile(path.join(outside, 'protected.txt'), 'utf8'), 'keep')
  })
})

test('Compatibility falls back to the ordinary scanner when bulk enumeration is unsupported', { skip: !supportedHost() }, async t => {
  const f = await fixture(t), readerPath = path.join(__dirname, 'native-index-reader.cs'), readFile = fs.readFile
  await fs.writeFile(path.join(f.root, 'ordinary.tmp'), 'fixture')
  const source = await readFile(readerPath, 'utf8')
  const modified = source.replace('api-ms-win-core-file-l2-1-4.dll', 'tv-test-missing-metadata-api.dll')
    .replace('IdentityClass = 18, BulkClass = 19', 'IdentityClass = 18, BulkClass = 999')
  assert.notEqual(modified, source); assert.ok(modified.includes('BulkClass = 999'))
  t.mock.method(fs, 'readFile', (target, ...args) => target === readerPath ? Promise.resolve(modified) : readFile(target, ...args))
  t.mock.method(os, 'release', () => '10.0.19045')
  const initial = await fs.lstat(f.root, { bigint: true }), rejected = path.join(f.base, 'unsupported-bulk.sqlite')
  assert.equal(await scanNativeIndex(f.root, rejected, { initial }), null)
  await assert.rejects(fs.access(rejected), { code: 'ENOENT' })
  const filename = path.join(f.base, 'fallback.sqlite'), state = await buildIndex(f.root, filename)
  assert.equal(state.files, 1); assert.equal(state.partial, false)
  assert.equal(records(filename).files.length, 1)
  assert.equal(await fs.readFile(path.join(f.root, 'ordinary.tmp'), 'utf8'), 'fixture')
})

test('Compatibility scanning refuses a folder replaced by a junction during enumeration', { skip: !supportedHost() }, async t => {
  const f = await fixture(t), victim = path.join(f.root, 'victim'), moved = path.join(f.base, 'moved'), outside = path.join(f.base, 'outside')
  await fs.mkdir(victim); await fs.mkdir(outside); await fs.writeFile(path.join(outside, 'private.txt'), 'private')
  const readerPath = path.join(__dirname, 'native-index-reader.cs'), readFile = fs.readFile, source = await readFile(readerPath, 'utf8')
  const modified = source.replace('api-ms-win-core-file-l2-1-4.dll', 'tv-test-missing-metadata-api.dll')
  assert.notEqual(modified, source)
  t.mock.method(fs, 'readFile', (target, ...args) => target === readerPath ? Promise.resolve(modified) : readFile(target, ...args))
  t.mock.method(os, 'release', () => '10.0.19045')
  let replaced = false
  const filename = path.join(f.base, 'changed-compat.sqlite')
  const state = await scanNativeIndex(f.root, filename, { initial: await fs.lstat(f.root, { bigint: true }), writerFactory: target => {
    const writer = indexWriter(target)
    return { ...writer, directory: async (target, stat, parent) => {
      if (target === victim && !replaced) { replaced = true; await fs.rename(victim, moved); await fs.symlink(outside, victim, 'junction') }
      return writer.directory(target, stat, parent)
    } }
  } })
  assert.equal(replaced, true); assert.equal(state.partial, true)
  assert.equal(records(filename).files.some(row => row.includes('private.txt')), false)
  assert.equal(await fs.readFile(path.join(outside, 'private.txt'), 'utf8'), 'private')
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

test('Unavailable native metadata APIs fall back before creating the record file', { skip: !supportedHost() }, async t => {
  const f = await fixture(t), readerPath = path.join(__dirname, 'native-index-reader.cs'), readFile = fs.readFile
  const source = await readFile(readerPath, 'utf8')
  const modified = source.replace('api-ms-win-core-file-l2-1-4.dll', 'tv-test-missing-metadata-api.dll')
    .replace('uint driveType = GetDriveTypeW(path.Substring(0, 3));', 'uint driveType = 0;')
  assert.notEqual(source, modified)
  t.mock.method(fs, 'readFile', (target, ...args) => target === readerPath ? Promise.resolve(modified) : readFile(target, ...args))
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
    const marker = '} catch (DllNotFoundException) {'
    const position = source.lastIndexOf(marker); assert.ok(position >= 0)
    const modified = source.slice(0, position) + trailer + '\n    ' + source.slice(position)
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
