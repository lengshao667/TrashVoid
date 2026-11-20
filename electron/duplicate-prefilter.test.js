const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const path = require('node:path')
const { createHash } = require('node:crypto')
const Module = require('node:module')
const { buildIndex } = require('./unified-index-scan')
const { createUnifiedIndex } = require('./unified-index')
const { configureUnifiedRuntime } = require('./unified-runtime')
const { findIndexedDuplicates } = require('./indexed-duplicates')
const { fileIdentity, statTimeMs, sampleFileSnapshot, hashFileSnapshot } = require('./file-operation-guard')

async function fixture(t) {
  const parent = path.resolve(__dirname, '../build'), base = await fs.mkdtemp(path.join(parent, 'tv-duplicate-prefilter-'))
  const root = path.join(base, 'data'); await fs.mkdir(root)
  const index = createUnifiedIndex({ directory: path.join(base, 'records'), scan: (target, filename) => buildIndex(target, filename, { probe: async () => ({ allowed: true }) }) })
  configureUnifiedRuntime(index)
  t.after(async () => { configureUnifiedRuntime(null); await index.dispose(); assert.equal(path.dirname(base), parent); assert.ok(path.basename(base).startsWith('tv-duplicate-prefilter-')); await fs.rm(base, { recursive: true, force: true }) })
  return { root, index }
}
async function snapshot(target) {
  const stat = await fs.stat(target, { bigint: true })
  return { path: target, bytes: Number(stat.size), mtimeMs: statTimeMs(stat), mtimeNs: String(stat.mtimeNs), ctimeNs: String(stat.ctimeNs), fileIdentity: fileIdentity(stat) }
}
function observeReads(t, root, onRead = async () => {}) {
  const open = fs.open.bind(fs), state = { bytes: 0, calls: 0, opens: 0, closes: 0 }
  t.mock.method(fs, 'open', async (target, ...args) => {
    const handle = await open(target, ...args)
    if (typeof target !== 'string' || !target.startsWith(root + path.sep)) return handle
    state.opens++
    return {
      stat: (...args) => handle.stat(...args),
      read: async (...args) => { const result = await handle.read(...args); state.bytes += result.bytesRead; state.calls++; await onRead(state, target, result); return result },
      close: async () => { state.closes++; await handle.close() }
    }
  })
  return state
}

test('Sample-only candidates do not need explanations while retained duplicates still receive them', async t => {
  const { root, index } = await fixture(t), size = 300 * 1024
  for (const name of ['same-a.tmp', 'same-b.tmp']) await fs.writeFile(path.join(root, name), Buffer.alloc(size, 1))
  await fs.writeFile(path.join(root, 'different.tmp'), Buffer.alloc(size, 2))
  await index.ensure(root)
  const advanced = require('./advanced-tools'), original = advanced.explainAdvancedFile, explained = []
  const modulePath = path.join(__dirname, 'indexed-duplicates.js'), source = await fs.readFile(modulePath, 'utf8')
  const captured = new Module(modulePath, module); captured.filename = modulePath; captured.paths = Module._nodeModulePaths(__dirname)
  try {
    advanced.explainAdvancedFile = target => { explained.push(target); return original(target) }
    captured._compile(source, modulePath)
  } finally { advanced.explainAdvancedFile = original }
  const result = await captured.exports.findIndexedDuplicates([root])
  assert.equal(result.verification.sampledFiles, 3); assert.equal(result.verification.prefilteredFiles, 1)
  assert.equal(result.verification.fullHashFiles, 2); assert.equal(result.groups[0].count, 2)
  assert.deepEqual(explained.map(target => path.basename(target)).sort(), ['same-a.tmp', 'same-b.tmp'])
  assert.ok(result.loadCopies(result.groups[0].id, 0).copies.every(copy => copy.explanationKind && copy.what))
})

test('Equal file edges do not prove duplicates: middle bytes must still match in the full hash', async t => {
  const { root, index } = await fixture(t), body = Buffer.alloc(1024 * 1024, 65)
  await fs.writeFile(path.join(root, 'same-a.tmp'), body); await fs.writeFile(path.join(root, 'same-b.tmp'), body)
  const middle = Buffer.from(body); middle[16384] = 66
  await fs.writeFile(path.join(root, 'middle-diff.tmp'), middle)
  const head = Buffer.from(body); head[0] = 67
  await fs.writeFile(path.join(root, 'head-diff.tmp'), head)
  const tail = Buffer.from(body); tail[tail.length - 1] = 68
  await fs.writeFile(path.join(root, 'tail-diff.tmp'), tail)
  await index.ensure(root)
  const observed = observeReads(t, root)
  const result = await findIndexedDuplicates([root])
  assert.equal(result.total, 1); assert.equal(result.groups[0].count, 2)
  assert.deepEqual(result.loadCopies(result.groups[0].id, 0).copies.map(copy => path.basename(copy.path)).sort(), ['same-a.tmp', 'same-b.tmp'])
  assert.equal(result.groups[0].hash, createHash('sha256').update(body).digest('hex'))
  assert.deepEqual(result.verification, { candidates: 5, sampledFiles: 5, sampleReadBytes: 61440, prefilteredFiles: 2, fullHashFiles: 3, fullReadBytes: 3 * body.length, hashedBytes: 3 * body.length })
  assert.equal(observed.bytes, result.verification.sampleReadBytes + result.verification.fullReadBytes)
  assert.equal(observed.opens, observed.closes)
  let moves = 0
  await fs.writeFile(path.join(root, 'same-b.tmp'), middle)
  await assert.rejects(result.execute(result.groups[0].id, path.join(root, 'same-a.tmp'), async () => { moves++ }, { apps: [], exclusions: [] }), /变化/)
  assert.equal(moves, 0, 'deletion must still revalidate the entire group before the first move')
})

test('Different large-file edges avoid all full reads, without dropping same-size candidates silently', async t => {
  const { root, index } = await fixture(t), size = 1024 * 1024, count = 32
  for (let i = 0; i < count; i++) { const body = Buffer.alloc(size, 65); body.writeUInt32LE(i, 0); await fs.writeFile(path.join(root, 'different-' + i + '.tmp'), body) }
  await index.ensure(root)
  const observed = observeReads(t, root), result = await findIndexedDuplicates([root])
  assert.equal(result.scannedFiles, count); assert.equal(result.total, 0); assert.equal(result.partial, false)
  assert.equal(result.verification.sampledFiles, count); assert.equal(result.verification.prefilteredFiles, count)
  assert.equal(result.verification.fullHashFiles, 0); assert.equal(result.verification.fullReadBytes, 0)
  assert.equal(observed.bytes, count * 12288)
  assert.ok(observed.bytes / (count * size) < 0.02, 'actual handle reads, not just a calculated estimate, must fall below two percent')
  const optimizedReadBytes = observed.bytes
  for (let i = 0; i < count; i++) await hashFileSnapshot(await snapshot(path.join(root, 'different-' + i + '.tmp')))
  const fullReadBytes = observed.bytes - optimizedReadBytes
  assert.equal(fullReadBytes, count * size)
  t.diagnostic(JSON.stringify({ isolatedSamples: count, bytesPerFile: size, actualPrefilterReadBytes: optimizedReadBytes, actualFullReadBytes: fullReadBytes, lessReadPercent: 100 * (1 - optimizedReadBytes / fullReadBytes), wallClockSpeedClaimed: false }))
})

test('Matching edges with different midpoints avoid full reads while genuine copies are fully hashed', async t => {
  const { root, index } = await fixture(t), size = 1024 * 1024, body = Buffer.alloc(size, 65), count = 8
  for (let i = 0; i < count; i++) {
    const distinct = Buffer.from(body); distinct.writeUInt32LE(i + 1, Math.floor((size - 4096) / 2))
    await fs.writeFile(path.join(root, `different-${i}.tmp`), distinct)
  }
  for (const name of ['same-a.tmp', 'same-b.tmp']) await fs.writeFile(path.join(root, name), body)
  await index.ensure(root)
  const observed = observeReads(t, root), result = await findIndexedDuplicates([root])
  try {
    assert.equal(result.total, 1); assert.equal(result.groups[0].count, 2)
    assert.equal(result.groups[0].hash, createHash('sha256').update(body).digest('hex'))
    assert.equal(result.verification.sampledFiles, count + 2); assert.equal(result.verification.sampleReadBytes, (count + 2) * 12288)
    assert.equal(result.verification.prefilteredFiles, count); assert.equal(result.verification.fullHashFiles, 2)
    assert.equal(result.verification.fullReadBytes, 2 * size)
    assert.equal(observed.bytes, result.verification.sampleReadBytes + result.verification.fullReadBytes)
    assert.equal(observed.opens, observed.closes)
  } finally { await result.dispose() }
})

test('Sampling ranges do not overlap at small-file boundaries', async t => {
  const { root } = await fixture(t)
  for (const size of [0, 1, 4096, 4097, 8191, 8192, 8193, 12287, 12288, 12289, 262144, 262145, 1048575, 1048576, 1048577]) {
    const target = path.join(root, `boundary-${size}.tmp`), body = Buffer.alloc(size, 65)
    await fs.writeFile(target, body)
    const item = await snapshot(target), sampled = await sampleFileSnapshot(item), full = await hashFileSnapshot(item)
    assert.equal(sampled.readBytes, Math.min(size, 8192) + (size >= 12288 ? 4096 : 0), `size ${size}`)
    assert.ok(sampled.readBytes <= size)
    assert.equal(full.readBytes, size); assert.equal(full.hash, createHash('sha256').update(body).digest('hex'))
  }
})

test('Cancelling a full large-file read stops before the next block and closes the handle', async t => {
  const { root } = await fixture(t), target = path.join(root, 'large-cancel.tmp')
  await fs.writeFile(target, Buffer.alloc(3 * 1024 * 1024, 65))
  const item = await snapshot(target), controller = new AbortController(), observed = observeReads(t, root, () => controller.abort())
  await assert.rejects(hashFileSnapshot(item, [], { signal: controller.signal }), { code: 'ABORT_ERR' })
  assert.equal(observed.calls, 1); assert.equal(observed.bytes, 1024 * 1024); assert.equal(observed.opens, observed.closes)
})

test('Small files use full hashes directly and genuine duplicates remain complete', async t => {
  const { root, index } = await fixture(t), body = Buffer.from('small independent copies')
  for (const name of ['first.tmp', 'second.tmp']) await fs.writeFile(path.join(root, name), body)
  await index.ensure(root)
  const result = await findIndexedDuplicates([root])
  assert.equal(result.total, 1); assert.equal(result.verification.sampledFiles, 0)
  assert.equal(result.verification.fullHashFiles, 2); assert.equal(result.verification.fullReadBytes, body.length * 2)
})

test('Small duplicate files use bounded concurrent reads and leave no handles open', async t => {
  const { root, index } = await fixture(t), body = Buffer.alloc(8192, 65)
  for (let i = 0; i < 12; i++) await fs.writeFile(path.join(root, `parallel-${i}.tmp`), body)
  await index.ensure(root)
  let active = 0, maximum = 0
  const observed = observeReads(t, root, async () => {
    maximum = Math.max(maximum, ++active)
    await new Promise(resolve => setTimeout(resolve, 15))
    active--
  })
  const result = await findIndexedDuplicates([root])
  assert.equal(result.total, 1); assert.equal(result.groups[0].count, 12)
  assert.equal(result.verification.fullHashFiles, 12); assert.equal(observed.bytes, body.length * 12)
  assert.ok(maximum > 1 && maximum <= 4, `expected two to four simultaneous reads, got ${maximum}`)
  assert.equal(observed.opens, observed.closes)
})

test('Large duplicate files keep full-content reads sequential', async t => {
  const { root, index } = await fixture(t), body = Buffer.alloc(8 * 1024 * 1024 + 1, 65)
  for (let i = 0; i < 4; i++) await fs.writeFile(path.join(root, `large-${i}.tmp`), body)
  await index.ensure(root)
  let active = 0, maximum = 0
  const observed = observeReads(t, root, async (_state, _target, read) => {
    if (read.bytesRead <= 8192) return
    maximum = Math.max(maximum, ++active)
    await new Promise(resolve => setTimeout(resolve, 2))
    active--
  })
  const result = await findIndexedDuplicates([root])
  assert.equal(result.total, 1); assert.equal(result.groups[0].count, 4)
  assert.equal(result.verification.fullHashFiles, 4); assert.equal(maximum, 1)
  assert.equal(observed.opens, observed.closes)
})

test('Cancelled and ignored samples do not open file bodies; a mid-read cancellation closes its handle', async t => {
  const { root } = await fixture(t), target = path.join(root, 'sample.tmp')
  await fs.writeFile(target, Buffer.alloc(1024 * 1024, 65))
  const item = await snapshot(target), controller = new AbortController()
  const observed = observeReads(t, root, () => controller.abort())
  await assert.rejects(sampleFileSnapshot(item, [{ path: root }]), /忽略/)
  assert.equal(observed.opens, 0)
  await assert.rejects(sampleFileSnapshot(item, [], { signal: controller.signal }), { code: 'ABORT_ERR' })
  assert.equal(observed.calls, 1); assert.equal(observed.opens, observed.closes)
  await assert.rejects(sampleFileSnapshot(item, [], { signal: controller.signal }), { code: 'ABORT_ERR' })
  assert.equal(observed.opens, 1)
})

test('A file changing during sampling cannot produce a usable fingerprint', async t => {
  const { root } = await fixture(t), target = path.join(root, 'changing.tmp'), body = Buffer.alloc(1024 * 1024, 65)
  await fs.writeFile(target, body)
  const item = await snapshot(target), observed = observeReads(t, root, async state => {
    if (state.calls === 1) { body[16384] = 66; await fs.writeFile(target, body) }
  })
  await assert.rejects(sampleFileSnapshot(item), /变化/)
  assert.equal(observed.opens, observed.closes)
})

test('An unexpected short read cannot be treated as a complete content hash', async t => {
  const { root } = await fixture(t), target = path.join(root, 'short-read.tmp')
  await fs.writeFile(target, Buffer.alloc(1024 * 1024, 65))
  const item = await snapshot(target), open = fs.open.bind(fs)
  t.mock.method(fs, 'open', async (...args) => {
    const handle = await open(...args)
    return { stat: (...args) => handle.stat(...args), read: async () => ({ bytesRead: 0 }), close: () => handle.close() }
  })
  await assert.rejects(sampleFileSnapshot(item), /完整读取/)
  await assert.rejects(hashFileSnapshot(item), /完整读取/)
})

test('Cancelling the sampling stage retires only its own analysis and preserves the shared index', async t => {
  const { root, index } = await fixture(t), body = Buffer.alloc(512 * 1024, 65)
  for (let i = 0; i < 8; i++) await fs.writeFile(path.join(root, `sample-${i}.tmp`), body)
  const snapshot = await index.ensure(root), before = (await fs.readdir(path.dirname(snapshot.filename))).sort()
  const controller = new AbortController(), ready = Promise.withResolvers(), release = Promise.withResolvers()
  let entered = 0
  const observed = observeReads(t, root, async () => { if (++entered === 2) ready.resolve(); await release.promise })
  const rejection = assert.rejects(findIndexedDuplicates([root], { signal: controller.signal }), /停止/)
  let timer
  try {
    await Promise.race([ready.promise, new Promise((_, reject) => { timer = setTimeout(() => reject(Error('parallel reads did not start')), 10000) })])
    controller.abort()
  } finally { clearTimeout(timer); release.resolve() }
  await rejection
  assert.ok(entered >= 2)
  assert.equal(observed.opens, observed.closes)
  assert.deepEqual((await fs.readdir(path.dirname(snapshot.filename))).sort(), before)
  assert.equal(await index.read(root, reader => reader.page().total), 8)
})

test('A failed sample is reported as incomplete, not silently treated as a non-duplicate', async t => {
  const { root, index } = await fixture(t), body = Buffer.alloc(512 * 1024, 65), denied = path.join(root, 'denied.tmp')
  for (const name of ['first.tmp', 'second.tmp', 'denied.tmp']) await fs.writeFile(path.join(root, name), body)
  await index.ensure(root)
  const open = fs.open.bind(fs)
  t.mock.method(fs, 'open', async (target, ...args) => {
    if (target === denied) throw Object.assign(Error('isolated denied read'), { code: 'EACCES' })
    return open(target, ...args)
  })
  const result = await findIndexedDuplicates([root])
  assert.equal(result.partial, true); assert.equal(result.hashFailures, 1)
  assert.equal(result.total, 1); assert.equal(result.groups[0].count, 2)
  assert.ok(!result.loadCopies(result.groups[0].id, 0).copies.some(copy => copy.path === denied))
})
