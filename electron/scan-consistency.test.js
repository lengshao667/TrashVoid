const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const path = require('node:path')
const { fileActionPolicy } = require('./file-action-policy')
const { canOfferLargeDeletion, createLargeFileManager } = require('./large-file-manager')
const { buildSpaceAdvice, createAdviceCollector, validateAdviceDeletion } = require('./space-advisor')
const { capacityLargeSnapshot } = require('./capacity-large-snapshot')
const { scanCapacity } = require('./capacity-scanner')
const { validateFileSnapshot } = require('./file-operation-guard')
const { createFileInspector } = require('./file-inspector')
const { searchLocal, validateSearchDeletion } = require('./local-search')
const { explainAdvancedFile } = require('./advanced-tools')
const GB = 1024 ** 3
const candidate = target => ({ path: target, bytes: GB, mtimeMs: Date.now() - 10 * 86400000, ...explainAdvancedFile(target) })
test('Advice and large-file actions agree for databases, models, projects, packages and media', () => {
  for (const [target, allowed] of [
    ['D:\\Data\\production.sqlite', false], ['D:\\Models\\model.safetensors', false],
    ['D:\\Downloads\\tool-setup.exe', true], ['C:\\Windows\\Installer\\component.msi', false],
    ['C:\\Users\\x\\AppData\\Local\\Vendor\\update.exe', false], ['D:\\Downloads\\movie.mp4', true]
  ]) {
    const item = candidate(target), policy = fileActionPolicy(item, { apps: [], exclusions: [] })
    assert.equal(policy.canDelete, allowed, target)
    assert.equal(canOfferLargeDeletion(item, [], []), allowed, target)
    const advice = buildSpaceAdvice({ candidates: [item], drive: target.slice(0, 2) }).items.find(row => row.itemType === 'file')
    assert.ok(advice, target)
    assert.equal(advice.canTrash, allowed, target)
  }
})
test('Every known application root, missing context and ignored paths prevent direct deletion', () => {
  const item = candidate('D:\\Resources\\movie.mp4')
  for (const field of ['location', 'installLocation', 'sizePath', 'executablePath']) {
    const app = { [field]: field === 'executablePath' ? 'D:\\Resources\\tool.exe' : 'D:\\Resources' }
    assert.equal(canOfferLargeDeletion(item, [app], []), false)
  }
  assert.equal(fileActionPolicy(item, { apps: null, exclusions: [] }).canDelete, false)
  assert.equal(fileActionPolicy(item, { apps: [], exclusions: [{ path: 'D:\\Resources' }] }).canDelete, false)
})
test('The full traversal keeps exact top 50 even below advice thresholds, without retaining all file entries', () => {
  const collector = createAdviceCollector()
  for (let i = 0; i < 1000; i++) collector.record('D:\\Media\\' + i + '.mp4', { size: i, mtimeMs: 1 })
  assert.equal(collector.values().length, 0)
  const rows = collector.largestFiles()
  assert.equal(rows.length, 50); assert.equal(rows[0].bytes, 999); assert.equal(rows[49].bytes, 950)
  assert.equal(collector.stats().observedFiles, 1000)
})
test('Complete-scan snapshots reuse enumeration, while explicit refresh still rescans', async () => {
  const item = candidate('D:\\Media\\video.mp4'); item.id = 'video'
  let scans = 0
  const snapshot = capacityLargeSnapshot({ files: 500, largeCandidates: [item], scannedAt: new Date().toISOString(), candidateStats: { topLimit: 50, observedFiles: 500 }, partial: false }, 'D:')
  const manager = createLargeFileManager({ getScanSnapshot: (drive, owner) => drive === 'D:' && owner === 7 ? snapshot : null,
    findLargeFiles: async () => { scans++; return { items: [item] } }, listRegisteredApps: async () => [], listExclusions: async () => [] })
  assert.equal((await manager.find('D:', 7)).source, 'capacity'); assert.equal(scans, 0)
  await manager.find('D:', 7, { refresh: true }); assert.equal(scans, 1)
  await manager.find('C:', 7); await manager.find('D:', 8); assert.equal(scans, 3)
  assert.equal(capacityLargeSnapshot({ cancelled: true, largeCandidates: [item] }, 'D:'), null)
})
test('Reused file timestamps retain precision and still reject a later modification', async t => {
  const root = await fs.mkdtemp(path.join(process.cwd(), '.trashvoid-consistency-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  const target = path.join(root, 'notes.txt')
  await fs.writeFile(target, 'notes')
  await fs.utimes(target, 1710000000.123456, 1710000000.123456)
  const result = await scanCapacity(root)
  const item = result.largeCandidates[0], stat = await fs.stat(target)
  assert.equal(item.mtimeMs, stat.mtimeMs)
  await validateFileSnapshot(item)
  await fs.appendFile(target, 'changed')
  await assert.rejects(validateFileSnapshot(item), /变化/)
})
test('Search and inspector recheck newly installed application ownership before recycling', async t => {
  const root = await fs.mkdtemp(path.join(process.cwd(), '.trashvoid-policy-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  const target = path.join(root, 'notes.txt'); await fs.writeFile(target, 'ordinary text')
  let apps = []
  const context = () => ({ apps, exclusions: [] })
  const inspector = createFileInspector({ listRegisteredApps: async () => apps, trashItem: () => assert.fail('no real trash') })
  const inspected = await inspector.inspect(target, 1)
  const search = await searchLocal([root], 'notes', undefined, undefined, { minFileMB: 0, kind: 'file' }, { fileContext: context })
  assert.equal(inspected.canDelete, true); assert.equal(search.items[0].canDelete, true)
  apps = [{ location: root }]
  await assert.rejects(inspector.trash(inspected.id, 1), /已安装应用/)
  await assert.rejects(validateSearchDeletion(search.items[0], [], apps), /已安装应用/)
  await assert.rejects(validateAdviceDeletion({ ...search.items[0], canTrash: true, itemType: 'file' }, [], apps), /已安装应用/)
  assert.equal((await inspector.inspect(target, 1)).canDelete, false)
})
