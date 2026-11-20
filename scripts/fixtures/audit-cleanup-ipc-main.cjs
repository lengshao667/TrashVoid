// Isolated host for the audit-cleanup channel: real module, real preload, real
// filesystem, but everything lives inside the fixture folder and "trashing"
// moves files to a quarantine directory instead of the recycle bin.
const path = require('node:path')
const fsp = require('node:fs/promises')
const { app, BrowserWindow, ipcMain } = require('electron')

const userData = process.env.TV_IPC_TEST_USERDATA
const url = process.env.TV_IPC_TEST_URL
if (!userData || !url) throw Error('TV_IPC_TEST_USERDATA and TV_IPC_TEST_URL are required')
app.setPath('userData', userData)

app.whenReady().then(async () => {
  const cache = path.join(userData, 'fixture-cache')
  const whole = path.join(userData, 'fixture-whole')
  const quarantine = path.join(userData, 'quarantine')
  await fsp.mkdir(cache, { recursive: true })
  await fsp.mkdir(whole, { recursive: true })
  await fsp.mkdir(quarantine, { recursive: true })
  await fsp.writeFile(path.join(cache, 'one.tmp'), 'a'.repeat(10))
  await fsp.writeFile(path.join(cache, 'two.tmp'), 'b'.repeat(20))
  await fsp.writeFile(path.join(whole, 'nested.tmp'), 'c'.repeat(5))
  const candidates = [
    { id: 'cache', root: cache, ruleId: 'fixture.cache', ruleLabel: '缓存', type: 'cache', ruleRisk: 'safe', safeCleanup: true, cleanupOperation: 'delete-children' },
    { id: 'whole', root: whole, ruleId: 'fixture.whole', ruleLabel: '第二处缓存', type: 'cache', ruleRisk: 'safe', safeCleanup: true, cleanupOperation: 'delete-children' }
  ]
  const stored = await require('./audit-snapshot.cjs').fixtureSnapshot([
    { candidate: candidates[0], files: ['one.tmp', 'two.tmp'].map(name => path.join(cache, name)) },
    { candidate: candidates[1], files: [path.join(whole, 'nested.tmp')] }
  ])
  const { auditCleanup } = require(path.join(path.resolve(__dirname, '../..'), 'electron/audit-cleanup'))
  ipcMain.handle('trashvoid:audit-cleanup', async (_event, { ids, auditToken } = {}) => {
    if (auditToken !== stored.token) throw Error('审查结果已更新。')
    const result = await auditCleanup({
      ids,
      stored,
      candidates,
      listExclusions: async () => [{ path: path.join(cache, 'one.tmp') }],
      trashItem: async (target) => { await fsp.rename(target, path.join(quarantine, path.basename(target))) }
    })
    return { count: result.count, bytes: result.bytes, failed: result.failed, status: 'done' }
  })
  const window = new BrowserWindow({ show: true, width: 900, height: 600, webPreferences: { preload: path.resolve(__dirname, '../../electron/preload.js'), contextIsolation: true, nodeIntegration: false } })
  await window.loadURL(url)
})
