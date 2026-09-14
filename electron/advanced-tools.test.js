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

  assert.match(command, /--scheduled-clean C:$/)
  assert.doesNotMatch(command, /app\.asar/)
})

function makeRecycleMetadata(deletedAtMs, bytes) {
  const buffer = Buffer.alloc(24)
  const fileTime = (BigInt(deletedAtMs) + 11644473600000n) * 10000n
  buffer.writeBigInt64LE(2n, 0)
  buffer.writeBigInt64LE(BigInt(bytes), 8)
  buffer.writeBigInt64LE(fileTime, 16)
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
