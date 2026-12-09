const test = require('node:test')
const assert = require('node:assert/strict')
const fsp = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { fileIdentity } = require('./file-operation-guard')
const {
  BUNDLE_KIND,
  BUNDLE_MANIFEST,
  recycleQueuedFiles,
  readRecycleBundleManifest,
  restoreRecycleBundle
} = require('./recycle-bundle')
const { scanRecycleBinRoots, restoreRecycleBinItems } = require('./advanced-tools')

function buildRecycleMetadataV2(originalPath, bytes = 0, deletedAtMs = Date.now()) {
  const pathBytes = Buffer.from(originalPath + '\0', 'utf16le')
  const header = Buffer.alloc(28)
  header.writeBigInt64LE(2n, 0)
  header.writeBigInt64LE(BigInt(bytes), 8)
  const fileTime = (BigInt(deletedAtMs) + 11644473600000n) * 10000n
  header.writeBigInt64LE(fileTime, 16)
  header.writeUInt32LE(pathBytes.length / 2, 24)
  return Buffer.concat([header, pathBytes])
}

async function makeTempDir(t, prefix) {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), prefix))
  t.after(() => fsp.rm(dir, { recursive: true, force: true }))
  return dir
}

test('Large category groups bundle into one directory for Recycle Bin while small groups use recycleBatch', async t => {
  const root = await makeTempDir(t, 'tv-bundle-pack-')
  const stagingBase = path.join(root, 'staging')
  const binRoot = path.join(root, 'bin')
  const chromeDir = path.join(root, 'chrome-cache')
  const miscDir = path.join(root, 'misc-cache')
  await Promise.all([
    fsp.mkdir(binRoot, { recursive: true }),
    fsp.mkdir(chromeDir, { recursive: true }),
    fsp.mkdir(miscDir, { recursive: true })
  ])

  const queued = []
  for (let i = 0; i < 60; i += 1) {
    const file = path.join(chromeDir, `f_${i}.dat`)
    await fsp.writeFile(file, `chrome-${i}`)
    const stat = await fsp.lstat(file, { bigint: true })
    queued.push({ path: file, bytes: Number(stat.size), identity: fileIdentity(stat), category: 'Chrome 网页缓存', ruleId: 'chrome.web-cache' })
  }
  for (let i = 0; i < 4; i += 1) {
    const file = path.join(miscDir, `m_${i}.tmp`)
    await fsp.writeFile(file, `misc-${i}`)
    const stat = await fsp.lstat(file, { bigint: true })
    queued.push({ path: file, bytes: Number(stat.size), identity: fileIdentity(stat), category: '零散临时文件', ruleId: 'windows.user-temp' })
  }

  const recycledDirs = []
  const batchFallbacks = []
  const outcomes = await recycleQueuedFiles(queued, {
    stagingBase,
    threshold: 50,
    recycleDirectory: async candidate => {
      assert.equal(candidate.directory, true)
      const dest = path.join(binRoot, '$RCHROME1')
      await fsp.rename(candidate.path, dest)
      await fsp.writeFile(path.join(binRoot, '$ICHROME1'), buildRecycleMetadataV2(candidate.path, 0, Date.now()))
      recycledDirs.push(dest)
      return 'recycled'
    },
    recycleBatch: async items => {
      batchFallbacks.push(...items.map(i => i.path))
      return items.map(() => 'recycled')
    }
  })

  assert.equal(recycledDirs.length, 1, '60 Chrome files should become 1 Recycle Bin directory')
  assert.equal(batchFallbacks.length, 4, '4 misc files stay on normal recycleBatch')
  assert.equal(outcomes.every(v => v === 'recycled'), true)

  const summary = await readRecycleBundleManifest(recycledDirs[0], { summaryOnly: true })
  assert.equal(summary.kind, BUNDLE_KIND)
  assert.equal(summary.category, 'Chrome 网页缓存')
  assert.equal(summary.count, 60)

  // Verify scanRecycleBinRoots instantly surfaces the bundle and restoreRecycleBundle restores all 60 files
  const snapshot = await scanRecycleBinRoots([binRoot], { retentionDays: 30 })
  assert.equal(snapshot.bundles.length, 1)
  assert.equal(snapshot.bundles[0].category, 'Chrome 网页缓存')
  assert.equal(snapshot.bundles[0].fileCount, 60)

  // Remove original parent dir to confirm restore safely recreates missing parent folders
  await fsp.rm(chromeDir, { recursive: true, force: true })

  // Create a conflict at one file path so we verify non-overwrite protection
  const conflictTarget = path.join(chromeDir, 'f_5.dat')
  await fsp.mkdir(chromeDir, { recursive: true })
  await fsp.writeFile(conflictTarget, 'brand-new-data')

  const progressUpdates = []
  const restored = await restoreRecycleBundle(snapshot.bundles[0], {
    allowedRoots: [binRoot],
    onProgress: p => progressUpdates.push(p)
  })
  assert.equal(restored.count, 59)
  assert.equal(restored.conflicts, 1)
  assert.equal(restored.remaining, 1)
  assert.equal(restored.status, 'partial')
  assert.ok(progressUpdates.length >= 2)
  assert.equal(await fsp.readFile(conflictTarget, 'utf8'), 'brand-new-data', 'existing file must never be overwritten')
  assert.equal(await fsp.readFile(path.join(chromeDir, 'f_0.dat'), 'utf8'), 'chrome-0')

  // Remove the conflicting file and restore the final remaining item — bundle should disappear completely
  await fsp.unlink(conflictTarget)
  const second = await restoreRecycleBundle(snapshot.bundles[0], { allowedRoots: [binRoot] })
  assert.equal(second.count, 1)
  assert.equal(second.remaining, 0)
  assert.equal(second.status, 'restored')
  assert.equal(await fsp.readFile(conflictTarget, 'utf8'), 'chrome-5')
  await assert.rejects(fsp.lstat(recycledDirs[0]), { code: 'ENOENT' })
  await assert.rejects(fsp.lstat(path.join(binRoot, '$ICHROME1')), { code: 'ENOENT' })
})

test('Failed directory recycle rolls files back and retries them individually', async t => {
  const root = await makeTempDir(t, 'tv-bundle-rollback-')
  const stagingBase = path.join(root, 'staging')
  const srcDir = path.join(root, 'src')
  await fsp.mkdir(srcDir, { recursive: true })

  const queued = []
  for (let i = 0; i < 6; i += 1) {
    const file = path.join(srcDir, `item-${i}.log`)
    await fsp.writeFile(file, `payload-${i}`)
    const stat = await fsp.lstat(file, { bigint: true })
    queued.push({ path: file, bytes: Number(stat.size), identity: fileIdentity(stat), category: '测试日志' })
  }

  const outcomes = await recycleQueuedFiles(queued, {
    stagingBase,
    threshold: 5,
    recycleDirectory: async () => 'unconfirmed',
    recycleBatch: async items => {
      assert.equal(items.length, queued.length)
      for (const item of items) {
        const stat = await fsp.lstat(item.path, { bigint: true })
        assert.equal(item.changedNs, String(stat.ctimeNs))
      }
      return items.map(() => 'recycled')
    }
  })

  assert.equal(outcomes.every(v => v === 'recycled'), true)
  for (let i = 0; i < 6; i += 1) {
    assert.equal(await fsp.readFile(path.join(srcDir, `item-${i}.log`), 'utf8'), `payload-${i}`)
  }
})

test('restoreRecycleBundle rejects path traversal and UNC targets, and restoreRecycleBinItems unpacks valid bundles', async t => {
  const root = await makeTempDir(t, 'tv-bundle-security-')
  const binRoot = path.join(root, 'bin')
  const restoreDir = path.join(root, 'restored')
  const payloadDir = path.join(binRoot, '$RBUNDLE2')
  const filesDir = path.join(payloadDir, 'files')
  const metaPath = path.join(binRoot, '$IBUNDLE2')
  await Promise.all([
    fsp.mkdir(filesDir, { recursive: true }),
    fsp.mkdir(restoreDir, { recursive: true })
  ])

  const goodDest = path.join(restoreDir, 'ok.txt')
  await fsp.writeFile(path.join(filesDir, '000001'), 'safe-content')
  await fsp.writeFile(path.join(filesDir, '000002'), 'bad-content')
  const deletedAtMs = Date.now()
  await fsp.writeFile(metaPath, buildRecycleMetadataV2(path.join(root, 'TrashVoid-Test'), 24, deletedAtMs))

  const manifest = {
    kind: BUNDLE_KIND,
    version: 1,
    id: 'sec-test',
    category: '安全校验包',
    drive: path.win32.parse(root).root.toUpperCase(),
    createdAt: new Date(deletedAtMs).toISOString(),
    count: 3,
    bytes: 36,
    entries: [
      { stored: 'files/000001', originalPath: goodDest, bytes: 12 },
      { stored: '../escape.txt', originalPath: path.join(restoreDir, 'escape.txt'), bytes: 12 },
      { stored: 'files/000002', originalPath: '\\\\attacker.invalid\\share\\evil.txt', bytes: 12 }
    ]
  }
  await fsp.writeFile(path.join(payloadDir, BUNDLE_MANIFEST), JSON.stringify(manifest))

  const result = await restoreRecycleBinItems([{
    id: 'undo-bundle',
    recycleRoot: binRoot,
    metadataPath: metaPath,
    payloadPath: payloadDir,
    originalPath: path.join(root, 'TrashVoid-Test'),
    bytes: 36,
    deletedAtMs
  }], { allowedRoots: [binRoot] })

  assert.equal(result.count, 1)
  assert.equal(await fsp.readFile(goodDest, 'utf8'), 'safe-content')
  await assert.rejects(fsp.lstat(path.join(restoreDir, 'escape.txt')), { code: 'ENOENT' })
})

test('restores 3000 bundled files into original directories, reporting a missing payload separately', async t => {
  const root = await makeTempDir(t, 'tv-bundle-load-')
  const recycleRoot = path.join(root, 'bin')
  const payloadPath = path.join(recycleRoot, '$RLOAD1')
  const metadataPath = path.join(recycleRoot, '$ILOAD1')
  const storedRoot = path.join(payloadPath, 'files')
  await fsp.mkdir(storedRoot, { recursive: true })
  const total = 3000
  const originalPath = path.join(root, 'TrashVoid-Load')
  const deletedAtMs = Date.now()
  const entries = Array.from({ length: total + 1 }, (_, i) => ({
    stored: 'files/' + String(i + 1).padStart(6, '0'),
    originalPath: path.join(root, 'restore', String(i % 12), `item-${i}.txt`),
    bytes: 5
  }))
  for (let start = 0; start < total; start += 64) {
    await Promise.all(entries.slice(start, Math.min(start + 64, total)).map(row => fsp.writeFile(path.join(payloadPath, row.stored), 'cache')))
  }
  await fsp.writeFile(metadataPath, buildRecycleMetadataV2(originalPath, total * 5, deletedAtMs))
  await fsp.writeFile(path.join(payloadPath, BUNDLE_MANIFEST), JSON.stringify({
    kind: BUNDLE_KIND, version: 1, id: 'load', category: 'Fixture', drive: path.win32.parse(root).root.toUpperCase(),
    createdAt: new Date(deletedAtMs).toISOString(), count: entries.length, bytes: entries.length * 5, entries
  }))
  const started = performance.now()
  const outcome = await restoreRecycleBundle({ id: 'load', recycleRoot, payloadPath, metadataPath, originalPath }, { allowedRoots: [recycleRoot] })
  const elapsed = performance.now() - started
  assert.equal(outcome.count, total)
  assert.equal(outcome.status, 'partial')
  assert.equal(outcome.missing, 1)
  assert.equal(outcome.remaining, 0)
  for (let i = 0; i < 12; i++) assert.equal(await fsp.readFile(entries[i].originalPath, 'utf8'), 'cache')
  t.diagnostic(`restore-only: ${Math.round(elapsed)} ms for ${total} files`)
})

test('Collapses pure-file cache subdirectories via O(1) directory rename and supports instant & conflict-safe merge restore', async t => {
  const root = await makeTempDir(t, 'tv-bundle-collapse-')
  const stagingBase = path.join(root, 'staging')
  const binRoot = path.join(root, 'bin')
  const ruleRoot = path.join(root, 'ChromeCache')
  const cacheDataDir = path.join(ruleRoot, 'Cache_Data')
  await Promise.all([
    fsp.mkdir(binRoot, { recursive: true }),
    fsp.mkdir(cacheDataDir, { recursive: true })
  ])

  const total = 1200
  const queued = []
  for (let i = 0; i < total; i += 64) {
    const end = Math.min(total, i + 64)
    await Promise.all(Array.from({ length: end - i }, async (_, k) => {
      const idx = i + k
      const file = path.join(cacheDataDir, `f_${String(idx).padStart(6, '0')}`)
      await fsp.writeFile(file, `v${idx}`)
    }))
  }
  for (let i = 0; i < total; i += 1) {
    const file = path.join(cacheDataDir, `f_${String(i).padStart(6, '0')}`)
    const stat = await fsp.lstat(file, { bigint: true })
    queued.push({
      path: file,
      bytes: Number(stat.size),
      device: String(stat.dev),
      index: String(stat.ino),
      modifiedNs: String(stat.mtimeNs),
      changedNs: String(stat.ctimeNs),
      identity: fileIdentity(stat),
      ruleRoot,
      category: 'Chrome 网页缓存',
      ruleId: 'chrome.web-cache'
    })
  }

  const recycledDirs = []
  const packStart = performance.now()
  const outcomes = await recycleQueuedFiles(queued, {
    stagingBase,
    recycleDirectory: async candidate => {
      const dest = path.join(binRoot, '$RDIR01')
      await fsp.rename(candidate.path, dest)
      await fsp.writeFile(path.join(binRoot, '$IDIR01'), buildRecycleMetadataV2(candidate.path, 0, Date.now()))
      recycledDirs.push(dest)
      return 'recycled'
    },
    recycleBatch: async () => assert.fail('collapsed directory must not hit fallback batch')
  })
  const packMs = performance.now() - packStart

  assert.equal(outcomes.every(v => v === 'recycled'), true)
  assert.equal(recycledDirs.length, 1)
  await assert.rejects(fsp.lstat(cacheDataDir), { code: 'ENOENT' }, 'Cache_Data should be moved in one O(1) rename')

  const manifest = await readRecycleBundleManifest(recycledDirs[0])
  assert.equal(manifest.count, total)
  assert.equal(manifest.entries.length, 1, '1200 files collapse to a single directory manifest entry')
  assert.equal(manifest.entries[0].kind, 'dir')

  // Instant restore when destination directory does not exist
  const snapshot = await scanRecycleBinRoots([binRoot], { retentionDays: 30 })
  assert.equal(snapshot.bundles.length, 1)
  assert.equal(snapshot.bundles[0].fileCount, total)

  const restoreStart = performance.now()
  const restored = await restoreRecycleBundle(snapshot.bundles[0], { allowedRoots: [binRoot] })
  const restoreMs = performance.now() - restoreStart
  assert.equal(restored.status, 'restored')
  assert.equal(restored.count, total)
  assert.equal(await fsp.readFile(path.join(cacheDataDir, 'f_000000'), 'utf8'), 'v0')
  assert.equal(await fsp.readFile(path.join(cacheDataDir, 'f_001199'), 'utf8'), 'v1199')
  t.diagnostic(`O(1) collapse pack: ${Math.round(packMs)} ms, instant restore: ${Math.round(restoreMs)} ms for ${total} files`)

  // Re-pack and test non-overwrite conflict merge when destination dir was recreated with a newer file
  const outcomes2 = await recycleQueuedFiles(queued, {
    stagingBase,
    recycleDirectory: async candidate => {
      const dest = path.join(binRoot, '$RDIR02')
      await fsp.rename(candidate.path, dest)
      await fsp.writeFile(path.join(binRoot, '$IDIR02'), buildRecycleMetadataV2(candidate.path, 0, Date.now()))
      return 'recycled'
    },
    recycleBatch: async () => assert.fail('collapsed directory must not hit fallback batch')
  })
  assert.equal(outcomes2.every(v => v === 'recycled'), true)
  await fsp.mkdir(cacheDataDir, { recursive: true })
  const conflictFile = path.join(cacheDataDir, 'f_000010')
  await fsp.writeFile(conflictFile, 'fresh-browser-data')
  const snapshot2 = await scanRecycleBinRoots([binRoot], { retentionDays: 30 })
  const merged = await restoreRecycleBundle(snapshot2.bundles[0], { allowedRoots: [binRoot] })
  assert.equal(merged.count, total - 1)
  assert.equal(merged.conflicts, 1)
  assert.equal(merged.remaining, 1)
  assert.equal(merged.status, 'partial')
  assert.equal(await fsp.readFile(conflictFile, 'utf8'), 'fresh-browser-data')
  assert.equal(await fsp.readFile(path.join(cacheDataDir, 'f_000000'), 'utf8'), 'v0')
})
