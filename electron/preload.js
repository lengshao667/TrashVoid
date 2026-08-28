const { contextBridge, ipcRenderer, shell } = require('electron')

contextBridge.exposeInMainWorld('trashVoidAPI', {
  platform: process.platform,
  listDrives: () => ipcRenderer.invoke('trashvoid:list-drives'),
  findLargeFiles: (drive) => ipcRenderer.invoke('trashvoid:find-large-files', drive),
  findDuplicates: (drive) => ipcRenderer.invoke('trashvoid:find-duplicates', drive),
  trashDuplicates: (token, groupId) => ipcRenderer.invoke('trashvoid:trash-duplicates', { token, groupId }),
  getReportData: (drive) => ipcRenderer.invoke('trashvoid:get-report-data', drive),
  listInstalledApps: () => ipcRenderer.invoke('trashvoid:list-installed-apps'),
  getRecycleBinInfo: () => ipcRenderer.invoke('trashvoid:get-recycle-bin-info'),
  emptyRecycleBin: () => ipcRenderer.invoke('trashvoid:empty-recycle-bin'),
  listMemoryProcesses: () => ipcRenderer.invoke('trashvoid:list-memory-processes'),
  openTaskManager: () => ipcRenderer.invoke('trashvoid:open-task-manager'),
  findLeftovers: () => ipcRenderer.invoke('trashvoid:find-leftovers'),
  trashLeftover: (token, itemId) => ipcRenderer.invoke('trashvoid:trash-leftover', { token, itemId }),
  getSchedule: () => ipcRenderer.invoke('trashvoid:get-schedule'),
  setSchedule: (config) => ipcRenderer.invoke('trashvoid:set-schedule', config),
  openPath: (targetPath) => ipcRenderer.invoke('trashvoid:open-path', targetPath),
  showItemInFolder: (targetPath) => ipcRenderer.invoke('trashvoid:show-item-in-folder', targetPath),
  openUninstallSettings: () => ipcRenderer.invoke('trashvoid:open-uninstall-settings'),
  scanDrive: (drive, scanId) => ipcRenderer.invoke('trashvoid:scan-drive', drive, scanId),
  cancelScan: (scanId) => ipcRenderer.invoke('trashvoid:cancel-scan', scanId),
  cleanup: (scanToken, itemIds) => ipcRenderer.invoke('trashvoid:cleanup', { scanToken, itemIds }),
  openRecycleBin: () => shell.openPath('shell:RecycleBinFolder')
})
