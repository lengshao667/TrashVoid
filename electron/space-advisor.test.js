const test = require('node:test')
const assert = require('node:assert/strict')
const fsp = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const {
  buildSpaceAdvice,
  createAdviceCollector,
  validateAdviceDeletion
} = require('./space-advisor')

const MB = 1024 ** 2
test('Indexed candidates load detailed timestamps only when retained without omitting observed files', () => {
  const collector = createAdviceCollector(); let loaded = 0
  for (let i = 0; i < 200; i++) collector.record('D:\\Downloads\\clip-' + i + '.mp4', { size: 1 }, () => {
    loaded++; return { mtimeMs: 1000, ctimeMs: 1000, dev: 1n, ino: BigInt(i + 1) }
  })
  assert.equal(loaded, 50); assert.equal(collector.stats().observedFiles, 200)
  assert.equal(collector.largestFiles().length, 50)
  assert.ok(collector.largestFiles().every(row => row.mtimeMs === 1000 && row.fileIdentity))
})

test('Lazy candidate loading keeps bounded bucket results and counts without constructing rejected rows', () => {
  const options = { topLimit: 3, largeLimit: 2, installerLimit: 2, reviewLimit: 2, minLargeBytes: 100 }
  const eager = createAdviceCollector(options), lazy = createAdviceCollector(options)
  const rows = [
    ['D:\\Downloads\\first-setup.exe', 20], ['D:\\Videos\\a.mp4', 300],
    ['C:\\Windows\\Installer\\shared.msi', 1000], ['D:\\Videos\\b.mp4', 400], ['C:\\Windows\\System32\\kernel.sys', 900],
    ...Array.from({ length: 1000 }, (_, index) => ['D:\\Videos\\small-' + index + '.mp4', index % 2 ? 101 : 1])
  ]
  let current, loaded = 0
  const load = () => { loaded++; return current }
  for (let index = 0; index < rows.length; index++) {
    const [target, size] = rows[index], stat = { size, mtimeMs: 12345, ctimeMs: 12346, dev: 1n, ino: BigInt(index + 1) }
    eager.record(target, stat)
    current = { target, stat }
    lazy.recordLazy(path.basename(target), size, load)
  }
  assert.equal(loaded, 5)
  assert.deepEqual(lazy.values(), eager.values()); assert.deepEqual(lazy.largestFiles(), eager.largestFiles()); assert.deepEqual(lazy.stats(), eager.stats())
  assert.equal(lazy.stats().observedFiles, 1005); assert.equal(lazy.stats().largeMatches, 504)
  assert.deepEqual(lazy.largestFiles().map(row => row.name), ['shared.msi', 'kernel.sys', 'b.mp4'])
  assert.ok(lazy.values().some(row => row.name === 'first-setup.exe'))
  assert.ok(lazy.values().every(row => row.fileIdentity && row.mtimeMs === 12345))
})

test('Disabled candidate buckets still observe every file without invoking a lazy loader', () => {
  const collector = createAdviceCollector({ topLimit: 0, largeLimit: 0, installerLimit: 0, reviewLimit: 0 })
  collector.recordLazy('setup.exe', 1024 ** 3, () => { throw Error('No candidate can be retained') })
  assert.equal(collector.stats().observedFiles, 1); assert.equal(collector.stats().largeMatches, 1); assert.equal(collector.stats().installerMatches, 1)
  assert.deepEqual(collector.values(), []); assert.deepEqual(collector.largestFiles(), [])
})
const candidate = (target, bytes = 500 * MB, mtimeMs = 1000) => ({
  id: target,
  name: path.win32.basename(target),
  path: target,
  bytes,
  mtimeMs,
  extension: path.win32.extname(target).toLowerCase()
})

test('Space advice keeps downloaded installers first, large files before apps, and system files blocked', () => {
  const advice = buildSpaceAdvice({
    drive: 'C:',
    candidates: [
      candidate('C:\\Users\\u\\Downloads\\Tool-setup.exe', 900 * MB),
      candidate('C:\\Users\\u\\Videos\\movie.mkv', 8 * 1024 * MB),
      candidate('C:\\Users\\u\\AppData\\Local\\Google\\Chrome\\User Data\\Default\\Cache\\big.bin', 2 * 1024 * MB),
      candidate('C:\\Windows\\Installer\\system.msi', 700 * MB),
      candidate('C:\\Program Files\\Editor\\resources.pak', 600 * MB)
    ],
    apps: [{
      id: 'editor', name: 'Editor', location: 'C:\\Program Files\\Editor\\Editor.exe',
      sizePath: 'C:\\Program Files\\Editor', bytes: 4 * 1024 * MB,
      purposeSummary: '用于编辑文件。'
    }]
  })
  const priority = advice.groups.find(group => group.key === 'priority').items
  const confirm = advice.groups.find(group => group.key === 'confirm').items
  const forbidden = advice.groups.find(group => group.key === 'forbidden').items
  assert.deepEqual(priority.map(item => item.name), ['Tool-setup.exe'])
  assert.equal(confirm[0].name, 'movie.mkv')
  assert.equal(confirm[1].name, 'Editor')
  assert.equal(advice.items.some(item => item.name === 'big.bin'), false)
  assert.equal(confirm.some(item => item.name === 'resources.pak'), false)
  assert.equal(forbidden.some(item => item.name === 'system.msi' && item.canTrash === false), true)
})

test('Advice collector retains installers below the large-file threshold and only the largest ordinary files', () => {
  const collector = createAdviceCollector({ largeLimit: 1, installerLimit: 2, minLargeBytes: 100 })
  collector.record('C:\\Downloads\\small-setup.exe', { size: 20, mtimeMs: 1 })
  collector.record('C:\\Data\\one.mp4', { size: 120, mtimeMs: 1 })
  collector.record('C:\\Data\\two.mp4', { size: 240, mtimeMs: 1 })
  const rows = collector.values()
  assert.equal(rows.some(item => item.name === 'small-setup.exe'), true)
  assert.equal(rows.some(item => item.name === 'two.mp4'), true)
  assert.equal(rows.some(item => item.name === 'one.mp4'), false)
})

test('Priority cleanup requires an old installer in a user download location', () => {
  const now = 30 * 24 * 60 * 60 * 1000
  const advice = buildSpaceAdvice({
    drive: 'C:',
    now,
    candidates: [
      candidate('C:\\Users\\u\\Downloads\\old-setup.exe', 80 * MB, now - 10 * 24 * 60 * 60 * 1000),
      candidate('C:\\Users\\u\\Downloads\\new-setup.exe', 80 * MB, now - 24 * 60 * 60 * 1000),
      candidate('C:\\Users\\u\\AppData\\Local\\Vendor\\update.exe', 80 * MB, now - 20 * 24 * 60 * 60 * 1000),
      candidate('C:\\Installers\\Tool.msi', 80 * MB, now - 20 * 24 * 60 * 60 * 1000)
    ]
  })
  const priority = advice.groups.find(group => group.key === 'priority').items
  const confirm = advice.groups.find(group => group.key === 'confirm').items
  assert.deepEqual(priority.map(item => item.name), ['old-setup.exe'])
  assert.deepEqual(new Set(confirm.map(item => item.name)), new Set(['new-setup.exe']))
  // 不在用户下载目录的安装包只提供说明：它们不属于任何可删除分组。
  // AppData 与自建目录存放的程序也不是 Windows 系统资源，因此归入“应用数据与待确认内容”。
  const reviewedItems = advice.groups.find(group => group.key === 'review').items
  assert.deepEqual(new Set(reviewedItems.map(item => item.name)), new Set(['update.exe', 'Tool.msi']))
  assert.equal(reviewedItems.every(item => item.canTrash === false && item.action === 'blocked'), true)
  assert.deepEqual(advice.groups.find(group => group.key === 'forbidden').items, [])
  assert.equal(confirm.every(item => item.action === 'trash-after-confirm'), true)
})

test('Advice deletion rechecks file identity before allowing the Recycle Bin action', async t => {
  const root = await fsp.mkdtemp(path.join(os.tmpdir(), 'trashvoid-advice-'))
  t.after(() => fsp.rm(root, { recursive: true, force: true }))
  const target = path.join(root, 'old-setup.msi')
  await fsp.writeFile(target, Buffer.alloc(19))
  const stat = await fsp.stat(target)
  const item = { path: target, bytes: stat.size, mtimeMs: stat.mtimeMs, canTrash: true, itemType: 'file' }
  assert.equal(await validateAdviceDeletion(item), target)
  await fsp.appendFile(target, 'changed')
  await assert.rejects(validateAdviceDeletion(item), /已经变化/)
})
