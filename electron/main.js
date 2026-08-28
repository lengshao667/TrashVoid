  const { app, BrowserWindow, ipcMain, shell } = require('electron')
  const { randomUUID } = require('node:crypto')
  const { execFile } = require('node:child_process')
  const { promisify } = require('node:util')
  const path = require('path')
const { listDrives, scanDrive } = require('./scanner')
const { trashSafeItems, trashExplicitFiles } = require('./cleanup-engine')
const {
  findLargeFiles,
  findDuplicates,
  getReportData,
  listInstalledApps,
  findLeftovers,
  getRecycleBinInfo,
  emptyRecycleBin,
  listMemoryProcesses
} = require('./advanced-tools')
const { readConfig, saveSchedule } = require('./schedule-manager')

const activeScans = new Map()
const scanManifests = new Map()
  const duplicateManifests = new Map()
  const leftoverManifests = new Map()
  const execFileAsync = promisify(execFile)
  let mainWindow = null

  function encodePowerShell(script) {
    return Buffer.from(script, 'utf16le').toString('base64')
  }

  function powerShellLiteral(value) {
    return `'${String(value).replace(/'/g, "''")}'`
  }

  async function recycleWithWindowsFallback(targetPath) {
    if (process.platform !== 'win32') throw new Error('Windows recycle fallback is unavailable')

    const target = powerShellLiteral(targetPath)
    const script = `
      $ErrorActionPreference = 'Stop'
      Add-Type -AssemblyName Microsoft.VisualBasic
      $target = ${target}
      if (Test-Path -LiteralPath $target -PathType Container) {
        [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteDirectory(
          $target,
          [Microsoft.VisualBasic.FileIO.UIOption]::OnlyErrorDialogs,
          [Microsoft.VisualBasic.FileIO.RecycleOption]::SendToRecycleBin
        )
      } else {
        [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteFile(
          $target,
          [Microsoft.VisualBasic.FileIO.UIOption]::OnlyErrorDialogs,
          [Microsoft.VisualBasic.FileIO.RecycleOption]::SendToRecycleBin
        )
      }
    `

    const powershellPath = process.env.SystemRoot
      ? path.join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
      : 'powershell.exe'

    await execFileAsync(powershellPath, [
      '-NoLogo',
      '-NoProfile',
      '-NonInteractive',
      '-STA',
      '-ExecutionPolicy',
      'Bypass',
      '-EncodedCommand',
      encodePowerShell(script)
    ], { windowsHide: true, timeout: 30000 })
  }

  async function trashItem(targetPath) {
    if (process.platform === 'win32') {
      try {
        await recycleWithWindowsFallback(targetPath)
        return
      } catch (fallbackError) {
        try {
          await shell.trashItem(targetPath)
          return
        } catch (primaryError) {
          primaryError.cause = fallbackError
          throw primaryError
        }
      }
    }

    try {
      await shell.trashItem(targetPath)
      return
    } catch (primaryError) {
      try {
        await recycleWithWindowsFallback(targetPath)
      } catch (fallbackError) {
        fallbackError.cause = primaryError
        throw fallbackError
      }
    }
  }

ipcMain.handle('trashvoid:list-drives', () => listDrives())
ipcMain.handle('trashvoid:find-large-files', (_event, drive) => findLargeFiles(drive))
ipcMain.handle('trashvoid:find-duplicates', async (_event, drive) => {
  const result = await findDuplicates(drive)
  const token = randomUUID()
  duplicateManifests.set(token, { expiresAt: Date.now() + 30 * 60 * 1000, groups: result.groups })
  return { ...result, token }
})
ipcMain.handle('trashvoid:get-report-data', (_event, drive) => getReportData(drive))
ipcMain.handle('trashvoid:list-installed-apps', () => listInstalledApps())
ipcMain.handle('trashvoid:get-recycle-bin-info', () => getRecycleBinInfo())
ipcMain.handle('trashvoid:empty-recycle-bin', () => emptyRecycleBin())
ipcMain.handle('trashvoid:list-memory-processes', () => listMemoryProcesses())
ipcMain.handle('trashvoid:open-task-manager', () => {
  const child = execFile('taskmgr.exe', [], { detached: true, windowsHide: false })
  child.unref()
  return true
})
ipcMain.handle('trashvoid:find-leftovers', async () => {
  const items = await findLeftovers()
  const token = randomUUID()
  leftoverManifests.set(token, { expiresAt: Date.now() + 30 * 60 * 1000, items })
  return { items, token }
})
ipcMain.handle('trashvoid:trash-duplicates', async (_event, { token, groupId }) => {
  const manifest = duplicateManifests.get(token)
  if (!manifest || manifest.expiresAt < Date.now()) return { results: [], count: 0, bytes: 0, status: 'expired' }
  const group = manifest.groups.find((item) => item.id === groupId)
  if (!group || !Array.isArray(group.files) || group.files.length < 2) return { results: [], count: 0, bytes: 0, status: 'invalid' }
    return trashExplicitFiles(group.files.slice(1), trashItem)
})
ipcMain.handle('trashvoid:trash-leftover', async (_event, { token, itemId }) => {
  const manifest = leftoverManifests.get(token)
  if (!manifest || manifest.expiresAt < Date.now()) return { results: [], count: 0, bytes: 0, status: 'expired' }
  const item = manifest.items.find((candidate) => candidate.id === itemId)
  if (!item || item.risk !== 'caution') return { results: [], count: 0, bytes: 0, status: 'invalid' }
    return trashExplicitFiles([item.path], trashItem)
})
ipcMain.handle('trashvoid:get-schedule', () => readConfig(app.getPath('userData')))
ipcMain.handle('trashvoid:set-schedule', (_event, config) => saveSchedule({
  userDataPath: app.getPath('userData'),
  appPath: app.getAppPath(),
  config
}))
ipcMain.handle('trashvoid:open-path', (_event, targetPath) => shell.openPath(targetPath))
ipcMain.handle('trashvoid:show-item-in-folder', (_event, targetPath) => {
  if (typeof targetPath !== 'string' || !path.isAbsolute(targetPath)) return false
  shell.showItemInFolder(targetPath)
  return true
})
ipcMain.handle('trashvoid:open-uninstall-settings', () => shell.openExternal('ms-settings:appsfeatures'))
ipcMain.handle('trashvoid:scan-drive', async (_event, drive, scanId) => {
  const controller = new AbortController()
  if (scanId) activeScans.set(scanId, controller)

  try {
    const result = await scanDrive(drive, { signal: controller.signal })
    const scanToken = randomUUID()
    scanManifests.set(scanToken, {
      expiresAt: Date.now() + 30 * 60 * 1000,
      items: result.cleanupGroups.flatMap((group) => group.items)
    })
    return { ...result, scanToken }
  } finally {
    if (scanId) activeScans.delete(scanId)
  }
})
ipcMain.handle('trashvoid:cleanup', async (_event, { scanToken, itemIds }) => {
  const manifest = scanManifests.get(scanToken)
  if (!manifest || manifest.expiresAt < Date.now()) {
    scanManifests.delete(scanToken)
    return { results: [], count: 0, bytes: 0, status: 'expired' }
  }

  const requestedIds = new Set(Array.isArray(itemIds) ? itemIds : [])
  const items = manifest.items.filter((item) => requestedIds.has(item.id))
  try {
    const result = await trashSafeItems(items, trashItem)
    return {
      count: Number(result.count) || 0,
      bytes: Number(result.bytes) || 0,
      failed: Number(result.failed) || 0,
      status: typeof result.status === 'string' ? result.status : 'done'
    }
  } catch (error) {
    return {
      count: 0,
      bytes: 0,
      failed: items.length || 1,
      status: 'error'
    }
  }
})
ipcMain.handle('trashvoid:cancel-scan', (_event, scanId) => {
  const controller = activeScans.get(scanId)
  if (!controller) return false
  controller.abort()
  return true
})

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1180,
    height: 780,
    minWidth: 960,
    minHeight: 640,
    backgroundColor: '#060d1d',
    title: 'TrashVoid',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false
    }
  })

  if (!app.isPackaged) {
    const devUrl = process.env.VITE_DEV_SERVER_URL || 'http://127.0.0.1:5173'
    mainWindow.loadURL(devUrl)
  } else {
    mainWindow.loadFile(path.join(__dirname, '../dist/index.html'))
  }

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    shell.openExternal(url)
    return { action: 'deny' }
  })

  mainWindow.on('closed', () => {
    mainWindow = null
  })
}

app.whenReady().then(() => {
  if (process.argv.includes('--scheduled-clean')) {
    const driveArg = process.argv[process.argv.indexOf('--scheduled-clean') + 1] || 'C:'
    scanDrive(driveArg)
      .then((result) => result.cleanupGroups.find((group) => group.key === 'safe')?.items || [])
        .then((items) => trashSafeItems(items, trashItem))
      .finally(() => app.quit())
    return
  }

  createWindow()
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})
