// Isolated Electron test host: real preload, real exclusion manager, fixture only
// paths. Never loads production main.js — it only re-registers the exclusion
// handlers so the renderer can exercise them through the real context bridge.
const { app, BrowserWindow, ipcMain } = require('electron')
const path = require('node:path')
const fs = require('node:fs/promises')
// With TV_IPC_TEST_ASAR the packaged archive is the source of truth, so the
// check runs against exactly the files that will ship.
const packagedRoot = process.env.TV_IPC_TEST_ASAR || path.resolve(__dirname, '../..')
const { listCleanupExclusions, addCleanupExclusions, removeCleanupExclusion } = require(path.join(packagedRoot, 'electron/exclusion-manager'))

if (!process.env.TV_IPC_TEST_USERDATA || !process.env.TV_IPC_TEST_URL) throw Error('Explicit isolated test configuration required')
app.setPath('userData', process.env.TV_IPC_TEST_USERDATA)
app.disableHardwareAcceleration()

const userData = () => app.getPath('userData')
const handle = (name, fn) => ipcMain.handle('trashvoid:' + name, fn)
const drive = { letter: 'C:', usedGb: 150, totalGb: 256, usedBytes: 150 * 1024 ** 3, freeBytes: 106 * 1024 ** 3 }
handle('list-drives', () => [drive])
handle('load-scan-cache', () => null)
handle('unified-scan', () => ({ root: 'C:\\', files: 0, directories: 1, unreadable: 0, permissions: 0, partial: false, enumerationComplete: true, generation: 'ignore-ipc-fixture' }))
handle('scan-drive', () => ({ drive, categories: [], cleanupGroups: [], partial: false, scanToken: 'ignore-empty-fixture' }))
handle('get-schedule', () => ({ enabled: false }))
handle('get-schedule-history', () => ({ runs: [] }))
handle('ai-settings', () => ({ enabled: false }))
handle('application-inventory', () => ({ items: [], phase: 'complete', warnings: [] }))
handle('list-cleanup-exclusions', () => listCleanupExclusions(userData()))
handle('add-cleanup-exclusions', (_event, targetPaths) => addCleanupExclusions(userData(), targetPaths))
handle('remove-cleanup-exclusion', (_event, targetPath) => removeCleanupExclusion(userData(), targetPath))

app.whenReady().then(async () => {
  const window = new BrowserWindow({ width: 900, height: 600, show: false,
    webPreferences: { preload: path.join(packagedRoot, 'electron/preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true } })
  window.webContents.on('preload-error', (_event, _file, error) => { console.error(error); app.exit(1) })
  await window.loadURL(process.env.TV_IPC_TEST_URL)
})
app.on('window-all-closed', () => app.quit())
