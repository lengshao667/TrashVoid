// Isolated Electron test host: real preload/IPC, fixture-only operations. Never load production main.js.
const { app, BrowserWindow, ipcMain } = require('electron')
const path = require('node:path')
const assert = require('node:assert/strict')
const { createApplicationUninstaller } = require('../../electron/application-uninstaller')
if (!process.env.TV_IPC_TEST_USERDATA || !process.env.TV_IPC_TEST_URL) throw Error('Explicit isolated test configuration required')
app.setPath('userData', process.env.TV_IPC_TEST_USERDATA)
app.disableHardwareAcceleration()
const record = { id: 'fixture-app', name: '傲软投屏 V1.8.31', version: '1.8.31', publisher: 'Example', location: 'C:\\FixtureOnly\\ApowerMirror',
  executablePath: 'C:\\FixtureOnly\\ApowerMirror\\app.exe', registryKey: 'HKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\FixtureOnly',
  uninstallAvailable: true, uninstallCommand: '"C:\\FixtureOnly\\ApowerMirror\\uninstall.exe"' }
const visible = { ...record, identityVerified: true, source: 'installed-registry', identitySourceLabel: 'Windows 安装登记', bytes: 235 * 1024 ** 2, sizeScope: 'registry-estimate' }
let records = [record], launches = 0, selected = null, cleaned = 0, restored = 0, largeDeleted = 0, missingEntry = false
const preparedReferences = []
const service = createApplicationUninstaller({ listRegisteredApps: async () => records, listWindowsAppxApps: async () => [], inspectExecutable: async () => null, planOptions: { exists: async () => !missingEntry },
  launch: async () => { launches++; records = []; return { exitCode: 0 } }, inspectResidue: async () => ({ token: 'residue-test', name: record.name, items: [
    { id: 'file-test', name: 'engine.dll', target: record.location + '\\engine.dll', kind: 'file', selectable: true, bytes: 100, reason: '测试文件，不涉及真实清理。' }
  ], warnings: [] })
})
const drive = { letter: 'C:', usedGb: 150, totalGb: 256, usedBytes: 150 * 1024 ** 3, freeBytes: 106 * 1024 ** 3 }
const handle = (name, fn) => ipcMain.handle('trashvoid:' + name, fn)
handle('list-drives', () => [drive]); handle('load-scan-cache', () => null)
// This host has a virtual fixture catalog, not a real filesystem scan. Explicitly
// finish its synthetic startup scan so the production modal releases the UI.
handle('unified-scan', () => ({ root: 'C:\\', files: 0, directories: 1, unreadable: 0, permissions: 0, partial: false, enumerationComplete: true, generation: 'uninstall-ipc-fixture' }))
handle('scan-drive', () => ({ drive, categories: [], cleanupGroups: [], partial: false, scanToken: 'uninstall-empty-fixture' }))
handle('get-schedule', () => ({ enabled: false })); handle('get-schedule-history', () => ({ runs: [] }))
handle('ai-settings', () => ({ enabled: false }))
handle('list-space-advice-kept', () => [])
handle('application-inventory', () => ({ items: records.length ? [visible] : [], phase: 'complete', warnings: [] }))
handle('application-details', () => ({ items: records.length ? [visible] : [], phase: 'complete', warnings: [] }))
handle('prepare-application-uninstall', (event, reference) => {
  assert.deepEqual(Object.keys(reference).sort(), reference.source === 'advice' ? ['id', 'source', 'token'] : ['id', 'source'])
  assert.equal(typeof reference.id, 'string')
  if (reference.source === 'advice') assert.equal(reference.token, 'advice-test')
  selected = reference; preparedReferences.push(reference)
  return service.prepare(record, event.sender.id)
})
handle('execute-application-uninstall', (event, token) => service.execute(token, event.sender.id))
handle('application-uninstall-status', (event, { id, recheck }) => service.status(id, event.sender.id, recheck))
handle('application-uninstall-remainder', (event, id) => service.remainder(id, event.sender.id))
handle('clean-uninstall-residue', (event, { token, ids }) => {
  assert.equal(token, 'residue-test'); assert.deepEqual(ids, ['file-test']); cleaned++
  event.sender.send('trashvoid:residue-progress', { token, completed: 1, total: 1 })
  return { backupId: 'backup-test', cleaned: 1, skipped: 0, results: [{ name: 'engine.dll', message: '模拟处理完成。' }] }
})
handle('uninstall-recovery-history', () => ({ records: cleaned ? [{ id: 'backup-test', name: record.name, createdAt: Date.now(), files: 1, registry: 0, pending: restored ? 0 : 1 }] : [], warnings: [] }))
handle('restore-uninstall-residue', (_event, id) => { assert.equal(id, 'backup-test'); restored++; return { restored: 1, skipped: 0, results: [{ name: 'engine.dll', status: 'restored' }] } })
handle('search-local', () => ({ items: [{ ...visible, id: 'search-test', kind: 'software', path: record.location }], checked: 1 }))
handle('cancel-search', () => true)
handle('cancel-advanced-scan', () => true)
handle('find-large-files', () => ({ token: 'large-fixture-token', scannedFiles: 2, partial: false, items: [
  { id: 'personal-video', name: '个人影片.mp4', path: 'D:\\Downloads\\个人影片.mp4', bytes: 2 * 1024 ** 3, plainSummary: '测试个人视频', canDelete: true },
  { id: 'system-image', name: 'system.img', path: 'C:\\Windows\\system.img', bytes: 3 * 1024 ** 3, plainSummary: '测试系统文件', canDelete: false }
] }))
handle('trash-large-file', (_event, { token, itemId }) => { assert.equal(token, 'large-fixture-token'); assert.equal(itemId, 'personal-video'); largeDeleted++; return { success: true } })
handle('scan-capacity', () => ({ drive, bytes: 100, files: 1, unreadable: 0, scannedAt: new Date().toISOString(), roots: [], issues: [], adviceToken: 'advice-test',
  advice: { groups: [{ key: 'confirm', title: '确认不用再删除', items: [{ ...visible, id: 'advice-item', itemType: 'app', summary: '测试应用', action: 'uninstall', path: record.location }] }] } }))
global.fixtureState = () => ({ launches, selected, preparedReferences, cleaned, restored, largeDeleted })
global.resetFixture = (missing = false) => { records = [record]; missingEntry = missing }
app.whenReady().then(async () => {
  const window = new BrowserWindow({ width: 1180, height: 780, show: false, webPreferences: { preload: path.resolve(__dirname, '../../electron/preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true } })
  window.webContents.on('preload-error', (_event, _file, error) => { console.error(error); app.exit(1) })
  await window.loadURL(process.env.TV_IPC_TEST_URL)
})
app.on('window-all-closed', () => app.quit())
