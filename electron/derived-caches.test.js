'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { buildIndex } = require('./unified-index-scan')
const { createCapacitySession } = require('./capacity-session')
const { indexReader } = require('./unified-index-store')
const { buildFtsCacheSync, ftsPathForSnapshot, snapshotStamp, queryFtsCache } = require('./search-fts-cache')
const { openDuplicateHashCache } = require('./duplicate-hash-cache')
const { readSnapshotHashesBatch } = require('./file-operation-guard')

const probe = async () => ({ allowed: true })

test('Capacity cache serves instant paged results with identical order and invalidates when snapshot changes', async t => {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'tv-cap-cache-'))
  t.after(() => fs.rm(base, { recursive: true, force: true }))
  const root = path.join(base, 'data'), subA = path.join(root, 'Alpha'), subB = path.join(root, 'Beta')
  const snap = path.join(base, 'snapshot.sqlite'), cacheDir = path.join(base, 'derived-cache')
  await fs.mkdir(subA, { recursive: true }); await fs.mkdir(subB, { recursive: true })
  await fs.writeFile(path.join(subA, 'big.bin'), Buffer.alloc(4096))
  await fs.writeFile(path.join(subB, 'small.bin'), Buffer.alloc(1024))
  await buildIndex(root, snap, { probe })

  // First session: cache miss, computes and writes cache after done.
  const first = createCapacitySession(root, { workerData: { indexFilename: snap, cacheDir, installedSoftware: [], storageRoots: [] } })
  const r1 = await first.result
  assert.equal(r1.bytes, 5120)
  assert.equal(r1.roots[0].name, 'Alpha')
  // Wait briefly for setImmediate cache write to flush.
  await new Promise(resolve => setTimeout(resolve, 250))
  await first.dispose()

  // Second session: cache hit!
  const second = createCapacitySession(root, { workerData: { indexFilename: snap, cacheDir, installedSoftware: [], storageRoots: [] } })
  const r2 = await second.result
  assert.equal(r2.bytes, 5120)
  assert.equal(r2.roots.length, r1.roots.length)
  assert.equal(r2.roots[0].name, 'Alpha')
  const alphaPage = await second.getPage(subA, 0, 30)
  assert.equal(alphaPage.total, 1)
  assert.equal(alphaPage.children[0].name, 'big.bin')
  await second.dispose()

  // Mutate snapshot: cache stamp mismatches and recomputes fresh totals!
  await fs.writeFile(path.join(subB, 'huge.bin'), Buffer.alloc(8192))
  await fs.unlink(snap)
  await buildIndex(root, snap, { probe })
  const third = createCapacitySession(root, { workerData: { indexFilename: snap, cacheDir, installedSoftware: [], storageRoots: [] } })
  const r3 = await third.result
  assert.equal(r3.bytes, 13312)
  assert.equal(r3.roots[0].name, 'Beta')
  await third.dispose()
})

test('FTS5 trigram cache matches streaming searchFiles for filenames, descendant folders, and subfolder scopes', async t => {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'tv-fts-cache-'))
  t.after(() => fs.rm(base, { recursive: true, force: true }))
  const root = path.join(base, 'data')
  const nested = path.join(root, 'MyVendorApp', 'SubFolder')
  const other = path.join(root, 'OtherDir')
  await fs.mkdir(nested, { recursive: true }); await fs.mkdir(other, { recursive: true })
  await fs.writeFile(path.join(nested, 'deep_file.dat'), 'hello')
  await fs.writeFile(path.join(other, 'torch_cuda.dll'), 'world')
  const snap = path.join(base, 'snapshot.sqlite'), cacheDir = path.join(base, 'derived-cache')
  await buildIndex(root, snap, { probe })

  const reader = indexReader(snap)
  try {
    const stamp = snapshotStamp(snap, reader.dataVersion())
    const ftsFile = ftsPathForSnapshot(cacheDir, snap)
    assert.equal(buildFtsCacheSync(snap, ftsFile, stamp), true)

    // Filename hit
    const cudaHits = queryFtsCache(ftsFile, stamp, 'cuda')
    const cudaRes = reader.searchByFtsIds(root, cudaHits)
    assert.equal(cudaRes.rows.length, 1)

    // Ancestor folder basename hit ("vendor" -> finds deep_file.dat inside MyVendorApp/SubFolder)
    const vendorHits = queryFtsCache(ftsFile, stamp, 'vendor')
    const vendorRes = reader.searchByFtsIds(root, vendorHits)
    assert.equal(vendorRes.rows.length, 1)

    // Subfolder scope isolation ("cuda" searched inside MyVendorApp should return 0)
    const scopedRes = reader.searchByFtsIds(path.join(root, 'MyVendorApp'), cudaHits)
    assert.equal(scopedRes.rows.length, 0)

    // Stale stamp rejects cache
    assert.equal(queryFtsCache(ftsFile, stamp + ':stale', 'cuda'), null)
  } finally {
    reader.close()
  }
})

test('Duplicate hash cache reuses verified hashes for unchanged files and invalidates on modification', async t => {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'tv-dupcache-'))
  t.after(() => fs.rm(base, { recursive: true, force: true }))
  const file = path.join(base, 'copy.bin')
  const cacheDir = path.join(base, 'derived-cache')
  await fs.writeFile(file, Buffer.alloc(65536, 7))
  const stat1 = await fs.lstat(file, { bigint: true })
  const makeItem = stat => ({
    path: file,
    bytes: Number(stat.size),
    mtimeMs: Number(stat.mtimeNs / 1000000n) + Number(stat.mtimeNs % 1000000n) / 1e6,
    mtimeNs: String(stat.mtimeNs),
    ctimeNs: String(stat.ctimeNs),
    links: Number(stat.nlink),
    fileIdentity: { dev: String(stat.dev), ino: String(stat.ino), ctimeMs: Number(stat.ctimeNs / 1000000n) + Number(stat.ctimeNs % 1000000n) / 1e6, exact: true }
  })

  const cache = openDuplicateHashCache(cacheDir)
  try {
    // Cold miss: reads full 65536 bytes
    const first = await readSnapshotHashesBatch([makeItem(stat1)], [], { sample: false, hashCache: cache })
    assert.equal(first[0].ok, true)
    assert.equal(first[0].result.readBytes, 65536)
    assert.equal(Boolean(first[0].result.cached), false)

    // Warm hit: 0 bytes read, exact same SHA-256!
    const second = await readSnapshotHashesBatch([makeItem(stat1)], [], { sample: false, hashCache: cache })
    assert.equal(second[0].ok, true)
    assert.equal(second[0].result.hash, first[0].result.hash)
    assert.equal(second[0].result.readBytes, 0)
    assert.equal(second[0].result.cached, true)

    // Modify file content (same size, different content & mtime): cache misses and recomputes new hash!
    await new Promise(resolve => setTimeout(resolve, 25))
    await fs.writeFile(file, Buffer.alloc(65536, 9))
    const stat2 = await fs.lstat(file, { bigint: true })
    const third = await readSnapshotHashesBatch([makeItem(stat2)], [], { sample: false, hashCache: cache })
    assert.equal(third[0].ok, true)
    assert.equal(third[0].result.readBytes, 65536)
    assert.notEqual(third[0].result.hash, first[0].result.hash)
  } finally {
    cache.close()
  }
})

test('Cached duplicate file still matches a brand-new uncached copy added later', async t => {
  const { configureUnifiedRuntime } = require('./unified-runtime')
  const { findIndexedDuplicates } = require('./indexed-duplicates')
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'tv-dupcache-newcopy-'))
  t.after(() => fs.rm(base, { recursive: true, force: true }))
  const root = path.join(base, 'data'), cacheDir = path.join(base, 'derived-cache')
  await fs.mkdir(root, { recursive: true })
  const payload = Buffer.alloc(100000, 42)
  await fs.writeFile(path.join(root, 'a.bin'), payload)
  await fs.writeFile(path.join(root, 'b.bin'), payload)

  const runScan = async tag => {
    const snap = path.join(base, `snapshot-00000000-0000-4000-8000-00000000000${tag}.sqlite`)
    const analysis = path.join(base, `analysis-00000000-0000-4000-8000-00000000000${tag}.sqlite`)
    await buildIndex(root, snap, { probe })
    const r = indexReader(snap)
    const snapshot = { root: r.state.root, filename: snap, state: r.state }
    r.close()
    configureUnifiedRuntime({
      scopeManaged: true,
      derivedCacheDir: () => cacheDir,
      ready: async () => snapshot,
      ensure: async () => snapshot,
      retain: () => () => {},
      analysisFile: async () => analysis,
      removeAnalysis: async f => { await fs.rm(f, { force: true }).catch(() => {}) }
    })
    try {
      const res = await findIndexedDuplicates([root], { context: { apps: [], exclusions: [] } })
      const summary = { total: res.total, totalCopies: res.totalCopies, fullReadBytes: res.verification.fullReadBytes }
      await res.dispose()
      return summary
    } finally {
      configureUnifiedRuntime(null)
    }
  }

  // Run 1: hashes a.bin & b.bin (200,000 bytes read)
  const r1 = await runScan('1')
  assert.equal(r1.total, 1)
  assert.equal(r1.totalCopies, 2)
  assert.equal(r1.fullReadBytes, 200000)

  // Add brand-new copy c.bin; Run 2: a.bin & b.bin hit cache, ONLY c.bin (100,000 bytes) is full-read, all 3 match!
  await fs.writeFile(path.join(root, 'c.bin'), payload)
  const r2 = await runScan('2')
  assert.equal(r2.total, 1)
  assert.equal(r2.totalCopies, 3)
  assert.equal(r2.fullReadBytes, 100000)
})
