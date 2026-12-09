const test = require('node:test')
const assert = require('node:assert/strict')
const fsp = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const {
  explainAdvancedFile,
  explainProcess,
  isStrongLeftoverMatch,
  parseRecycleMetadataBuffer,
  scanRecycleBinRoots,
  deleteRecycleBinItems,
  captureRecycleBinState,
  findNewRecycleItems,
  restoreRecycleBinItems,
  normalizeRecycleRetentionDays,
  isRecycleManifestValid
} = require('./advanced-tools')
const { buildScheduledCommand } = require('./schedule-manager')

test('Advanced file entries include a one-sentence explanation and risk', () => {
  const result = explainAdvancedFile('C:\\Users\\u\\Downloads\\family.jpg')

  assert.equal(result.risk, 'caution')
  assert.match(result.plainSummary, /^这是/)
  assert.match(result.plainSummary, /不建议直接删除/)
})

test('Leftover matching rejects installed apps and loose token matches', () => {
  const missing = () => false

  assert.equal(isStrongLeftoverMatch({
    name: 'Adobe Creative Cloud',
    uninstallAvailable: true,
    systemComponent: false,
    location: ''
  }, 'Adobe Creative Cloud', missing), false)
  assert.equal(isStrongLeftoverMatch({
    name: 'Python 3.13.3 Test Suite (64-bit)',
    uninstallAvailable: false,
    systemComponent: false,
    location: ''
  }, 'com.nextvpn.fastest.yt', missing), false)
  assert.equal(isStrongLeftoverMatch({
    name: 'Ethereal 0.99.0',
    uninstallAvailable: false,
    systemComponent: false,
    location: ''
  }, 'Ethereal', missing), true)
})

test('Memory explanations distinguish system and ordinary app processes', () => {
  assert.match(explainProcess('Memory Compression', ''), /不建议结束/)
  assert.match(explainProcess('example.exe', 'C:\\Apps\\example.exe'), /程序位置/)
})

test('Packaged scheduled command does not append app.asar as an app argument', () => {
  const command = buildScheduledCommand({
    appPath: 'C:\\TrashVoid\\resources\\app.asar',
    isPackaged: true,
    drive: 'C:'
  })

  assert.match(command, /--scheduled-audit C:$/)
  assert.doesNotMatch(command, /app\.asar/)
})

function makeRecycleMetadata(deletedAtMs, bytes, originalPath = '', version = 2) {
  const characters = originalPath ? originalPath.length + 1 : 0
  const buffer = Buffer.alloc(originalPath ? (version === 1 ? 24 + 520 : 28 + characters * 2) : 24)
  const fileTime = (BigInt(deletedAtMs) + 11644473600000n) * 10000n
  buffer.writeBigInt64LE(BigInt(version), 0)
  buffer.writeBigInt64LE(BigInt(bytes), 8)
  buffer.writeBigInt64LE(fileTime, 16)
  if (originalPath && version === 1) buffer.write(originalPath + '\0', 24, 520, 'utf16le')
  if (originalPath && version === 2) {
    buffer.writeUInt32LE(characters, 24)
    buffer.write(originalPath + '\0', 28, characters * 2, 'utf16le')
  }
  return buffer
}

test('Recycle Bin scanning counts only paired payloads and filters by deletion age', async (t) => {
  const recycleRoot = await fsp.mkdtemp(path.join(os.tmpdir(), 'trashvoid-recycle-scan-'))
  const nowMs = Date.now()
  const oldTime = nowMs - 40 * 24 * 60 * 60 * 1000
  const recentTime = nowMs - 2 * 24 * 60 * 60 * 1000
  t.after(() => fsp.rm(recycleRoot, { recursive: true, force: true }))

  await fsp.writeFile(path.join(recycleRoot, '$IOLD001.tmp'), makeRecycleMetadata(oldTime, 3))
  await fsp.writeFile(path.join(recycleRoot, '$ROLD001.tmp'), 'old')
  await fsp.writeFile(path.join(recycleRoot, '$INEW001.tmp'), makeRecycleMetadata(recentTime, 6))
  await fsp.writeFile(path.join(recycleRoot, '$RNEW001.tmp'), 'recent')
  await fsp.writeFile(path.join(recycleRoot, '$IORPHAN.tmp'), makeRecycleMetadata(oldTime, 99))

  const parsed = parseRecycleMetadataBuffer(makeRecycleMetadata(oldTime, 3))
  assert.equal(parsed.bytes, 3)
  assert.equal(parsed.deletedAtMs, oldTime)
  assert.equal(normalizeRecycleRetentionDays('30'), 30)
  assert.throws(() => normalizeRecycleRetentionDays(0), /7, 30 or 60/)

  const snapshot = await scanRecycleBinRoots([recycleRoot], { retentionDays: 30, nowMs })
  assert.equal(snapshot.count, 2)
  assert.equal(snapshot.bytes, 9)
  assert.equal(snapshot.eligibleCount, 1)
  assert.equal(snapshot.eligibleBytes, 3)
  assert.equal(snapshot.orphanMetadataCount, 1)
  assert.equal(snapshot.items.length, 1)

  const result = await deleteRecycleBinItems(snapshot.items, {
    retentionDays: 30,
    allowedRoots: [recycleRoot],
    nowMs
  })
  assert.equal(result.count, 1)
  assert.equal(result.failed, 0)
  assert.equal(await fsp.stat(path.join(recycleRoot, '$ROLD001.tmp')).catch(() => null), null)
  assert.ok(await fsp.stat(path.join(recycleRoot, '$RNEW001.tmp')))
})

test('Recycle Bin deletion rechecks metadata age and rejects changed items', async (t) => {
  const recycleRoot = await fsp.mkdtemp(path.join(os.tmpdir(), 'trashvoid-recycle-recheck-'))
  const nowMs = Date.now()
  const oldTime = nowMs - 40 * 24 * 60 * 60 * 1000
  const recentTime = nowMs - 2 * 24 * 60 * 60 * 1000
  t.after(() => fsp.rm(recycleRoot, { recursive: true, force: true }))

  const metadataPath = path.join(recycleRoot, '$ICHANGE.tmp')
  const payloadPath = path.join(recycleRoot, '$RCHANGE.tmp')
  await fsp.writeFile(metadataPath, makeRecycleMetadata(oldTime, 4))
  await fsp.writeFile(payloadPath, 'keep')
  const snapshot = await scanRecycleBinRoots([recycleRoot], { retentionDays: 30, nowMs })
  await fsp.writeFile(metadataPath, makeRecycleMetadata(recentTime, 4))

  const result = await deleteRecycleBinItems(snapshot.items, {
    retentionDays: 30,
    allowedRoots: [recycleRoot],
    nowMs
  })
  assert.equal(result.count, 0)
  assert.equal(result.failed, 1)
  assert.equal(result.results[0].status, 'too-new')
  assert.ok(await fsp.stat(payloadPath))
})

test('Recycle Bin manifests expire and reject malformed retention ranges', () => {
  const nowMs = Date.now()
  assert.equal(isRecycleManifestValid({ expiresAt: nowMs + 1000, retentionDays: 30, items: [] }, nowMs), true)
  assert.equal(isRecycleManifestValid({ expiresAt: nowMs - 1, retentionDays: 30, items: [] }, nowMs), false)
  assert.equal(isRecycleManifestValid({ expiresAt: nowMs + 1000, retentionDays: 1, items: [] }, nowMs), false)
  assert.equal(isRecycleManifestValid({ expiresAt: nowMs + 1000, retentionDays: 30 }, nowMs), false)
})

test('Recycle metadata v1 and v2 retain the original path for safe restoration', () => {
  const deletedAtMs = Date.now() - 1000
  const originalPath = 'C:\\Users\\Test\\cache.tmp'
  assert.equal(parseRecycleMetadataBuffer(makeRecycleMetadata(deletedAtMs, 12, originalPath, 1)).originalPath, originalPath)
  assert.equal(parseRecycleMetadataBuffer(makeRecycleMetadata(deletedAtMs, 12, originalPath, 2)).originalPath, originalPath)
})

test('Only new paired Recycle Bin entries can be restored and existing targets are never overwritten', async t => {
  const root = await fsp.mkdtemp(path.join(os.tmpdir(), 'trashvoid-recycle-restore-'))
  const recycleRoot = path.join(root, '$Recycle.Bin', 'S-1-test')
  const restoreRoot = path.join(root, 'Restored')
  await fsp.mkdir(recycleRoot, { recursive: true })
  await fsp.mkdir(restoreRoot)
  t.after(() => fsp.rm(root, { recursive: true, force: true }))

  const deletedAtMs = Date.now() - 1000
  const originalPath = path.join(restoreRoot, 'cache.tmp')
  const metadataPath = path.join(recycleRoot, '$IRESTORE.tmp')
  const payloadPath = path.join(recycleRoot, '$RRESTORE.tmp')
  const before = await captureRecycleBinState([recycleRoot])
  await fsp.writeFile(metadataPath, makeRecycleMetadata(deletedAtMs, 5, originalPath))
  await fsp.writeFile(payloadPath, 'cache')

  const items = await findNewRecycleItems([originalPath], before, { deletedAfterMs: deletedAtMs - 1000 })
  assert.equal(items.length, 1)
  const restored = await restoreRecycleBinItems(items, { allowedRoots: [recycleRoot] })
  assert.equal(restored.count, 1)
  assert.equal(await fsp.readFile(originalPath, 'utf8'), 'cache')
  assert.equal(await fsp.stat(metadataPath).catch(() => null), null)
  assert.equal(await fsp.stat(payloadPath).catch(() => null), null)

  const conflictPath = path.join(restoreRoot, 'conflict.tmp')
  const conflictMetadata = path.join(recycleRoot, '$ICONFLICT.tmp')
  const conflictPayload = path.join(recycleRoot, '$RCONFLICT.tmp')
  await fsp.writeFile(conflictPath, 'keep')
  await fsp.writeFile(conflictMetadata, makeRecycleMetadata(deletedAtMs, 7, conflictPath))
  await fsp.writeFile(conflictPayload, 'recycle')
  const conflict = await restoreRecycleBinItems([{
    id: 'conflict', recycleRoot, metadataPath: conflictMetadata, payloadPath: conflictPayload,
    originalPath: conflictPath, deletedAtMs, bytes: 7
  }], { allowedRoots: [recycleRoot] })
  assert.equal(conflict.count, 0)
  assert.equal(conflict.results[0].status, 'conflict')
  assert.equal(await fsp.readFile(conflictPath, 'utf8'), 'keep')
  assert.equal(await fsp.readFile(conflictPayload, 'utf8'), 'recycle')
})

test('Recovery baseline keeps old invalid metadata names without parsing unrelated recycled content', async t => {
  const root = await fsp.mkdtemp(path.join(os.tmpdir(), 'trashvoid-recycle-baseline-'))
  t.after(async () => { assert.equal(path.dirname(root), os.tmpdir()); assert.ok(path.basename(root).startsWith('trashvoid-recycle-baseline-')); await fsp.rm(root, { recursive: true, force: true }) })
  const bin = path.join(root, 'bin'); await fsp.mkdir(bin)
  const oldMetadata = path.join(bin, '$IOLD.tmp'), oldTarget = path.join(root, 'old-original.tmp'), newTarget = path.join(root, 'new-original.tmp')
  await fsp.writeFile(oldMetadata, 'old invalid record, no paired payload')
  const before = await captureRecycleBinState([bin])
  assert.deepEqual(before.metadataPaths, [oldMetadata.toLowerCase()])
  const at = Date.now() - 1000
  await fsp.writeFile(oldMetadata, makeRecycleMetadata(at, 3, oldTarget)); await fsp.writeFile(path.join(bin, '$ROLD.tmp'), 'old')
  await fsp.writeFile(path.join(bin, '$INEW.tmp'), makeRecycleMetadata(at, 3, newTarget)); await fsp.writeFile(path.join(bin, '$RNEW.tmp'), 'new')
  const matched = await findNewRecycleItems([oldTarget, newTarget], before, { deletedAfterMs: at - 1000 })
  assert.deepEqual(matched.map(item => item.originalPath), [newTarget])
})

test('Recycle Bin scanning measures nested directory payloads accurately without partial false positives', async t => {
  const recycleRoot = await fsp.mkdtemp(path.join(os.tmpdir(), 'trashvoid-recycle-dir-'))
  t.after(() => fsp.rm(recycleRoot, { recursive: true, force: true }))
  const nowMs = Date.now()
  const oldTime = nowMs - 45 * 24 * 60 * 60 * 1000

  const dirPayload = path.join(recycleRoot, '$RDIR001')
  await fsp.mkdir(path.join(dirPayload, 'nested'), { recursive: true })
  await fsp.writeFile(path.join(dirPayload, 'a.bin'), Buffer.alloc(1200, 1))
  await fsp.writeFile(path.join(dirPayload, 'nested', 'b.bin'), Buffer.alloc(800, 2))
  await fsp.writeFile(path.join(recycleRoot, '$IDIR001'), makeRecycleMetadata(oldTime, 500, 'C:\\Temp\\dir'))
  await fsp.writeFile(path.join(recycleRoot, '$IORPHAN1'), makeRecycleMetadata(oldTime, 9999, 'C:\\Temp\\gone1'))
  await fsp.writeFile(path.join(recycleRoot, '$IORPHAN2'), makeRecycleMetadata(oldTime, 9999, 'C:\\Temp\\gone2'))

  const snapshot = await scanRecycleBinRoots([recycleRoot], { retentionDays: 30, nowMs })
  assert.equal(snapshot.count, 1)
  assert.equal(snapshot.bytes, 2000)
  assert.equal(snapshot.eligibleCount, 1)
  assert.equal(snapshot.eligibleBytes, 2000)
  assert.equal(snapshot.orphanMetadataCount, 2)
  assert.equal(snapshot.scanPartial, false)
})

test('ordinary restore recreates absent original directories and preserves both files on a conflict', async t => {
  const root = await fsp.mkdtemp(path.join(os.tmpdir(), 'tv-ordinary-restore-'))
  t.after(() => fsp.rm(root, { recursive: true, force: true }))
  const recycleRoot = path.join(root, '$Recycle.Bin', 'S-1-fixture')
  const originalPath = path.join(root, 'missing', 'sub', 'fixture.txt')
  const metadataPath = path.join(recycleRoot, '$IFIXTURE.txt')
  const payloadPath = path.join(recycleRoot, '$RFIXTURE.txt')
  const deletedAtMs = Date.now() - 1000
  await fsp.mkdir(recycleRoot, { recursive: true })
  await fsp.mkdir(path.dirname(originalPath), { recursive: true })
  await fsp.writeFile(originalPath, 'existing')
  await fsp.writeFile(metadataPath, makeRecycleMetadata(deletedAtMs, 7, originalPath))
  await fsp.writeFile(payloadPath, 'recycle')
  const snapshot = await scanRecycleBinRoots([recycleRoot])
  assert.equal(snapshot.eligibleCount, 0)
  assert.equal(snapshot.ordinary.length, 1)
  assert.equal(snapshot.ordinary[0].originalPath, originalPath)
  const restore = () => restoreRecycleBinItems(snapshot.ordinary, { allowedRoots: [recycleRoot] })
  assert.equal((await restore()).results[0].status, 'conflict')
  assert.equal(await fsp.readFile(originalPath, 'utf8'), 'existing')
  assert.equal(await fsp.readFile(payloadPath, 'utf8'), 'recycle')
  await fsp.unlink(originalPath)
  await fsp.rmdir(path.dirname(originalPath))
  await fsp.rmdir(path.join(root, 'missing'))
  assert.equal((await restore()).results[0].status, 'restored')
  assert.equal(await fsp.readFile(originalPath, 'utf8'), 'recycle')
  await assert.rejects(fsp.lstat(payloadPath), { code: 'ENOENT' })
})
