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
