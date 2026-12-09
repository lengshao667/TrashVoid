if (process.argv.includes('--tv-read-index')) { require('./elevated-index-reader').runReaderProcess(); return }
if (process.argv.includes('--tv-mft-scan') || process.argv.includes('--tv-mft-job') || process.argv.includes('--tv-mft-job-default')) {
  require('./elevated-mft-scan').runScannerProcess().catch(() => {
    try { require('electron').app.exit(1) } catch { process.exit(1) }
  })
  return
}
  const { app, BrowserWindow, dialog, ipcMain: rawIpcMain, shell, Notification, Menu, nativeTheme, Tray } = require('electron')
  const { nativeImage } = require('electron')
  const { randomUUID } = require('node:crypto')
  const { execFile, spawn } = require('node:child_process')
  const { promisify } = require('node:util')
  const fs = require('node:fs/promises')
  // Sync helpers for the two places that cannot await (path probes, failure notes).
  const fsSync = require('node:fs')
  const path = require('path')
const { createPageTrust, guardedIpc, secureWindow, lockGuiInstance, assertTrustedSender, webUrl, localDesktopPath } = require('./desktop-security')
if (process.platform === 'win32' && app.isPackaged) app.setAppUserModelId('com.trashvoid.app')

// Electron 默认没有右键菜单：输入框右键粘不了、选中文字也复制不了。
app.on('web-contents-created', (_event, contents) => {
  contents.on('will-attach-webview', event => event.preventDefault())
  contents.on('context-menu', (menuEvent, params) => {
    const items = []
    if (params.isEditable) {
      items.push({ role: 'cut', label: '剪切' }, { role: 'copy', label: '复制' }, { role: 'paste', label: '粘贴' }, { type: 'separator' }, { role: 'selectAll', label: '全选' })
    } else if ((params.selectionText || '').trim()) {
      items.push({ role: 'copy', label: '复制' })
    }
    if (!items.length) return
    const window = BrowserWindow.fromWebContents(contents)
    Menu.buildFromTemplate(items).popup({ window: window || undefined })
  })
})
const { FILE_MUTATION_CHANNELS, createFileOperationGate } = require('./file-operation-lock')
const fileOperations = createFileOperationGate({ directory: () => app.getPath('userData') })
const backgroundDisposals = new Set()
let recordsMaintaining = false, lastRecordMaintenance = 0, lastRecordMaintenanceResult = null
function disposeInBackground(promise) {
  const task = Promise.resolve(promise).catch(() => {}).finally(() => backgroundDisposals.delete(task))
  backgroundDisposals.add(task)
}
const scheduleHistoryWrites = createFileOperationGate({ directory: () => app.getPath('userData'), filename: 'schedule-history.lock' })
const quitBarrier = require('./quit-barrier').createQuitBarrier({ busy: () => fileOperations.busy(), onBusy: notifyBusyClose,
  stop: stopReadonlyTasks, quit: () => app.quit(), onError: async error => {
    const response = await dialog.showMessageBox({ type: 'error', title: '退出尚未完成',
      message: '仍有检查未能正常结束，暂未退出。请重试退出，不会开始新的检查。', detail: error.message,
      buttons: ['重试退出', '稍后重试'], cancelId: 1 }).catch(() => ({ response: 1 }))
    if (response.response === 0) setImmediate(() => app.quit())
  } })
const { SCAN_CACHE_VERSION, createCacheContentVersion, isCurrentScanCache } = require('./cache-content-version')
const { refreshStorageRoots, storageRoots, storageContext } = require('./cloud-storage')
const { assertLocalStoragePath } = require('./file-storage-state')
const { recycleWithCheckedFallback } = require('./safe-recycle')
const { deletePermanently } = require('./permanent-delete')
const { createCleanupProgress } = require('./cleanup-progress')
const trustedPage = createPageTrust({ indexFile: path.join(__dirname, '../dist/index.html'),
  devUrl: process.env.VITE_DEV_SERVER_URL || 'http://127.0.0.1:5173', packaged: app.isPackaged })
const trustedIpcMain = guardedIpc(rawIpcMain, { window: () => mainWindow, trustedPage, beforeHandle: async channel => {
  if (quitBarrier.closing() && !channel.startsWith('trashvoid:cancel-')) throw Error('TV 正在结束检查并退出，不会开始新的操作。')
  if (channel.startsWith('trashvoid:cancel-')) return
  if (/^trashvoid:(?:open-reference|assistant-recognize|discover-ai-caches|cancel-ai-cache-discovery|discover-ai-leftovers|cancel-ai-leftovers|list-custom-cleanup-rules|prepare-cleanup)$/.test(channel)) return
  try { await refreshStorageRoots({ force: /^trashvoid:(?:trash-|audit-cleanup$|cleanup(?:-indexed)?$|clean-uninstall-residue)/.test(channel) }) }
  catch { throw new Error('暂时无法核对同步盘和网络盘位置，请稍后重试；不会处理文件。') }
} })
const ipcMain = { handle(channel, callback) {
  const guarded = (...args) => {
    if (recordsMaintaining && !channel.startsWith('trashvoid:cancel-') && channel !== 'trashvoid:scan-record-info') throw Error('正在整理过期记录，请稍后重试。')
    if (quitBarrier.closing() && !channel.startsWith('trashvoid:cancel-')) throw Error('TV 正在结束检查并退出，不会开始新的操作。')
    return callback(...args)
  }
  return trustedIpcMain.handle(channel, FILE_MUTATION_CHANNELS.has(channel)
    ? (event, ...args) => fileOperations.run(() => {
      assertTrustedSender(event, mainWindow, trustedPage)
      return guarded(event, ...args)
    }).finally(() => {
      if (channel === 'trashvoid:audit-cleanup' && !quitBarrier.closing()) {
        auditCache.read().then(result => { if (result?.stale) refreshAuditInBackground(result.drive) }).catch(() => {})
      }
    })
    : guarded)
},
  // One-way notifications still need the plain channel; harnesses that stub the
  // module without a full ipcMain keep working because the call is optional.
  on(channel, callback, options = {}) {
    if (typeof rawIpcMain?.on !== 'function') return
    rawIpcMain.on(channel, (event, ...args) => {
      // A reminder card is a second, trusted window of this app; its buttons must
      // reach the main process without being mistaken for an outside page.
      const extra = typeof options.senderWindow === 'function' ? options.senderWindow() : null
      const extraTrust = typeof options.trustedPage === 'function' ? options.trustedPage() : null
      const fromExtra = extra && !(extra.isDestroyed?.() ?? true) && extra.webContents === event.sender
      if (fromExtra) {
        if (typeof assertTrustedSender === 'function' && typeof extraTrust === 'function') assertTrustedSender(event, extra, extraTrust)
      } else if (typeof assertTrustedSender === 'function') {
        assertTrustedSender(event, mainWindow, trustedPage)
      }
      return callback(event, ...args)
    })
  } }
const { listDrivesAsync: listDrives, readDriveStatsAsync, scanDrive } = require('./scanner')
const { createScopedRuntime } = require('./scoped-runtime')
const { configureUnifiedRuntime, waitForTask } = require('./unified-runtime')
const { selectedScanRoot } = require('./scoped-index-scan')
const unifiedStates = new Map()
const indexedCleanupPlans = new Map(), indexedCleanupResults = new Map()
const unifiedIndex = createScopedRuntime({ directory: () => path.join(app.getPath('userData'), 'scoped-records'), legacyDirectory: () => path.join(app.getPath('userData'), 'scan-records'), storageRoots,
  readerProfileDirectory: () => path.join(app.getPath('userData'), 'reader-profiles'),
  derivedCacheDirectory: () => path.join(app.getPath('userData'), 'derived-cache'),
  onBackgroundError: () => { if (mainWindow && !mainWindow.webContents.isDestroyed()) mainWindow.webContents.send('trashvoid:cleanup-record-error') },
  onProgress: value => {
    unifiedStates.set(value.root, value)
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('trashvoid:unified-scan-progress', value)
    for (const session of capacityScans.values()) if (!session.handle && session.root === value.root && mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('trashvoid:capacity-progress', { ...value, scanId: session.scanId })
  } })
configureUnifiedRuntime(unifiedIndex)
ipcMain.handle('trashvoid:unified-scan', () => {
  throw Error('全盘文件同步已停用。请在对应功能中选择范围后开始扫描。旧记录已保留。')
})
ipcMain.handle('trashvoid:cancel-unified-scan', (_event, drive) => unifiedIndex.cancel(`${require('./scanner').normalizeDriveLetter(drive)}\\`))
ipcMain.handle('trashvoid:cancel-scoped-task', (_event, id) => {
  if (typeof id !== 'string' || !/^[a-f0-9-]{36}$/.test(id)) throw Error('本次任务标记无效。')
  return unifiedIndex.cancelTask(id)
})
ipcMain.handle('trashvoid:cancel-scan-and-quit', (_event, drive) => {
  if (fileOperations.busy()) throw Error('请先完成当前清理、恢复或卸载，再退出 TV。')
  unifiedIndex.cancel(`${require('./scanner').normalizeDriveLetter(drive)}\\`)
  app.quit()
})
const { loadScanSettings, saveScanSettings } = require('./scan-settings')
const { PERMISSION_SKIP_REASON } = require('./cleanup-skips')
const { setElevationPreference, elevationState } = require('./unified-index')
const elevatedMft = require('./elevated-mft-scan')
const fastScanSettings = async () => {
  const settings = await loadScanSettings(app.getPath('userData'))
  const available = process.platform === 'win32' && process.arch === 'x64' && app.isPackaged
  return { ...settings, available, installed: available ? await elevatedMft.helperRegistered(true) : false, elevation: elevationState() }
}
const startupManager = require('./startup-items').createStartupManager()
ipcMain.handle('trashvoid:list-startup-items', () => startupManager.list())
ipcMain.handle('trashvoid:toggle-startup-item', (_event, { id, enabled } = {}) => startupManager.toggle(id, enabled))
ipcMain.handle('trashvoid:open-windows-startup-settings', async () => {
  if (process.platform === 'win32') await shell.openExternal('ms-settings:startupapps')
  return { opened: true }
})
ipcMain.handle('trashvoid:scan-settings', fastScanSettings)
ipcMain.handle('trashvoid:enable-fast-scan', async () => {
  if (process.platform !== 'win32' || process.arch !== 'x64') throw Error('当前系统暂不支持极速扫描。')
  await elevatedMft.registerHelper({ executable: process.execPath, jobFile: elevatedMft.defaultJobFile(app.getPath('userData')) })
  const settings = await saveScanSettings(app.getPath('userData'), { elevated: true })
  setElevationPreference(settings.elevated)
  return fastScanSettings()
})
ipcMain.handle('trashvoid:disable-fast-scan', async () => {
  await elevatedMft.removeHelper()
  const settings = await saveScanSettings(app.getPath('userData'), { elevated: false })
  setElevationPreference(settings.elevated)
  return fastScanSettings()
})
ipcMain.handle('trashvoid:set-scan-settings', async (_event, input = {}) => {
  const patch = {}
  if (input.elevated !== undefined) patch.elevated = input.elevated
  const settings = await saveScanSettings(app.getPath('userData'), patch)
  setElevationPreference(settings.elevated)
  return fastScanSettings()
})
const recordMaintenance = require('./record-maintenance')
function recordsBusy() { return unifiedIndex.busy() || Boolean(monitorForegroundTasks || activeScans.size || capacityScans.size || advancedScans.size || diskMonitor?.busy()) }
function protectedRecords() { return [...unifiedIndex.protectedRecords(), ...diskMonitor?.protectedRecords() || []] }
async function maintainRecords() {
  if (recordsBusy()) throw Error('请先等待当前检查结束，再整理记录。')
  recordsMaintaining = true
  try {
    lastRecordMaintenanceResult = await recordMaintenance.maintainRecords(app.getPath('userData'), {
      protectedPaths: protectedRecords(), busy: recordsBusy,
      recycle: async target => {
        fileOperations.assertHeld()
        if (!await require('./delete-permission').canDeleteWithoutPrompt(target)) throw Error('当前账户无法整理该记录，已保留。')
        await shell.trashItem(target)
      }
    })
    lastRecordMaintenance = Date.now()
    return lastRecordMaintenanceResult
  } finally { recordsMaintaining = false }
}
function autoMaintainRecords() {
  if (!app.isPackaged || !guiInitialized || quitBarrier.closing() || recordsMaintaining || recordsBusy() || fileOperations.busy() || Date.now() - lastRecordMaintenance < 86400000) return
  fileOperations.run(maintainRecords).catch(error => { lastRecordMaintenance = Date.now(); lastRecordMaintenanceResult = { warnings: [error.message], recycledBytes: 0, recycledCount: 0 } })
}
ipcMain.handle('trashvoid:maintain-records', maintainRecords)
ipcMain.handle('trashvoid:scan-record-info', async () => {
  const [info, plan] = await Promise.all([unifiedIndex.info(), recordMaintenance.inspectRecords(app.getPath('userData'), { protectedPaths: protectedRecords() })])
  const groups = new Map()
  for (const record of plan.records) {
    if (!groups.has(record.category)) groups.set(record.category, { label: record.category, bytes: 0, expiredBytes: 0 })
    const group = groups.get(record.category); group.bytes += record.bytes; if (record.eligible) group.expiredBytes += record.bytes
  }
  return { ...info, busy: recordsBusy() || recordsMaintaining, recordBytes: plan.records.reduce((sum, record) => sum + record.bytes, 0), recordGroups: [...groups.values()], retentionDays: plan.retentionDays,
    recordWarnings: plan.warnings, lastMaintenance: lastRecordMaintenanceResult }
})
ipcMain.handle('trashvoid:unified-permission-plan', () => {
  throw Error('旧全盘记录不再补扫，请先开始一项明确范围的扫描。')
})
ipcMain.handle('trashvoid:retry-unified-permissions', () => {
  throw Error('旧全盘补扫授权已失效，不会启动管理员扫描。')
})
ipcMain.handle('trashvoid:skip-unified-permissions', () => ({ skipped: true, retired: true }))
ipcMain.handle('trashvoid:scoped-permission-plan', (_event, input) => unifiedIndex.permissionPlan(input))
ipcMain.handle('trashvoid:retry-scoped-permissions', async (_event, input) => {
  if (fileOperations.busy()) throw Error('请先完成当前清理、恢复或卸载，再开始补扫。')
  const result = await fileOperations.run(() => unifiedIndex.retryPermissions(input, (request, options) =>
    require('./elevated-index-reader').requestElevatedRead(request, { ...options, executable: process.execPath, appPath: app.getAppPath(), development: Boolean(process.defaultApp), profileBase: path.join(app.getPath('userData'), 'reader-profiles') })))
  if (result.repaired) await invalidateFileState()
  return result
})
const spaceAlert = require('./space-alert')
const { createSpaceAlertWindow } = require('./space-alert-window')

// The reminder points at cleanup only; it never touches files. It runs on start
// and then every half hour, so a shrinking disk is noticed without polling.
let spaceAlertTimer = null
let spaceAlertDismissedAt = 0
let spaceAlertCard = null
let reminderTray = null
let cleaningPageOnOpen = false
function spaceAlertPage() {
  const file = path.join(app.getAppPath(), 'dist', 'space-alert.html')
  return fsSync.existsSync(file) ? file : null
}
function spaceAlertTrust() {
  const page = spaceAlertPage()
  return page ? createPageTrust({ indexFile: page, packaged: true }) : () => false
}
function closeSpaceAlertCard() {
  if (spaceAlertCard && !spaceAlertCard.isDestroyed()) spaceAlertCard.close()
  spaceAlertCard = null
}
async function showSpaceAlertCard(status, { test = false } = {}) {
  const page = spaceAlertPage()
  if (!page) throw new Error('找不到 TrashVoid 空间提醒页面。')
  closeSpaceAlertCard()
  const freeGb = status.freeBytes / 1024 ** 3
  const drive = status.drive || status.settings.drive
  const thresholdGb = status.settings?.thresholdGb || 20
  const { window } = createSpaceAlertWindow({ appPath: app.getAppPath(), trustedPage: spaceAlertTrust() })
  spaceAlertCard = window
  window.on('closed', () => { if (spaceAlertCard === window) spaceAlertCard = null })
  try {
    await window.loadFile(page, { query: { drive, free: String(freeGb), threshold: String(thresholdGb), test: test ? '1' : '0' } })
  } catch (error) {
    if (!window.isDestroyed()) window.destroy()
    throw error
  }
  return true
}
function noteSpaceAlertProblem(error, label = 'card failed') {
  const line = `${new Date().toISOString()} ${label}: ${error && (error.stack || error.message || error)}
`
  try { fsSync.appendFileSync(path.join(app.getPath('userData'), 'space-alert.log'), line) } catch {}
}

async function checkSpaceAlert() {
  const status = await spaceAlert.spaceAlertStatus({ directory: app.getPath('userData') })
  if (!status.triggered) return status
  if (Date.now() - spaceAlertDismissedAt < 6 * 60 * 60 * 1000) return status
  try {
    if (await showSpaceAlertCard(status)) return status
  } catch (error) {
    // A card that cannot be drawn must not silence the reminder entirely, but the
    // reason has to survive somewhere: the packaged app has no console to read.
    noteSpaceAlertProblem(error)
  }
  if (!Notification.isSupported()) return status
  const freeGb = status.freeBytes / 1024 ** 3
  const drive = status.drive || status.settings.drive
  const notice = new Notification({
    title: 'TrashVoid · 磁盘空间不多了',
    body: `${drive} 只剩 ${(Math.floor(freeGb * 10) / 10).toFixed(1)} GB，打开 TrashVoid 清理缓存可以腾出空间。`,
    silent: false
  })
  notice.on('click', () => {
    openDailyFromReminder()
  })
  notice.on('close', () => { spaceAlertDismissedAt = Date.now() })
  notice.show()
  return status
}
ipcMain.on('trashvoid:space-alert-action', (_event, kind) => {
  spaceAlertDismissedAt = Date.now()
  closeSpaceAlertCard()
  if (kind !== 'clean') return
  openDailyFromReminder()
}, { senderWindow: () => spaceAlertCard, trustedPage: spaceAlertTrust })
ipcMain.handle('trashvoid:test-space-alert', async () => {
  const status = await spaceAlert.spaceAlertStatus({ directory: app.getPath('userData') })
  await showSpaceAlertCard(status, { test: true })
  return true
})
function startSpaceAlert(check = checkSpaceAlert) {
  clearInterval(spaceAlertTimer)
  setTimeout(() => check().catch(() => {}), 20000).unref?.()
  spaceAlertTimer = setInterval(() => check().catch(() => {}), 30 * 60 * 1000)
  spaceAlertTimer.unref?.()
}
ipcMain.handle('trashvoid:space-alert-settings', async () => spaceAlert.spaceAlertStatus({ directory: app.getPath('userData') }))
function startupAvailable() {
  return process.platform === 'win32' && app.isPackaged && path.basename(process.execPath).toLowerCase() === 'trashvoid.exe' &&
    trustedInstallation(process.execPath)
}
const startupContext = () => ({ available: startupAvailable(), executable: process.execPath })
ipcMain.handle('trashvoid:startup-settings', () => spaceAlert.loginStartupSettings(app, startupContext()))
ipcMain.handle('trashvoid:set-startup', (_event, enabled) => spaceAlert.loginStartupSettings(app, startupContext(), enabled))
ipcMain.handle('trashvoid:set-space-alert', async (_event, value = {}) => {
  const saved = await spaceAlert.saveAlertSettings(app.getPath('userData'), value)
  return spaceAlert.spaceAlertStatus({ directory: app.getPath('userData'), drivePath: saved.drive })
})

ipcMain.handle('trashvoid:clear-scan-records', async (_event, all) => {
  if (activeScans.size || capacityScans.size || advancedScans.size || monitorForegroundTasks || unifiedIndex.busy()) throw Error('请先停止扫描或分析，或等待它们结束。')
  indexedCleanupResults.clear()
  await invalidateFileState()
  await Promise.allSettled([...backgroundDisposals])
  const result = await unifiedIndex.clear()
  // Retired full-disk snapshots from the older layout live next to the current
  // records and were never removed by the button; deleting them is what frees
  // the space the settings page reports.
  const legacyRecords = path.join(app.getPath('userData'), 'scan-records')
  await fs.rm(legacyRecords, { recursive: true, force: true }).catch(error => { if (all === true) throw error })
  require('./search-fts-cache').stopAllFtsBuilds()
  const derivedCache = path.join(app.getPath('userData'), 'derived-cache')
  await fs.rm(derivedCache, { recursive: true, force: true }).catch(() => {})
  await clearScanCache()
  if (all === true) {
    await auditCache.clear()
    await scheduleHistoryWrites.run(() => fs.rm(path.join(app.getPath('userData'), 'schedule-history.json'), { force: true }))
  }
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('trashvoid:scan-records-cleared')
  return result
})
const { trashSafeItems, trashExplicitFiles } = require('./cleanup-engine')
const { trashDuplicateGroup } = require('./duplicate-cleaner')
const { inspectPlainPath, fileIdentity, sameIdentity, isIgnored, prepareIgnoredExclusions } = require('./file-operation-guard')
const {
  findLargeFiles,
  findDuplicates,
  getReportData,
  listInstalledApps,
  listRegisteredApps,
  listWindowsAppxApps,
  getRecycleBinSnapshot,
  deleteRecycleBinItems,
  captureRecycleBinState,
  findNewRecycleItems,
  restoreRecycleBinItems,
  restoreRecycleBundleEntry,
  isRecycleManifestValid,
} = require('./advanced-tools')
const { listUserSoftware, readWindowsArchitecture } = require('./software-catalog')
const { createApplicationInventory } = require('./application-inventory')
const { createInstalledSoftwareIndex } = require('./installed-software-index')
const { createApplicationIconEnricher } = require('./application-icons')
const { readWindowsShellIcons } = require('./windows-shell-icons')
const { createApplicationUninstaller, executePlan } = require('./application-uninstaller')
const { createUninstallResidueManager } = require('./uninstall-residue-manager')
const { createRecoveryStore } = require('./residue-recovery-store')
const { createUninstallHistoryStore, publicHistory } = require('./uninstall-history')
const { findHistoricalLeftovers, historyInstalled } = require('./historical-leftovers')
const { createWindowsResidueAdapter } = require('./windows-residue')
const { createLargeFileManager, canOfferLargeDeletion } = require('./large-file-manager')
const { readConfig: readScheduleConfig, getScheduleStatus, getScheduleHistory, recordScheduleRun, saveSchedule, migrateAuditSchedule, trustedInstallation } = require('./schedule-manager')
const { runScheduledAudit } = require('./scheduled-cleanup')
const { listRunningProcessNames, listRunningServiceNames } = require('./cleanup-rule-engine')
const { trashReviewedItems, deferCleanupIndexUpdate } = require('./cleanup-orchestrator')
const { withDiskSpaceChange } = require('./cleanup-space-change')
const { openWindowsStorageSettings } = require('./windows-storage-settings')
const {
  getRuleUpdateStatus,
  initializeRuleUpdates,
  inspectRulePackageFile,
  installRulePackage,
  rollbackRulePackage
} = require('./rule-update-manager')
const {
  listCleanupExclusions,
  addCleanupExclusion,
  addCleanupExclusions,
  removeCleanupExclusion,
  applyCleanupExclusions,
  filterCleanupItems
} = require('./exclusion-manager')

const activeScans = new Map()
const advancedScans = new Map()
let fileStateRevision = 0
const { createCapacitySession } = require('./capacity-session')
const { capacityLargeSnapshot } = require('./capacity-large-snapshot')
const { createFeedbackStore } = require('./explanation-feedback')
const capacityScans = new Map()
const capacityManifests = new Map()
const { createDiskMonitor } = require('./disk-monitor')
let diskMonitor
let guiInitialized = false, pendingWindowOpen = false, closingMainWindow = null
let monitorForegroundTasks = 0
function getDiskMonitor() {
  return diskMonitor ||= createDiskMonitor({ directory: () => app.getPath('userData'),
    validateDrive: async drive => { const disk = await readDriveStatsAsync(drive); await assertLocalStoragePath(`${disk.letter}\\`); return `${disk.letter}\\` },
    getStorageRoots: async () => { await refreshStorageRoots(); return storageRoots() },
    scanIndex: (input, options) => unifiedIndex.run({ label: '磁盘监管', owner: require('./unified-index-store').key(input.root), root: input.root, scopes: [input.root], signal: options.signal,
      onProgress: options.onProgress }, (_snapshot, taskSignal) => require('./indexed-monitor').scanIndexedMonitor(unifiedIndex, { ...input, ...options, signal: taskSignal })),
    isBusy: () => fileOperations.busy(),
    onChange: value => {
      if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('trashvoid:disk-monitor-changed', value)
    }
  })
}
function openDailyFromReminder() {
  cleaningPageOnOpen = true
  showMainWindow()
  const contents = mainWindow?.webContents
  if (contents && !contents.isLoadingMainFrame()) {
    cleaningPageOnOpen = false
    contents.send('trashvoid:show-daily')
  }
}
const trayComparisonDurations = [
  { label: '30 分钟后结束', minutes: 30 },
  { label: '2 小时后结束', minutes: 120 },
  { label: '24 小时后结束', minutes: 1440 }
]
let trayBooking = false
async function bookTrayComparison(minutes) {
  if (trayBooking || quitBarrier.closing()) return
  trayBooking = true
  let content, warning = false
  try {
    const { drive } = await spaceAlert.loadAlertSettings(app.getPath('userData'))
    if (quitBarrier.closing()) return
    const plan = await monitorComparisons.book({ drive, root: path.win32.resolve(drive + '/'),
      start: null, end: Date.now() + minutes * 60000 })
    if (plan.status === 'cancelled') return
    const end = new Date(plan.end).toLocaleString('zh-CN', { hour12: false })
    content = plan.status === 'started'
      ? `${drive} 起点已记录，${end} 检查终点。`
      : `${drive} 已预约，终点为 ${end}。${plan.message || '正在等待记录起点。'}`
  } catch (error) {
    warning = true
    content = error.message || '预约失败，请重试。'
  } finally {
    trayBooking = false
  }
  if (reminderTray && !reminderTray.isDestroyed() && !quitBarrier.closing()) {
    reminderTray.displayBalloon({ title: 'TrashVoid · 预约磁盘对比', content, iconType: warning ? 'warning' : 'info' })
  }
}
function createReminderTray() {
  const icon = path.join(process.resourcesPath, 'trashvoid-blackhole.ico')
  reminderTray = new Tray(icon)
  reminderTray.setToolTip('TrashVoid')
  reminderTray.on('right-click', () => showReminderTrayMenu().catch(noteSpaceAlertProblem))
  reminderTray.on('click', showMainWindow)
}
let loadingTrayMenu = false
async function showReminderTrayMenu() {
  if (loadingTrayMenu || quitBarrier.closing()) return
  loadingTrayMenu = true
  let drives
  try { drives = await listDrives() }
  finally { loadingTrayMenu = false }
  if (!reminderTray || reminderTray.isDestroyed() || quitBarrier.closing()) return
  const freeSpace = drives.map(drive => ({
    label: `${drive.letter} 剩余 ${(drive.freeBytes / 1024 ** 3).toFixed(1)} GB`,
    enabled: false
  }))
  reminderTray.popUpContextMenu(Menu.buildFromTemplate([
    { label: '打开 TrashVoid', click: showMainWindow },
    { label: '检查剩余空间', submenu: freeSpace.length ? freeSpace : [{ label: '暂时无法读取磁盘容量', enabled: false }] },
    { label: '预约磁盘对比', submenu: trayComparisonDurations.map(({ label, minutes }) => ({
      label, click: () => bookTrayComparison(minutes).catch(noteSpaceAlertProblem)
    })) },
    { label: '退出', click: () => app.quit() }
  ]))
}
function showMainWindow() {
  if (mainWindow && mainWindow === closingMainWindow) { pendingWindowOpen = true; return }
  if (!guiInitialized || !app.isReady()) { pendingWindowOpen = true; return }
  if (!mainWindow || mainWindow.isDestroyed()) createWindow()
  if (mainWindow.isMinimized()) mainWindow.restore()
  mainWindow.show(); mainWindow.focus()
}
const monitorComparisons = require('./monitor-comparisons').createMonitorComparisons({
  directory: () => app.getPath('userData'), monitor: getDiskMonitor, resolveRoot: selectedScanRoot,
  canSchedule: () => app.isPackaged && trustedInstallation(process.execPath)
})
const comparisonMode = input => input?.mode === 'auto' || input?.mode === 'manual'
ipcMain.handle('trashvoid:disk-monitor-report', (_event, input) =>
  comparisonMode(input) ? monitorComparisons.report(input) : getDiskMonitor().report(input))
ipcMain.handle('trashvoid:disk-monitor-details', (_event, input) =>
  comparisonMode(input) ? monitorComparisons.details(input) : getDiskMonitor().details(input))
ipcMain.handle('trashvoid:disk-monitor-configure', (_event, input) => getDiskMonitor().configure(input))
ipcMain.handle('trashvoid:disk-monitor-check', async (_event, input) => {
  const drive = require('./scanner').normalizeDriveLetter(input?.drive)
  if (input?.mode === 'manual') return monitorComparisons.manual(drive, input.root)
  const root = await selectedScanRoot(input?.root, drive)
  return getDiskMonitor().check(drive, root)
})
ipcMain.handle('trashvoid:disk-monitor-book', (_event, input) => monitorComparisons.book(input))
ipcMain.handle('trashvoid:cancel-monitor-appointment', (_event, drive) => monitorComparisons.cancel(drive))
ipcMain.handle('trashvoid:cancel-disk-monitor', (_event, drive) => getDiskMonitor().cancel(drive))
let feedbackStore
async function fileActionContext() {
  try {
    const [apps, exclusions] = await Promise.all([residueRegistry.registeredApps(), listCleanupExclusions(app.getPath('userData'))])
    return await require('./file-action-context').canonicalActionContext({ apps, exclusions })
  } catch { return { apps: null, exclusions: null } }
}
function getFeedbackStore() {
  return feedbackStore ||= createFeedbackStore(app.getPath('userData'))
}
function disposeCapacityManifest(token) {
  const manifest = capacityManifests.get(token)
  if (!manifest) return
  clearTimeout(manifest.timer); const stopped = manifest.handle.dispose(); capacityManifests.delete(token)
  return Promise.resolve(stopped).finally(() => manifest.release?.())
}
async function capacityResponse(event, result, disk, session) {
  if (capacityScans.get(event.sender.id) !== session || event.sender.isDestroyed()) throw new Error('统计已被新的操作替换。')
  if (session.controller.signal.aborted) { result.cancelled = true; result.partial = true }
  const wholeDrive = require('./unified-index-store').key(result.root) === require('./unified-index-store').key(`${disk.letter}\\`)
  const capacityToken = randomUUID()
  for (const [token, manifest] of capacityManifests) {
    if (manifest.ownerId === event.sender.id || manifest.expiresAt < Date.now()) disposeCapacityManifest(token)
  }
  capacityManifests.set(capacityToken, {
    ownerId: event.sender.id,
    expiresAt: Date.now() + 30 * 60 * 1000,
    handle: session.handle,
    release: session.release,
    drive: disk.letter,
    largeResult: capacityLargeSnapshot(result, disk.letter, { lazyRecognition: true }),
    timer: setTimeout(() => disposeCapacityManifest(capacityToken), 30 * 60 * 1000)
  })
  const { largeCandidates, candidateStats, ...publicResult } = result
  return {
    ...publicResult,
    drive: disk,
    wholeDrive,
    usedSpaceDifference: wholeDrive ? disk.usedBytes - result.bytes : null,
    capacityToken,
    treeCompacted: true
  }
}

ipcMain.handle('trashvoid:scan-capacity', async (event, { drive, root: selectedRoot, scanId, reuse }) => {
  const revision = fileStateRevision
  const root = await selectedScanRoot(selectedRoot, require('./scanner').normalizeDriveLetter(drive))
  if (revision !== fileStateRevision) throw Error('文件已变化，请重新统计。')
  const previous = capacityScans.get(event.sender.id)
  previous?.controller.abort(); await previous?.handle?.dispose()
  if (revision !== fileStateRevision) throw Error('文件已变化，请重新统计。')
  for (const [token, manifest] of capacityManifests) if (manifest.ownerId === event.sender.id) disposeCapacityManifest(token)
  const session = { controller: new AbortController(), scanId }
  let disk
  capacityScans.set(event.sender.id, session)
  try {
    session.root = root
    disk = await waitForTask(() => readDriveStatsAsync(drive), session.controller.signal)
    if (session.controller.signal.aborted) throw new Error('统计已停止。')
    const sendProgress = progress => {
      if (!event.sender.isDestroyed() && capacityScans.get(event.sender.id) === session) {
        event.sender.send('trashvoid:capacity-progress', { ...progress, scanId })
      }
    }
    return await unifiedIndex.run({ label: '空间统计', owner: event.sender.id, root, scopes: [root], reuse: reuse === true, signal: session.controller.signal, onProgress: sendProgress }, async (indexed, taskSignal) => {
      const release = unifiedIndex.retain(indexed)
      session.release = release
      try {
    session.handle = createCapacitySession(root, { signal: taskSignal, onProgress: sendProgress,
      workerData: { indexFilename: indexed.filename, cacheDir: unifiedIndex.derivedCacheDir(), installedSoftware: [], storageRoots: storageRoots() } })
    const result = await session.handle.result
    if (taskSignal.aborted || result.cancelled) {
      await session.handle.dispose()
      throw Object.assign(Error('本次范围统计已停止。'), { code: 'ABORT_ERR' })
    }
    const response = await capacityResponse(event, result, disk, session)
    session.keepSnapshot = true
    return response
    } catch (error) { await session.handle?.dispose(); throw error
    } finally { if (!session.keepSnapshot) release() }
    })
  } catch (error) {
    await session.handle?.dispose()
    if (session.controller.signal.aborted && session.root) {
      const latest = unifiedStates.get(session.root) || {}
      return { drive: disk || { letter: session.root.slice(0, 2) }, root: session.root, files: latest.files || 0, directories: latest.directories || 0, bytes: 0, unreadable: latest.unreadable || 0,
        linksSkipped: latest.linksSkipped || 0, duplicateLinks: 0, rootCount: 0, roots: [], issues: [], partial: true, cancelled: true,
        scannedAt: new Date().toISOString(), wholeDrive: false, usedSpaceDifference: null, stopReason: '本次范围统计已停止，后台读取已结束。没有生成可展开目录。' }
    }
    throw error
  } finally {
    if (capacityScans.get(event.sender.id) === session) capacityScans.delete(event.sender.id)
  }
})
ipcMain.handle('trashvoid:cancel-capacity', (event, scanId) => {
  const session = capacityScans.get(event.sender.id)
  if (session?.scanId === scanId) session.controller.abort()
})
ipcMain.handle('trashvoid:get-capacity-children', async (event, { token, targetPath, offset, limit }) => {
  const manifest = capacityManifests.get(token)
  if (!manifest || manifest.ownerId !== event.sender.id || manifest.expiresAt < Date.now()) {
    disposeCapacityManifest(token)
    throw new Error('容量统计已经过期，请重新完整统计')
  }
  if (typeof targetPath !== 'string' || !path.isAbsolute(targetPath)) throw new Error('目录位置无效')
  const page = await manifest.handle.getPage(targetPath, offset, limit)
  if (capacityManifests.get(token) !== manifest || manifest.expiresAt < Date.now()) throw new Error('容量统计已失效，请重新统计。')
  return { path: targetPath, ...page }
})
const { publicApplicationFeatures } = require('./ai-features')
function verifiedApplication(event, id) {
  const manifest = softwareManifests.get(event.sender.id)
  if (!manifest || manifest.expiresAt < Date.now()) throw new Error('应用身份已过期，请刷新应用列表。')
  const application = manifest.items.find(item => item.id === id && item.identityVerified === true)
  if (!application) throw new Error('只能分析已由 Windows 登记的应用，请刷新应用列表。')
  return application
}
ipcMain.handle('trashvoid:describe-application', (event, id) =>
  publicApplicationFeatures(verifiedApplication(event, id)))
ipcMain.handle('trashvoid:save-explanation-feedback', (_event, { snapshot, dimension, verdict }) =>
  getFeedbackStore().save(snapshot, dimension, verdict))
ipcMain.handle('trashvoid:explanation-feedback-summary', () => getFeedbackStore().summary())
ipcMain.handle('trashvoid:open-reference', (_event, target) => {
  const url = webUrl(target)
  if (!url || new URL(url).protocol !== 'https:') throw new Error('无效的来源链接')
  return shell.openExternal(url)
})
const { searchLocal, validateSearchDeletion, resolveSearchInput } = require('./local-search')
const searches = new Map()
const { createFileInspector } = require('./file-inspector')
const fileInspector = createFileInspector({
  trashItem: (target, expectedIdentity) => trashItem(target, { expectedIdentity }),
  listRegisteredApps: () => residueRegistry.registeredApps(),
  exclusions: () => listCleanupExclusions(app.getPath('userData')),
  prepareRecognition: ensureInstalledSoftwareIndex,
  recognize: require('./file-read-session').recognizeInWorker, storageRoots
})
const inspectionPickers = new Map()
const assistantRecognition = require('./assistant-recognition').createAssistantRecognition({
  sessionFile: () => path.join(app.getPath('userData'), 'assistant-sessions.json')
})
ipcMain.handle('trashvoid:assistant-recognize', (event, { requestId, target, providerId, customPort } = {}) =>
  assistantRecognition.recognize(event.sender.id, requestId, async () => {
    if (target?.kind === 'test') return { kind: 'test', pairingId: target.pairingId }
    if (target?.kind === 'category') return {
      kind: 'category', name: String(target.name || '').slice(0, 150), description: String(target.description || '').slice(0, 500)
    }
    if (target?.kind === 'application') {
      const application = verifiedApplication(event, target.id)
      return { kind: 'application', name: application.name, publisher: application.publisher, version: application.version }
    }
    if (target?.kind === 'inspection') {
      await refreshStorageRoots()
      const { path, name, kind, what } = fileInspector.inspectionSnapshot(target.id, event.sender.id)
      return { path, name, kind, localDescription: what }
    }
    throw new Error('请选择要识别的项目。')
  }, providerId, customPort))
ipcMain.handle('trashvoid:cancel-assistant-recognition', (event, requestId) => {
  if (typeof requestId === 'string') assistantRecognition.cancel(event.sender.id, requestId)
})
ipcMain.handle('trashvoid:pick-custom-assistant-port', (_event, preferred) => {
  const port = Number.isInteger(preferred) && preferred >= 1024 && preferred <= 65535 ? preferred : undefined
  return require('./custom-assistant').pickAvailableCustomPort(port)
})
const { loadCleanupRules, configureCustomCleanupRules, getCustomCleanupRules } = require('./cleanup-rule-engine')
const { readCustomCleanupRules, saveCustomCleanupRules, removeCustomCleanupRule } = require('./custom-cleanup-rules')
const { scanLocalCacheCandidates, buildCacheDiscoveryPrompt, parseAndValidateAiDiscoveryReply, extractJsonArray } = require('./ai-cache-discovery')
const { scanDiagnosticCandidates, diagnosticPromptLines, prioritizeDiagnostics } = require('./ai-junk-diagnostics')
const { scanProjectArtifacts } = require('./project-artifact-preview')
const aiDiscoveryScans = new Map()
const aiDiscoveryProposals = new Map()
ipcMain.handle('trashvoid:discover-ai-caches', async (event, { requestId, providerId = 'codex', customPort, projectOnly = false } = {}) => {
  if (typeof requestId !== 'string' || !/^[a-f0-9-]{36}$/i.test(requestId)) throw new Error('发现请求无效。')
  const ownerKey = `cache-discovery:${event.sender.id}`
  const prev = aiDiscoveryScans.get(ownerKey)
  if (prev) prev.abort()
  const controller = new AbortController()
  aiDiscoveryScans.set(ownerKey, controller)
  try {
    const existingRules = loadCleanupRules()
    let installedApps = []
    try { installedApps = require('./installed-software-index').installedSoftwareLocations() || [] } catch {}
    let project = null
    if (projectOnly === true) {
      const selection = await dialog.showOpenDialog(BrowserWindow.fromWebContents(event.sender), {
        title: '选择要检查的项目根目录', properties: ['openDirectory']
      })
      controller.signal.throwIfAborted()
      if (selection.canceled || selection.filePaths.length !== 1 || event.sender.isDestroyed()) return null
      project = await scanProjectArtifacts(selection.filePaths[0], {
        exclusions: await listCleanupExclusions(app.getPath('userData')), signal: controller.signal
      })
    }
    const candidates = project ? [] : await scanLocalCacheCandidates({
      existingRules,
      installedApps,
      signal: controller.signal
    })
    const localDiagnostics = project ? [] : await scanDiagnosticCandidates({
      installedApps,
      exclusions: await listCleanupExclusions(app.getPath('userData')),
      signal: controller.signal
    })
    const installerPreview = project ? null : await oldInstallerCleanup.preview(controller.signal).catch(() => ({ truncated: true, rows: [] }))
    controller.signal.throwIfAborted()
    const diagnostics = [...localDiagnostics, ...((project || installerPreview)?.rows || []).slice(0, 6).map((item, i) => ({ ...item, id: 'r' + (i + 1) }))]
    const partial = Boolean(project?.partial || installerPreview?.truncated)
    aiDiscoveryProposals.delete(event.sender.id)
    if (!candidates.length && !diagnostics.length) {
      return { candidatesScanned: 0, approved: [], rejected: [], projectOnly: Boolean(project), partial, savedCount: getCustomCleanupRules().length }
    }
    const prompt = buildCacheDiscoveryPrompt(candidates, diagnosticPromptLines(diagnostics))
    let approved = [], rejected = [], diagnosticRows = diagnostics, reviewWarning = ''
    try {
      const aiReply = await assistantRecognition.recognize(ownerKey, requestId,
        async () => ({ kind: 'cache-discovery', prompt }), providerId, customPort)
      controller.signal.throwIfAborted()
      const answer = extractJsonArray(aiReply?.text || '')
      if (!answer.ok) throw new Error('AI 返回的审查结果格式无法解析，请重试。')
      // Each pipeline receives only its own locally generated IDs.
      const diagnosticIds = new Set(diagnostics.map(item => item.id))
      const cacheVerdicts = answer.items.filter(item => !diagnosticIds.has(item?.id))
      const cacheReview = parseAndValidateAiDiscoveryReply(JSON.stringify(cacheVerdicts), candidates, existingRules)
      approved = cacheReview.approved
      rejected = cacheReview.rejected
      diagnosticRows = prioritizeDiagnostics(diagnostics, answer.items)
    } catch (error) {
      controller.signal.throwIfAborted()
      if (!diagnostics.length) throw error
      reviewWarning = 'AI 未完成审核，以下仅显示本地发现的只读候选。可检查助手连接后重试。'
    }
    aiDiscoveryProposals.set(event.sender.id, new Map(approved.map((item) => [item.ruleId, item.rule])))
    return {
      candidatesScanned: candidates.length,
      diagnostics: diagnosticRows,
      projectOnly: Boolean(project),
      partial,
      reviewWarning,
      approved: approved.map(({ rule, ...pub }) => pub),
      rejected,
      savedCount: getCustomCleanupRules().length
    }
  } finally {
    if (aiDiscoveryScans.get(ownerKey) === controller) aiDiscoveryScans.delete(ownerKey)
  }
})
ipcMain.handle('trashvoid:cancel-ai-cache-discovery', (event, requestId) => {
  const ownerKey = `cache-discovery:${event.sender.id}`
  const controller = aiDiscoveryScans.get(ownerKey)
  if (controller) controller.abort()
  if (typeof requestId === 'string') assistantRecognition.cancel(ownerKey, requestId)
})
ipcMain.handle('trashvoid:discover-ai-leftovers', async (event, { requestId, providerId = 'codex', customPort, drive } = {}) => {
  if (typeof requestId !== 'string' || !/^[a-f0-9-]{36}$/i.test(requestId)) throw new Error('识别请求无效。')
  const ownerKey = `leftover-discovery:${event.sender.id}`
  const prev = aiDiscoveryScans.get(ownerKey)
  if (prev) prev.abort()
  const controller = new AbortController()
  aiDiscoveryScans.set(ownerKey, controller)
  try {
    const { scanUnknownLeftoverCandidates, buildLeftoverDiscoveryPrompt, parseAiLeftoverReply } = require('./ai-leftovers')
    const [registered, packaged, exclusions, drivesList, history] = await Promise.all([
      residueRegistry.registeredApps(),
      listWindowsAppxApps(),
      listCleanupExclusions(app.getPath('userData')),
      listDrives().catch(() => []),
      uninstallHistory.list().catch(() => ({ records: [], warnings: [] }))
    ])
    controller.signal.throwIfAborted()
    const driveRoots = (drivesList || []).map(d => `${d.letter}\\`).filter(r => /^[a-z]:\\$/i.test(r))
    const primaryRoot = await selectedScanRoot(undefined, drive ? require('./scanner').normalizeDriveLetter(drive) : undefined).catch(() => 'C:\\')
    if (primaryRoot && !driveRoots.some(r => r.toLowerCase() === primaryRoot.toLowerCase())) driveRoots.unshift(primaryRoot)
    const { candidates, totalMatched, partial } = await scanUnknownLeftoverCandidates({
      registered: [...registered, ...packaged],
      tracked: history.records || [],
      exclusions,
      drives: driveRoots,
      signal: controller.signal
    })
    controller.signal.throwIfAborted()
    if (!candidates.length) {
      return { candidatesScanned: 0, totalMatched: 0, items: [], partial }
    }
    const prompt = buildLeftoverDiscoveryPrompt(candidates)
    const aiReply = await assistantRecognition.recognize(ownerKey, requestId,
      async () => ({ kind: 'leftover-discovery', prompt }), providerId, customPort)
    controller.signal.throwIfAborted()
    const items = parseAiLeftoverReply(aiReply?.text || '', candidates)
    return {
      candidatesScanned: candidates.length,
      totalMatched,
      items,
      partial
    }
  } finally {
    if (aiDiscoveryScans.get(ownerKey) === controller) aiDiscoveryScans.delete(ownerKey)
  }
})
ipcMain.handle('trashvoid:cancel-ai-leftovers', (event, requestId) => {
  const ownerKey = `leftover-discovery:${event.sender.id}`
  const controller = aiDiscoveryScans.get(ownerKey)
  if (controller) controller.abort()
  if (typeof requestId === 'string') assistantRecognition.cancel(ownerKey, requestId)
})
ipcMain.handle('trashvoid:list-custom-cleanup-rules', async () => {
  const rules = await readCustomCleanupRules(app.getPath('userData'), [])
  return rules.map((rule) => ({
    id: rule.id,
    label: rule.label,
    appName: rule.appName || rule.tested?.product || '',
    template: rule.target?.template || '',
    what: rule.what || '',
    result: rule.result || '',
    reviewedAt: rule.tested?.reviewedAt || ''
  }))
})
ipcMain.handle('trashvoid:save-custom-cleanup-rules', async (event, ruleIds = []) => {
  if (!Array.isArray(ruleIds) || ruleIds.length === 0) throw new Error('请先勾选要加入的缓存项。')
  const proposed = aiDiscoveryProposals.get(event.sender.id)
  if (!proposed) throw new Error('发现结果已过期，请重新扫描。')
  const pickedRules = ruleIds.map((id) => proposed.get(String(id))).filter(Boolean)
  if (!pickedRules.length) throw new Error('没有可加入的有效缓存规则。')
  const bundledOnly = loadCleanupRules().filter((r) => !String(r.id || '').startsWith('ai.'))
  const saved = await saveCustomCleanupRules(app.getPath('userData'), pickedRules, bundledOnly)
  configureCustomCleanupRules(saved.rules)
  aiDiscoveryProposals.delete(event.sender.id)
  await invalidateFileState()
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('trashvoid:files-changed')
  refreshAuditInBackground('C:')
  return {
    addedCount: saved.added.length,
    totalCount: saved.rules.length,
    rules: saved.rules.map((rule) => ({
      id: rule.id,
      label: rule.label,
      appName: rule.appName || rule.tested?.product || '',
      template: rule.target?.template || '',
      what: rule.what || '',
      result: rule.result || '',
      reviewedAt: rule.tested?.reviewedAt || ''
    }))
  }
})
ipcMain.handle('trashvoid:remove-custom-cleanup-rule', async (_event, ruleId) => {
  const id = String(ruleId || '').trim()
  if (!id.startsWith('ai.')) throw new Error('只能移除 AI 自定义缓存规则。')
  const bundledOnly = loadCleanupRules().filter((r) => !String(r.id || '').startsWith('ai.'))
  const next = await removeCustomCleanupRule(app.getPath('userData'), id, bundledOnly)
  configureCustomCleanupRules(next)
  await invalidateFileState()
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('trashvoid:files-changed')
  refreshAuditInBackground('C:')
  return next.map((rule) => ({
    id: rule.id,
    label: rule.label,
    appName: rule.appName || rule.tested?.product || '',
    template: rule.target?.template || '',
    what: rule.what || '',
    result: rule.result || '',
    reviewedAt: rule.tested?.reviewedAt || ''
  }))
})
ipcMain.handle('trashvoid:inspect-file', (event, input) => {
  assistantRecognition.cancel(event.sender.id)
  return fileInspector.inspect(typeof input === 'string' ? input : input?.target, event.sender.id, input?.requestId)
})
ipcMain.handle('trashvoid:cancel-inspection', (event, requestId) => {
  if (typeof requestId !== 'string') return false
  if (inspectionPickers.get(event.sender.id) === requestId) inspectionPickers.delete(event.sender.id)
  return fileInspector.cancelInspection(event.sender.id, requestId)
})
ipcMain.handle('trashvoid:measure-folder-size', async (event, id) => {
  const { sender } = event
  const cancel = () => fileInspector.cancelFolderSize(id, sender.id)
  sender.once('destroyed', cancel)
  monitorForegroundTasks++
  try {
    return await fileInspector.measureFolderSize(id, sender.id, progress => {
      if (!sender.isDestroyed()) sender.send('trashvoid:folder-size-progress', { id, ...progress })
      else cancel()
    })
  } finally { monitorForegroundTasks--; sender.removeListener('destroyed', cancel) }
})
ipcMain.handle('trashvoid:cancel-folder-size', (event, id) => fileInspector.cancelFolderSize(id, event.sender.id))
ipcMain.handle('trashvoid:select-scan-scope', async (_event, drive) => {
  const selection = await dialog.showOpenDialog(mainWindow, { title: '选择本次扫描的范围',
    defaultPath: `${require('./scanner').normalizeDriveLetter(drive)}\\`, properties: ['openDirectory'] })
  if (selection.canceled || selection.filePaths.length !== 1) return null
  return selectedScanRoot(selection.filePaths[0], require('./scanner').normalizeDriveLetter(drive))
})
ipcMain.handle('trashvoid:select-inspection-target', async (event, input) => {
  const folder = typeof input === 'boolean' ? input : input?.folder === true
  const requestId = input?.requestId || randomUUID(), ownerId = event.sender.id
  if (typeof requestId !== 'string' || !/^[a-z0-9-]{1,80}$/i.test(requestId)) throw Error('识别请求无效。')
  if (inspectionPickers.has(ownerId)) throw Error('请先关闭当前文件选择窗口。')
  inspectionPickers.set(ownerId, requestId)
  try {
    const selection = await dialog.showOpenDialog(mainWindow, {
      title: folder === true ? '选择要了解的文件夹' : '选择要了解的文件',
      properties: [folder === true ? 'openDirectory' : 'openFile']
    })
    if (selection.canceled || selection.filePaths.length !== 1 || event.sender.isDestroyed() || inspectionPickers.get(ownerId) !== requestId) return null
    assistantRecognition.cancel(ownerId)
    return await fileInspector.inspect(selection.filePaths[0], ownerId, requestId)
  } finally { if (inspectionPickers.get(ownerId) === requestId) inspectionPickers.delete(ownerId) }
})
ipcMain.handle('trashvoid:trash-inspected-file', async (event, id) => {
  const result = await fileInspector.trash(id, event.sender.id)
  await invalidateFileState()
  return result
})
ipcMain.handle('trashvoid:search-local', async (event, { query, drive, options = {} }) => {
  const revision = fileStateRevision
  const root = await selectedScanRoot(options.root, drive ? require('./scanner').normalizeDriveLetter(drive) : undefined)
  if (revision !== fileStateRevision) throw Error('文件已变化，请重新搜索。')
  const previous = searches.get(event.sender.id)
  previous?.controller.abort()
  if (previous?.dispose) disposeInBackground(Promise.resolve().then(() => previous.dispose()))
  const session = { token: randomUUID(), controller: new AbortController(), items: [], expires: Date.now() + 1800000 }
  searches.set(event.sender.id, session)
  const roots = [root]
  const { searchRoots: scopes } = await resolveSearchInput(roots, query)
  if (searches.get(event.sender.id) !== session || session.controller.signal.aborted) throw Error('搜索已被新的操作替换。')
  monitorForegroundTasks++
  const progress = value => {
    if (searches.get(event.sender.id) === session && !event.sender.isDestroyed()) event.sender.send('trashvoid:search-progress', value)
  }
  ensureInstalledSoftwareIndex().catch(() => {})
  const result = await unifiedIndex.run({ label: '搜索', owner: event.sender.id, root, scopes, signal: session.controller.signal, reuse: true,
    onProgress: value => progress({ ...value, checked: value.files || 0, found: 0, items: [] }) }, (_snapshot, taskSignal) =>
    searchLocal(roots, query, taskSignal, progress, options, { fileContext: fileActionContext }))
    .finally(() => { monitorForegroundTasks-- })
  if (searches.get(event.sender.id) !== session) { await result.dispose?.().catch(() => {}); throw Error('搜索已被新的操作替换。') }
  session.items = result.items; session.loadPage = result.loadPage; session.dispose = result.dispose
  session.expires = Date.now() + 1800000
  const { loadPage, dispose, ...publicResult } = result
  return { ...publicResult, sessionToken: session.token }
})
ipcMain.handle('trashvoid:search-page', async (event, { token, offset, ascending, kind } = {}) => {
  const session = searches.get(event.sender.id)
  if (!session || session.token !== token || session.expires < Date.now() || !session.loadPage) throw Error('搜索结果已过期，请重新查找。')
  if (!['all', 'file', 'software'].includes(kind)) throw Error('查询类型无效。')
  const result = await session.loadPage(Math.max(0, Number.isSafeInteger(offset) ? offset : 0), ascending === true, kind)
  if (searches.get(event.sender.id) !== session) throw Error('搜索结果已经变化。')
  session.items = result.items
  return result
})
ipcMain.handle('trashvoid:cancel-search', event => {
  const session = searches.get(event.sender.id)
  if (!session) return
  searches.delete(event.sender.id); session.controller.abort()
  if (session.dispose) disposeInBackground(Promise.resolve().then(() => session.dispose()))
})
ipcMain.handle('trashvoid:trash-search', async (event, id) => {
  const session = searches.get(event.sender.id)
  if (!session || session.expires < Date.now()) throw new Error('搜索结果已过期，请重新搜索')
  const item = session.items.find(item => item.id === id)
  const context = await fileActionContext()
  const checked = await validateSearchDeletion(item, context.exclusions, context.apps, { details: true })
  const target = checked.target
  fileOperations.assertHeld()
  await assertLocalStoragePath(target)
  await trashItem(target, { expectedIdentity: checked.fileIdentity })
  session.items = session.items.filter(item => item.id !== id)
  await invalidateFileState()
  return { success: true }
})
const scanManifests = new Map()
  const duplicateManifests = new Map()
  const recycleManifests = new Map()
  const restoreManifests = new Map()
  const pendingRuleUpdates = new Map()
  const softwareManifests = new Map()
  const execFileAsync = promisify(execFile)
  let mainWindow = null
  const scanCacheFilename = 'last-scan.json'
  const scanCacheVersion = SCAN_CACHE_VERSION
  const cacheContentVersion = createCacheContentVersion()
  const scanCacheQueue = require('./scan-cache-queue').createScanCacheQueue({ save: saveScanCache, clear: clearScanCacheNow })

  function getScanCachePath() {
    return path.join(app.getPath('userData'), scanCacheFilename)
  }

  async function saveScanCache(result) {
      if (result.indexedCleanup) { await clearScanCacheNow(); return }
      if (result.cleanupGroups.reduce((count, group) => count + group.items.length, 0) > 10000) {
        await clearScanCacheNow()
        return
      }
      const cachePath = getScanCachePath()
      await fs.mkdir(path.dirname(cachePath), { recursive: true })
      await fs.writeFile(cachePath, JSON.stringify({
        version: scanCacheVersion,
        contentVersion: await cacheContentVersion(),
        ruleSetVersion: getRuleUpdateStatus().version,
        savedAt: new Date().toISOString(),
        result
      }), 'utf8')
  }

  async function clearScanCacheNow() {
    try {
      await fs.unlink(getScanCachePath())
    } catch (error) {
      if (error.code !== 'ENOENT') throw error
    }
  }

  function clearScanCache() {
    return scanCacheQueue.invalidate()
  }

  function createScanToken(result) {
    const scanToken = randomUUID()
    scanManifests.set(scanToken, {
      expiresAt: Date.now() + 30 * 60 * 1000,
      items: result.cleanupGroups.flatMap((group) => group.items)
    })
    return scanToken
  }

  async function loadScanCache() {
    try {
      return await scanCacheQueue.read(async () => {
        const payload = JSON.parse(await fs.readFile(getScanCachePath(), 'utf8'))
        if (payload?.version !== scanCacheVersion || !isCurrentScanCache(payload, {
          ruleSetVersion: getRuleUpdateStatus().version, contentVersion: await cacheContentVersion()
        })) return null
        const result = payload?.result
        if (!result?.drive || !Array.isArray(result.categories) || !Array.isArray(result.cleanupGroups)) {
          return null
        }

        const filteredResult = applyCleanupExclusions(
          result,
          await listCleanupExclusions(app.getPath('userData'))
        )

        return { filteredResult, savedAt: payload.savedAt }
      }, value => value && ({
        ...value.filteredResult,
        scanToken: createScanToken(value.filteredResult),
        cached: true,
        cachedAt: value.savedAt || null
      }))
    } catch {
      return null
    }
  }

  function encodePowerShell(script) {
    return Buffer.from(script, 'utf16le').toString('base64')
  }

  // Windows' own delete dialog is what users see as a surprise administrator
  // prompt. Cleanup never hands the decision to Windows: when the shell cannot
  // move an item, the item stays and is reported as skipped.
  async function trashItem(targetPath, { updateIndex = true, expectedIdentity } = {}) {
    fileOperations.assertHeld()
    if (storageContext(targetPath)) throw new Error('同步盘或网络盘内容不能在这里直接清理，请在对应服务中处理。')
    await assertLocalStoragePath(targetPath)
    await recycleWithCheckedFallback(targetPath, target => shell.trashItem(target), () => {
      throw Object.assign(new Error('这个位置当前账户没有权限处理，已跳过。'), { code: 'EACCES', skipped: true })
    }, { expectedIdentity })
    if (updateIndex) {
      try { unifiedIndex.scheduleMissing([targetPath]) }
      catch {
        unifiedIndex.invalidate()
        if (mainWindow && !mainWindow.webContents.isDestroyed()) mainWindow.webContents.send('trashvoid:cleanup-record-error')
      }
    }
  }

ipcMain.handle('trashvoid:list-drives', () => listDrives())
ipcMain.handle('trashvoid:load-scan-cache', () => loadScanCache())
ipcMain.handle('trashvoid:list-cleanup-exclusions', () => listCleanupExclusions(app.getPath('userData')))
ipcMain.handle('trashvoid:add-cleanup-exclusion', async (_event, targetPath) => {
  const items = await addCleanupExclusion(app.getPath('userData'), targetPath)
  disposeInBackground(clearScanCache())
  return items
})
ipcMain.handle('trashvoid:add-cleanup-exclusions', async (_event, targetPaths) => {
  const items = await addCleanupExclusions(app.getPath('userData'), targetPaths)
  disposeInBackground(clearScanCache())
  return items
})
const { publicAudit } = require('./quick-audit')
const auditCache = require('./audit-cache').createAuditCache({ directory: () => app.getPath('userData'),
  exclusions: () => listCleanupExclusions(app.getPath('userData')),
  customRules: () => getCustomCleanupRules(),
  onChanged: result => { if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('trashvoid:audit-changed', result) } })
const auditDrive = value => require('./scanner').normalizeDriveLetter(value || 'C:')
function refreshAuditInBackground(drive) {
  if (quitBarrier.closing() || fileOperations.busy() || unifiedIndex.busy()) return
  auditCache.refresh(drive).catch(error => {
    if (mainWindow && !mainWindow.isDestroyed() && !quitBarrier.closing()) mainWindow.webContents.send('trashvoid:audit-changed', { drive, error: error.message })
  })
}
ipcMain.handle('trashvoid:quick-audit', async (_event, drive) => {
  if (fileOperations.busy()) throw Error('请先完成当前文件操作，再重新审查。')
  return publicAudit(await auditCache.refresh(auditDrive(drive)))
})
const dailyCleanupSignals = new Map()
function handleDailyCleanup(channel, run) {
  ipcMain.handle(channel, async (event, options) => {
    const sender = event.sender, owner = sender.id, state = { cancelled: false }
    const recycler = require('./batch-recycle').getSharedBatchRecycler()
    const recycleBatch = async items => {
      fileOperations.assertHeld()
      const outcomes = await recycler.recycle(items)
      if (!outcomes) throw Error('无法启动无提示回收，本次已保留文件。')
      return outcomes
    }
    const recycleOne = async (target, expectedIdentity) => {
      const stats = await fs.lstat(target, { bigint: true })
      if (!stats.isFile() || stats.isSymbolicLink() || expectedIdentity && !sameIdentity(stats, expectedIdentity)) {
        throw Object.assign(Error('文件已经变化，本次已保留。'), { code: 'ESTALE' })
      }
      const [status] = await recycleBatch([{ path: target, device: String(stats.dev), index: String(stats.ino),
        modifiedNs: String(stats.mtimeNs), changedNs: String(stats.ctimeNs), bytes: Number(stats.size) }])
      if (status === 'permission') throw Object.assign(Error(PERMISSION_SKIP_REASON), { code: 'EACCES' })
      if (status !== 'recycled') throw Error('Windows 没有确认文件已移入回收站。')
    }
    const recycleDirectory = async candidate => (await recycleBatch([candidate]))[0]
    const bundleRecycle = async (items, bundleOptions = {}) => {
      fileOperations.assertHeld()
      return require('./recycle-bundle').recycleQueuedFiles(items, {
        recycleDirectory,
        recycleBatch,
        stagingBase: path.join(app.getPath('userData'), 'recycle-staging'),
        shouldContinue: () => !state.cancelled && !sender.isDestroyed(),
        onProgress: bundleOptions?.onProgress
      })
    }
    dailyCleanupSignals.set(owner, state)
    try { return await run(event, options, () => !state.cancelled && !sender.isDestroyed(), { recycleBatch, bundleRecycle, recycleOne, recycleDirectory }) }
    finally { dailyCleanupSignals.delete(owner) }
  })
}
const oldInstallerCleanup = require('./old-installer-cleanup').createOldInstallerCleanup({
  downloads: () => app.getPath('downloads'),
  exclusions: () => listCleanupExclusions(app.getPath('userData'))
})
ipcMain.handle('trashvoid:scan-old-installers', (event, drive) => {
  if (fileOperations.busy()) throw Error('请先完成当前文件操作。')
  return oldInstallerCleanup.scan(event.sender, auditDrive(drive))
})
handleDailyCleanup('trashvoid:trash-old-installers', async (event, options, shouldContinue, recycler) => {
  const result = await oldInstallerCleanup.trash(event.sender, options, recycler.recycleOne, shouldContinue)
  if (result.count) await invalidateFileState()
  return result
})

ipcMain.handle('trashvoid:cancel-daily-cleanup', event => {
  const state = dailyCleanupSignals.get(event.sender.id)
  if (!state) return false
  state.cancelled = true
  return true
})
ipcMain.handle('trashvoid:prepare-cleanup', () => {
  require('./file-storage-state').warmupStorageProbe()
  require('./batch-recycle').warmupBatchRecycler()
  return true
})
handleDailyCleanup('trashvoid:audit-cleanup', async (event, { ids, deleteMode = 'recycle', auditToken } = {}, shouldContinue, recycler) => {
  const direct = deleteMode === 'direct'
  require('./file-storage-state').warmupStorageProbe()
  await auditCache.cancel()
  const stored = await auditCache.read()
  if (!stored || auditToken !== stored.token) throw Error('审查结果已更新，请查看最新清单后再清理。')
  const wanted = new Set(Array.isArray(ids) ? ids : [])
  const selectedRows = (stored.items || []).filter(item => wanted.has(item.id))
  const selectedRuleIds = new Set(selectedRows.map(item => item.ruleId).filter(Boolean))
  const estimatedTotal = (stored.entries || []).filter(entry => wanted.has(entry.auditId)).length || selectedRows.length
  const progress = createCleanupProgress(value => { if (!event.sender.isDestroyed()) event.sender.send('trashvoid:cleanup-progress', value) })
  progress.update({ completed: 0, total: estimatedTotal, phase: 'preparing', phaseLabel: '正在核对规则与进程…', percent: 2 })
  const { buildCleanupRuleCandidates } = require('./cleanup-rule-engine')
  const { auditCleanup } = require('./audit-cleanup')
  const [{ candidates, runningProcessNames, runningServiceNames }, exclusions] = await Promise.all([
    buildCleanupRuleCandidates({ ruleIds: selectedRuleIds }),
    listCleanupExclusions(app.getPath('userData'))
  ])
  let result
  try {
    result = await auditCleanup({
      ids,
      stored,
      candidates,
      exclusions,
      runningProcessNames,
      runningServiceNames,
      shouldContinue,
      deleteMode: direct ? 'direct' : 'recycle',
      trashItem: recycler.recycleOne,
      recycleBatch: recycler.recycleBatch,
      bundleRecycle: recycler.bundleRecycle,
      recycleDirectory: recycler.recycleDirectory,
      deleteItem: (child, expectedIdentity) => deletePermanently(child, expectedIdentity),
      onProgress: progress.update,
      onStageProgress: progress.update
    })
  } finally { progress.close() }
  if (result.moved.length) {
    try { unifiedIndex.scheduleMissing(result.moved) } catch { unifiedIndex.invalidate() }
  }
  await invalidateFileState()
  return { count: result.count, bytes: result.bytes, failed: result.failed, errors: result.errors || [], skipped: result.skipped || [], deleteMode: direct ? 'direct' : 'recycle', status: result.status }
})

ipcMain.handle('trashvoid:last-quick-audit', async (_event, value) => {
  const drive = auditDrive(value)
  const result = await auditCache.read(drive)
  if (!result || result.stale || Date.now() - Date.parse(result.scannedAt) >= 30 * 60 * 1000) setImmediate(() => refreshAuditInBackground(drive))
  return publicAudit(result)
})
ipcMain.handle('trashvoid:ignore-cleanup-selection', async (event, { token, selection }) => {
  const plan = ownedCleanupPlan(event, token)
  const targets = await require('./indexed-cleanup').selectionPaths(plan.filename, selection)
  if (ownedCleanupPlan(event, token) !== plan) throw Error('清理清单已过期，请重新扫描。')
  if (!targets.length) throw Error('没有选中要忽略的文件。')
  const groups = new Map()
  const items = await addCleanupExclusions(app.getPath('userData'), targets.map(target => {
    if (!groups.has(target.group)) groups.set(target.group, randomUUID())
    const rule = plan.rules[Number(target.group.split(':')[0])]
    return { path: target.path, groupId: groups.get(target.group), groupName: rule.ruleLabel || rule.name }
  }))
  disposeInBackground(clearScanCache())
  return { items, ignored: targets }
})
ipcMain.handle('trashvoid:remove-cleanup-exclusion', async (_event, targetPath) => {
  const items = await removeCleanupExclusion(app.getPath('userData'), targetPath)
  disposeInBackground(clearScanCache())
  return items
})
ipcMain.handle('trashvoid:get-rule-update-status', () => getRuleUpdateStatus())
ipcMain.handle('trashvoid:select-rule-update', async () => {
  const selection = await dialog.showOpenDialog(mainWindow, {
    title: '选择 TrashVoid 规则更新包',
    properties: ['openFile'],
    filters: [{ name: 'TrashVoid 规则包', extensions: ['tvrules'] }]
  })
  if (selection.canceled || selection.filePaths.length !== 1) return { status: 'cancelled' }
  const now = Date.now()
  for (const [token, pending] of pendingRuleUpdates) {
    if (pending.expiresAt < now) pendingRuleUpdates.delete(token)
  }
  const current = getRuleUpdateStatus()
  const inspected = await inspectRulePackageFile(selection.filePaths[0], {
    appVersion: app.getVersion(),
    currentVersion: current.version || app.getVersion()
  })
  const token = randomUUID()
  pendingRuleUpdates.set(token, {
    expiresAt: now + 10 * 60 * 1000,
    raw: inspected.raw
  })
  return { status: 'ready', token, preview: inspected.preview }
})
ipcMain.handle('trashvoid:apply-rule-update', async (_event, token) => {
  const pending = pendingRuleUpdates.get(token)
  pendingRuleUpdates.delete(token)
  if (!pending || pending.expiresAt < Date.now()) return { status: 'expired' }
  if (activeScans.size > 0) return { status: 'busy' }
  const result = await installRulePackage(app.getPath('userData'), pending.raw, app.getVersion())
  scanManifests.clear()
  disposeInBackground(clearScanCache())
  return result
})
ipcMain.handle('trashvoid:rollback-rule-update', async () => {
  if (activeScans.size > 0) return { status: 'busy' }
  const result = await rollbackRulePackage(app.getPath('userData'), app.getVersion())
  if (result.status === 'rolled-back') {
    scanManifests.clear()
    disposeInBackground(clearScanCache())
  }
  return result
})
async function runAdvancedScan(event, feature, work) {
  const key = `${event.sender.id}:${feature}`
  advancedScans.get(key)?.abort()
  const controller = new AbortController()
  controller.ownerId = event.sender.id
  advancedScans.set(key, controller)
  try {
    const result = await work(controller.signal)
    if (controller.signal.aborted || advancedScans.get(key) !== controller) throw new Error('扫描已停止。')
    return result
  } finally { if (advancedScans.get(key) === controller) advancedScans.delete(key) }
}
ipcMain.handle('trashvoid:cancel-advanced-scan', (event, feature) => {
  advancedScans.get(`${event.sender.id}:${feature}`)?.abort()
})
const largeFileManager = createLargeFileManager({
  findLargeFiles, listRegisteredApps: () => residueRegistry.registeredApps(),
  getScanSnapshot: (drive, ownerId) => {
    if (require('./unified-runtime').unifiedRuntime()) return null
    for (const manifest of capacityManifests.values()) {
      if (manifest.ownerId === ownerId && manifest.drive === drive && manifest.expiresAt > Date.now() && manifest.handle.isLive()) return manifest.largeResult
    }
    return null
  },
  listExclusions: () => listCleanupExclusions(app.getPath('userData')),
  validateDeletion: validateSearchDeletion, trashItem: (target, expectedIdentity) => trashItem(target, { expectedIdentity }),
  checkExists: async target => {
    try { await fs.lstat(target); return true }
    catch (error) { return error?.code !== 'ENOENT' && error?.code !== 'ENOTDIR' }
  },
  onMissing: paths => unifiedIndex.scheduleMissing(paths),
  onChanged: invalidateFileState
})
const derivedRecordTimer = setInterval(() => { expireDerivedRecords().catch(() => {}); autoMaintainRecords() }, 60000)
derivedRecordTimer.unref()
async function expireDerivedRecords() {
  if (fileOperations.busy() || activeScans.size || advancedScans.size || capacityScans.size || monitorForegroundTasks) return
  const now = Date.now()
  largeFileManager.expire()
  for (const [owner, session] of searches) if (session.expires < now) { searches.delete(owner); session.controller.abort(); await session.dispose?.().catch(() => {}) }
  for (const map of [duplicateManifests, indexedCleanupPlans, indexedCleanupResults]) for (const [token, plan] of map) if (plan.expiresAt < now) {
    map.delete(token)
    if (plan.dispose) await plan.dispose().catch(() => {})
    else await unifiedIndex.removeAnalysis(plan.filename).catch(() => {})
  }
}
ipcMain.handle('trashvoid:find-large-files', (event, input) => {
  unifiedIndex.startManual()
  const drive = typeof input === 'string' ? input : input?.drive
  if (input?.refresh === true) {
    for (const manifest of capacityManifests.values()) if (manifest.ownerId === event.sender.id && manifest.drive === drive) manifest.largeResult = null
  }
  return runAdvancedScan(event, 'large', async signal => {
    const root = await selectedScanRoot(input?.root, require('./scanner').normalizeDriveLetter(drive))
    ensureInstalledSoftwareIndex().catch(() => {})
    residueRegistry.warmupOwners?.()
    return unifiedIndex.run({ label: '大文件', owner: event.sender.id, root, scopes: [root], signal, reuse: input?.refresh !== true,
      onProgress: value => { if (!event.sender.isDestroyed()) event.sender.send('trashvoid:analysis-progress', { feature: 'large', phase: value?.phase, files: value?.files, directories: value?.directories, percent: value?.percent }) } }, async (_snapshot, taskSignal) => {
      return largeFileManager.find(drive, event.sender.id, { signal: taskSignal, roots: [root], refresh: input?.refresh === true })
    })
  })
})
ipcMain.handle('trashvoid:trash-large-file', (event, { token, itemId } = {}) => largeFileManager.trash(token, itemId, event.sender.id))
ipcMain.handle('trashvoid:large-files-page', (event, { token, offset } = {}) => largeFileManager.page(token, offset, event.sender.id))
function publicDuplicate(group) { const { hash, ...value } = group; return { ...value, copies: group.copies.map(({ mtimeMs, fileIdentity, ...copy }) => copy) } }
ipcMain.handle('trashvoid:find-duplicates', (event, input) => runAdvancedScan(event, 'duplicates', async signal => {
  unifiedIndex.startManual()
  const drive = typeof input === 'string' ? input : input?.drive
  const root = await selectedScanRoot(input?.root, require('./scanner').normalizeDriveLetter(drive))
  const appsPromise = residueRegistry.registeredApps()
  const exclusions = await listCleanupExclusions(app.getPath('userData'))
  const checkedExclusions = prepareIgnoredExclusions(exclusions)
  const result = await unifiedIndex.run({ label: '重复文件', owner: event.sender.id, root, scopes: [root], signal, reuse: true,
    onProgress: value => { if (!event.sender.isDestroyed()) event.sender.send('trashvoid:analysis-progress', { feature: 'duplicates', phase: value?.phase, files: value?.files, directories: value?.directories, percent: value?.percent }) } }, (_snapshot, taskSignal) =>
    findDuplicates(drive, { roots: [root], signal: taskSignal, context: { appsPromise, exclusions: checkedExclusions },
      onProgress: value => { if (!event.sender.isDestroyed()) event.sender.send('trashvoid:analysis-progress', { feature: 'duplicates', ...value }) } }))
  const apps = Object.freeze([...await appsPromise])
  if (signal.aborted) {
    if (result.dispose) disposeInBackground(Promise.resolve().then(() => result.dispose()))
    throw new Error('扫描已停止。')
  }
  for (const group of result.groups) {
    group.copies = group.copies.map(copy => ({ ...copy, canDelete: canOfferLargeDeletion(copy, apps, checkedExclusions) }))
    await new Promise(resolve => setImmediate(resolve))
    if (signal.aborted) {
      if (result.dispose) disposeInBackground(Promise.resolve().then(() => result.dispose()))
      throw new Error('扫描已停止。')
    }
  }
  for (const [key, manifest] of duplicateManifests) if (manifest.ownerId === event.sender.id || manifest.expiresAt < Date.now()) {
    duplicateManifests.delete(key)
    if (manifest.dispose) disposeInBackground(Promise.resolve().then(() => manifest.dispose()))
  }
  const token = randomUUID()
  duplicateManifests.set(token, { ownerId: event.sender.id, drive, scopes: [root], scannedAt: new Date().toISOString(), partial: result.partial,
    total: result.total ?? result.groups.length, expiresAt: Date.now() + 30 * 60 * 1000, groups: result.groups, loadPage: result.loadPage, loadCopies: result.loadCopies, loadReportCopies: result.loadReportCopies, openReportCopies: result.openReportCopies, execute: result.execute, dispose: result.dispose })
  const { loadPage, loadCopies, loadReportCopies, openReportCopies, execute, dispose, ...publicResult } = result
  return { ...publicResult, token, groups: result.groups.map(publicDuplicate) }
}))
ipcMain.handle('trashvoid:duplicates-page', async (event, { token, offset }) => {
  const plan = duplicateManifests.get(token)
  if (!plan || plan.ownerId !== event.sender.id || plan.expiresAt < Date.now() || !plan.loadPage) throw Error('重复文件结果已失效，请重新查找。')
  const result = await plan.loadPage(Math.max(0, Number.isSafeInteger(offset) ? offset : 0))
  if (duplicateManifests.get(token) !== plan || plan.expiresAt < Date.now()) throw Error('重复文件结果已经变化，请重新查找。')
  plan.groups = result.groups
  return { ...result, groups: result.groups.map(publicDuplicate) }
})
ipcMain.handle('trashvoid:duplicate-copies-page', async (event, { token, groupId, offset }) => {
  const plan = duplicateManifests.get(token)
  if (!plan || plan.ownerId !== event.sender.id || plan.expiresAt < Date.now() || !plan.loadCopies) throw Error('重复文件结果已失效，请重新查找。')
  const loaded = await plan.loadCopies(groupId, Math.max(0, Number.isSafeInteger(offset) ? offset : 0))
  const [apps, exclusions] = await Promise.all([residueRegistry.registeredApps(), listCleanupExclusions(app.getPath('userData'))])
  if (duplicateManifests.get(token) !== plan || plan.expiresAt < Date.now()) throw Error('重复文件结果已经变化，请重新查找。')
  const checkedExclusions = prepareIgnoredExclusions(exclusions)
  const { fileActionPolicy } = require('./file-action-policy')
  return { ...loaded, copies: loaded.copies.map(copy => {
    const { mtimeMs, fileIdentity, ...value } = copy
    const policy = fileActionPolicy(copy, { apps, exclusions: checkedExclusions })
    return { ...value, canDelete: policy.canDelete, contentLabel: policy.contentLabel, actionLabel: policy.actionLabel, policyReason: policy.reason }
  }) }
})
ipcMain.handle('trashvoid:get-report-data', (event, input) => runAdvancedScan(event, 'report', async signal => {
  const drive = require('./scanner').normalizeDriveLetter(input)
  const entry = [...duplicateManifests].find(([, plan]) => plan.ownerId === event.sender.id && String(plan.drive).toUpperCase() === drive && plan.expiresAt >= Date.now())
  const duplicate = entry ? { ...entry[1], assertCurrent: () => {
    if (duplicateManifests.get(entry[0]) !== entry[1] || entry[1].expiresAt < Date.now()) throw Error('重复文件结果已失效，未生成报告。')
  } } : null
  const large = largeFileManager.completed(event.sender.id, drive)
  for (const provider of [large, duplicate].filter(Boolean)) {
    const assertCurrent = provider.assertCurrent
    provider.assertCurrent = () => { if (fileOperations.busy()) throw Error('文件正在处理，未生成报告，请完成后重试。'); assertCurrent() }
  }
  return getReportData(drive, { large, duplicates: duplicate, signal })
}))
const attachApplicationIcons = createApplicationIconEnricher({ app, filesystem: fs, nativeImage, readWindowsArchitecture, readShellIcons: readWindowsShellIcons })
const applicationInventory = createApplicationInventory({
  listRegisteredApps, listWindowsAppxApps, listUserSoftware, decorate: async items => {
    const decorated = await attachApplicationIcons(items)
    for (const item of decorated) {
      const target = item.sizePath || item.installLocation || item.location
      if (!target || !path.isAbsolute(target) || !unifiedIndex.roots().some(root => require('./unified-index-store').inside(target, root))) continue
      try {
        const measured = await unifiedIndex.read(unifiedIndex.rootFor(target), reader => reader.measure(target))
        item.bytes = measured.bytes; item.sizeGb = measured.bytes / 1024 ** 3; item.sizePartial = measured.partial
        item.sizeFileCount = measured.fileCount; item.sizeScope = 'directory'; item.sizeSource = '统一完整扫描'
      } catch { item.sizePartial = true }
    }
    return decorated
  }
})
const installedSoftwareIndex = createInstalledSoftwareIndex({ inventory: applicationInventory })
function ensureInstalledSoftwareIndex() {
  return installedSoftwareIndex.ensure()
}
function rememberApplicationInventory(event, snapshot) {
  installedSoftwareIndex.apply(snapshot)
  if (snapshot.revision === applicationInventory.revision() && !event.sender.isDestroyed()) {
    softwareManifests.set(event.sender.id, { expiresAt: Date.now() + 30 * 60 * 1000, items: snapshot.items })
  }
  return { ...snapshot, items: snapshot.items.map(({ uninstallCommand, iconSource, appUserModelId, ...item }) => item) }
}
ipcMain.handle('trashvoid:application-inventory', async (event, options) => {
  unifiedIndex.startManual()
  const refresh = options?.refresh === true
  const request = applicationInventory.basic({ refresh })
  if (refresh) installedSoftwareIndex.invalidate()
  return rememberApplicationInventory(event, await request)
})
ipcMain.handle('trashvoid:application-details', async event =>
  rememberApplicationInventory(event, await applicationInventory.details()))
ipcMain.handle('trashvoid:list-installed-apps', async (event) => {
  return rememberApplicationInventory(event, await applicationInventory.details()).items
})
async function invalidateApplicationState() {
    applicationInventory.invalidate()
    installedSoftwareIndex.invalidate()
    softwareManifests.clear()
    await invalidateFileState()
}
async function invalidateFileState() {
    await auditCache.invalidate()
    fileStateRevision++
    residueManager.invalidate()
    scanManifests.clear()
    for (const controller of activeScans.values()) controller.abort()
    for (const session of capacityScans.values()) session.controller.abort()
    for (const [key, controller] of advancedScans) if (key.endsWith(':duplicates') || key.endsWith(':large')) controller.abort()
    const cleanupPlans = [...indexedCleanupPlans.values()]
    indexedCleanupPlans.clear()
    const oldSearches = [...searches.values()]
    searches.clear()
    const oldDuplicates = [...duplicateManifests.values()]
    duplicateManifests.clear()
    for (const search of oldSearches) search.controller.abort()
    const largeCleanup = largeFileManager.clear()
    const capacityCleanup = [...capacityManifests.keys()].map(disposeCapacityManifest)
    if (mainWindow && !mainWindow.webContents.isDestroyed()) mainWindow.webContents.send('trashvoid:files-changed')
    disposeInBackground(Promise.allSettled([
      ...cleanupPlans.map(plan => unifiedIndex.removeAnalysis(plan.filename)),
      ...oldSearches.map(search => Promise.resolve().then(() => search.dispose?.())),
      ...oldDuplicates.map(plan => Promise.resolve().then(() => plan.dispose?.())),
      largeCleanup, ...capacityCleanup, clearScanCache()
    ]))
}
const residueRegistry = createWindowsResidueAdapter()
const uninstallHistory = createUninstallHistoryStore({ directory: () => path.join(app.getPath('userData'), 'uninstall-history'), encryption: require('electron').safeStorage })
const residueManager = createUninstallResidueManager({
  registry: residueRegistry,
  store: createRecoveryStore({ directory: () => path.join(app.getPath('userData'), 'uninstall-recovery'), encryption: require('electron').safeStorage }),
  listRegisteredApps: () => residueRegistry.registeredApps(), listExclusions: () => listCleanupExclusions(app.getPath('userData')),
  trashItem: (target, expectedIdentity) => trashItem(target, { updateIndex: false, expectedIdentity }), afterTrash: paths => unifiedIndex.scheduleMissing(paths),
  captureRecycleBinState, findNewRecycleItems, restoreRecycleBinItems,
  scanDirectory: async (root, { signal } = {}) => {
    if (typeof root !== 'string' || !path.isAbsolute(root) || path.resolve(root) === path.parse(path.resolve(root)).root) throw Error('未确认独立应用目录，不会扩大检查到整个磁盘。')
    try { await fs.lstat(root) } catch (error) { if (error.code === 'ENOENT') return { files: [], partial: false, missing: true, rootStamp: null }; throw error }
    return unifiedIndex.run({ label: '应用目录核对', root: path.resolve(root), scopes: [path.resolve(root)], signal }, (_snapshot, taskSignal) =>
      require('./uninstall-residue-policy').scanTree(root, { signal: taskSignal }))
  },
  operationBusy: () => applicationUninstaller.isBusy(), onChanged: invalidateApplicationState
})
const applicationUninstaller = createApplicationUninstaller({
  listRegisteredApps, listWindowsAppxApps,
  listRegisteredIdentities: () => residueRegistry.registeredApps(),
  launch: plan => {
    fileOperations.assertHeld()
    return executePlan(plan, { openExternal: uri => shell.openExternal(uri) })
  },
  captureResidue: (record, options) => residueManager.capture(record, options),
  inspectResidue: (record, baseline, owner, options) => residueManager.preview(record, baseline, owner, options),
  onRemoved: async job => { await uninstallHistory.remember(job); if (job.record?.location) unifiedIndex.scheduleMissing([job.record.location]) },
  onChanged: invalidateApplicationState
})
function uninstallSelection(event, reference) {
  if (!reference || typeof reference.id !== 'string') throw new Error('请选择要卸载的应用。')
  let selected
  if (reference.source === 'applications') {
    const manifest = softwareManifests.get(event.sender.id)
    if (manifest && manifest.expiresAt > Date.now()) selected = manifest.items.find(item => item.id === reference.id && item.identityVerified)
  } else if (reference.source === 'search') {
    const search = searches.get(event.sender.id)
    if (search && search.expires > Date.now()) selected = search.items.find(item => item.id === reference.id && item.kind === 'software')
  }
  if (!selected) throw new Error('应用列表已变化或过期，请在 TV 的应用管理中刷新后选择。')
  return selected
}
ipcMain.handle('trashvoid:prepare-application-uninstall', (event, reference) => {
  if (residueManager.busy()) throw new Error('残留清理或恢复正在进行，请稍候。')
  return applicationUninstaller.prepare(uninstallSelection(event, reference), event.sender.id)
})
ipcMain.handle('trashvoid:execute-application-uninstall', async (event, token) => {
  if (residueManager.busy()) throw new Error('残留清理或恢复正在进行，请稍候。')
  const release = await fileOperations.acquire()
  try {
    assertTrustedSender(event, mainWindow, trustedPage)
    return await applicationUninstaller.execute(token, event.sender.id, { onSettled: release })
  } catch (error) { await release(); throw error }
})
ipcMain.handle('trashvoid:application-uninstall-status', (event, { id, recheck } = {}) => applicationUninstaller.status(id, event.sender.id, recheck === true))
ipcMain.handle('trashvoid:cancel-uninstall-preparation', event => applicationUninstaller.cancelPreparation(event.sender.id))
ipcMain.handle('trashvoid:application-uninstall-remainder', (event, id) => runAdvancedScan(event, 'residue', signal => applicationUninstaller.remainder(id, event.sender.id, { signal })))
ipcMain.handle('trashvoid:uninstall-residue-history', async () => {
  const history = await uninstallHistory.list()
  let registered
  try { registered = await residueRegistry.registeredApps() }
  catch { history.warnings.push('暂时无法核对已安装应用，可以查看记录，但请稍后再检查残留。') }
  if (history.records.length > 100) history.warnings.push('当前显示最近 100 次卸载记录，较早的记录仍保留在本机。')
  return { records: history.records.slice(0, 100).map(record => ({ ...publicHistory(record), installed: registered ? historyInstalled(record.record, registered) : null })), warnings: history.warnings }
})
ipcMain.handle('trashvoid:find-residue-registry-clues', (event) => runAdvancedScan(event, 'residue-registry', async signal => {
  if (residueManager.busy()) throw new Error('请先完成当前残留操作。')
  const [snapshot, installed, packaged, history, exclusions] = await Promise.all([
    residueRegistry.registryClues(signal), residueRegistry.registeredApps(), listWindowsAppxApps(),
    uninstallHistory.list(), listCleanupExclusions(app.getPath('userData'))
  ])
  return require('./registry-residue-clues').classifyRegistryClues(snapshot, {
    registered: [...installed, ...packaged], tracked: history.records, exclusions, signal
  })
}))
ipcMain.handle('trashvoid:inspect-uninstall-history', (event, id) => runAdvancedScan(event, 'residue', async signal => {
  if (residueManager.busy()) throw new Error('残留清理或恢复正在进行，请稍后再检查。')
  const record = await uninstallHistory.read(id)
  const registered = await residueRegistry.registeredApps()
  if (historyInstalled(record.record, registered)) throw new Error('应用可能已重新安装，或原目录仍被其他应用使用；本次不作为卸载残留清理。')
  return residueManager.preview(record.record, record.baseline, event.sender.id, { restartRequired: record.restartRequired, signal })
}))
ipcMain.handle('trashvoid:clean-uninstall-residue', (event, { token, ids } = {}) => residueManager.clean(token, ids, event.sender.id, progress => {
  if (!event.sender.isDestroyed()) event.sender.send('trashvoid:residue-progress', { token, ...progress })
}))
ipcMain.handle('trashvoid:uninstall-recovery-history', () => residueManager.history())
ipcMain.handle('trashvoid:restore-uninstall-residue', (_event, id) => residueManager.restore(id))
const recycleBundleManifests = new Map()
ipcMain.handle('trashvoid:get-recycle-bin-info', async (event, retentionDays) => {
  const snapshot = await getRecycleBinSnapshot(retentionDays)
  const { items, bundles = [], ordinary = [], cutoffMs, ...info } = snapshot
  const now = Date.now()
  for (const [existingToken, manifest] of recycleManifests) {
    if (manifest.expiresAt < now) recycleManifests.delete(existingToken)
  }
  for (const [existingToken, manifest] of recycleBundleManifests) {
    if (manifest.expiresAt < now) recycleBundleManifests.delete(existingToken)
  }
  const token = items.length > 0 ? randomUUID() : null
  if (token) {
    recycleManifests.set(token, {
      expiresAt: now + 10 * 60 * 1000,
      retentionDays: snapshot.retentionDays,
      items
    })
  }
  const restoreToken = bundles.length || ordinary.length ? randomUUID() : null
  if (restoreToken) {
    recycleBundleManifests.set(restoreToken, {
      ownerId: event.sender.id,
      expiresAt: now + 15 * 60 * 1000,
      byId: new Map(bundles.map(bundle => [bundle.id, bundle])),
      ordinaryById: new Map(ordinary.map(item => [item.id, item]))
    })
  }
  const publicBundles = bundles.map(({ id, category, fileCount, bytes, drive, createdAt, deletedAtMs }) => ({
    id, category, fileCount, bytes, drive, createdAt, deletedAtMs
  }))
  const ordinaryFiles = ordinary.map(({ id, originalPath, bytes, deletedAtMs }) => ({ id, name: path.basename(originalPath), originalPath, bytes, deletedAtMs }))
  return { ...info, token, restoreToken, bundles: publicBundles, ordinaryFiles }
})
ipcMain.handle('trashvoid:restore-recycle-bundle', async (event, { token, bundleId } = {}) => {
  const manifest = recycleBundleManifests.get(token)
  if (!manifest || manifest.ownerId !== event.sender.id || manifest.expiresAt < Date.now()) {
    if (token) recycleBundleManifests.delete(token)
    return { count: 0, bytes: 0, conflicts: 0, failed: 0, remaining: 0, status: 'expired' }
  }
  const record = manifest.byId.get(bundleId)
  if (!record) return { count: 0, bytes: 0, conflicts: 0, failed: 0, remaining: 0, status: 'missing' }
  const result = await restoreRecycleBundleEntry(record, {
    onProgress: progress => {
      if (!event.sender.isDestroyed()) event.sender.send('trashvoid:recycle-restore-progress', { bundleId, ...progress })
    }
  })
  if (result.remaining === 0) manifest.byId.delete(bundleId)
  if (manifest.byId.size === 0 && manifest.ordinaryById.size === 0) recycleBundleManifests.delete(token)
  if (result.count > 0) await invalidateFileState()
  return result
})
ipcMain.handle('trashvoid:restore-recycle-file', async (event, { token, itemId } = {}) => {
  const manifest = recycleBundleManifests.get(token)
  if (!manifest || manifest.ownerId !== event.sender.id || manifest.expiresAt < Date.now()) return { status: 'expired' }
  const record = manifest.ordinaryById.get(itemId)
  if (!record) return { status: 'missing' }
  const result = await restoreRecycleBinItems([record])
  const status = result.results[0]?.status || 'error'
  if (result.count) {
    manifest.ordinaryById.delete(itemId)
    await invalidateFileState()
  }
  return { count: result.count, status }
})
ipcMain.handle('trashvoid:empty-recycle-bin', async (event, payload = {}) => {
  const manifest = recycleManifests.get(payload.token)
  if (!isRecycleManifestValid(manifest)) {
    if (payload.token) recycleManifests.delete(payload.token)
    return { count: 0, bytes: 0, failed: 0, results: [], status: 'expired' }
  }
  recycleManifests.delete(payload.token)
  return withDiskSpaceChange(manifest.items.map(item => item.payloadPath), () => deleteRecycleBinItems(manifest.items, {
    retentionDays: manifest.retentionDays,
    onProgress: (progress) => {
      if (!event.sender.isDestroyed()) event.sender.send('trashvoid:recycle-progress', progress)
    }
  }), readDriveStatsAsync)
})
ipcMain.handle('trashvoid:open-task-manager', () => {
  if (process.platform !== 'win32') return false
  const taskmgrPath = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'taskmgr.exe')
  const child = execFile(taskmgrPath, [], { detached: true, windowsHide: false })
  child.unref()
  return true
})
ipcMain.handle('trashvoid:find-leftovers', (event, input = {}) => runAdvancedScan(event, 'leftovers', async signal => {
  const deep = input.deep === true
  const root = deep ? null : await selectedScanRoot(input.root, input.drive ? require('./scanner').normalizeDriveLetter(input.drive) : undefined)
  const [registered, packaged, exclusions, drivesList] = await Promise.all([
    residueRegistry.registeredApps(),
    listWindowsAppxApps(),
    listCleanupExclusions(app.getPath('userData')),
    deep ? Promise.resolve([]) : listDrives().catch(() => [])
  ])
  const history = await uninstallHistory.list().catch(() => ({ records: [], warnings: ['卸载记录未能读取；旧目录只供查看，未开放删除。'] }))
  if (deep) {
    const executable = path.win32.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
    const { stdout } = await promisify(execFile)(executable, ['-NoProfile', '-NonInteractive', '-Command',
      '[IO.DriveInfo]::GetDrives() | Where-Object { $_.DriveType -eq [IO.DriveType]::Fixed -and $_.IsReady } | ForEach-Object { $_.Name }'],
    { windowsHide: true, timeout: 8000, signal })
    const roots = stdout.trim().split(/\r?\n/).map(line => line.trim()).filter(line => /^[a-z]:\\$/i.test(line))
    if (!roots.length) throw new Error('没有找到可检查的本地固定磁盘。')
    const result = await findHistoricalLeftovers({ registered: [...registered, ...packaged], tracked: history.records,
      exclusions, roots, signal, deep: true, maxMs: Infinity, maxDirectories: Infinity, maxCandidates: Infinity })
    return { ...result, warnings: [...history.warnings, ...result.warnings] }
  }
  const { multiDriveStandardRoots } = require('./historical-leftovers')
  const fixedDriveRoots = (drivesList || []).map(d => `${d.letter}\\`).filter(r => /^[a-z]:\\$/i.test(r))
  const combinedRoots = multiDriveStandardRoots([root], fixedDriveRoots)
  const result = await unifiedIndex.run({ label: '旧目录检查', owner: event.sender.id, root, scopes: [root], signal, reuse: true }, (_snapshot, taskSignal) =>
    findHistoricalLeftovers({ registered: [...registered, ...packaged], tracked: history.records, exclusions, roots: combinedRoots, signal: taskSignal }))
  return { ...result, warnings: [...history.warnings, ...result.warnings] }
}))
ipcMain.handle('trashvoid:trash-duplicates', async (event, { token, groupId, keepPath, deletePaths }) => {
  const manifest = duplicateManifests.get(token)
  if (!manifest || manifest.ownerId !== event.sender.id || manifest.expiresAt < Date.now()) return { results: [], count: 0, bytes: 0, status: 'expired' }
  const cleanDeletePaths = Array.isArray(deletePaths) ? deletePaths.filter(value => typeof value === 'string' && value.length > 0) : null
  if (manifest.execute) {
    const [apps, exclusions] = await Promise.all([residueRegistry.registeredApps(), listCleanupExclusions(app.getPath('userData'))])
    const result = await deferCleanupIndexUpdate(unifiedIndex, moved => manifest.execute(groupId, keepPath, async (target, expectedIdentity) => {
      await trashItem(target, { updateIndex: false, expectedIdentity }); moved([target])
    }, { apps, exclusions, retireAfterSuccess: true, ...(cleanDeletePaths ? { deletePaths: cleanDeletePaths } : {}) }), { background: true })
    if (result.count || result.needsRescan) await invalidateFileState()
    return result
  }
  const group = manifest.groups.find((item) => item.id === groupId)
  if (!group || !Array.isArray(group.files) || group.files.length < 2) return { results: [], count: 0, bytes: 0, status: 'invalid' }
  if (group.processing) throw new Error('这组副本正在处理中。')
  group.processing = true
  try {
    const [apps, exclusions] = await Promise.all([residueRegistry.registeredApps(), listCleanupExclusions(app.getPath('userData'))])
    const checkedExclusions = prepareIgnoredExclusions(exclusions)
    const checkedGroup = { ...group, copies: group.copies.map(copy => ({ ...copy, canDelete: canOfferLargeDeletion(copy, apps, checkedExclusions) })) }
    const result = await deferCleanupIndexUpdate(unifiedIndex, moved => trashDuplicateGroup(checkedGroup, keepPath, async (target, expectedIdentity) => {
      await trashItem(target, { updateIndex: false, expectedIdentity }); moved([target])
    }, { exclusions, apps, ...(cleanDeletePaths ? { deletePaths: cleanDeletePaths } : {}) }), { background: true })
    const trashedPaths = new Set(result.results.filter((item) => item.status === 'trashed').map((item) => item.path))
    group.files = group.files.filter((filePath) => !trashedPaths.has(filePath))
    if (Array.isArray(group.copies)) {
      group.copies = group.copies.filter((copy) => !trashedPaths.has(copy.path))
    }
    group.count = group.files.length
    if (result.count) await invalidateFileState()
    return { ...result, remainingFiles: group.files }
  } finally { group.processing = false }
})
ipcMain.handle('trashvoid:trash-leftover', () => {
  throw new Error('旧目录不能仅凭名称整目录删除。请在“卸载残留”中核对并选择有卸载前记录的文件。')
})
ipcMain.handle('trashvoid:get-schedule', () => getScheduleStatus(app.getPath('userData')))
ipcMain.handle('trashvoid:clear-schedule-history', () => scheduleHistoryWrites.run(async () => {
  const directory = app.getPath('userData')
  await fs.rm(path.join(directory, 'schedule-history.json'), { force: true })
  return getScheduleHistory(directory)
}))
ipcMain.handle('trashvoid:get-schedule-history', () => getScheduleHistory(app.getPath('userData')))
ipcMain.handle('trashvoid:set-schedule', (_event, config) => saveSchedule({
  userDataPath: app.getPath('userData'),
  appPath: app.getAppPath(),
  isPackaged: app.isPackaged,
  config
}))
ipcMain.handle('trashvoid:show-item-in-folder', (_event, targetPath) => {
  const safePath = localDesktopPath(targetPath)
  if (!safePath) return false
  shell.showItemInFolder(safePath)
  return true
})
ipcMain.handle('trashvoid:open-application-by-name', async (_event, request) => {
  const payload = typeof request === 'string' ? { name: request, open: true } : (request || {})
  const name = payload.name
  const wanted = String(name || '').trim().toLowerCase()
  if (wanted !== '微信' && wanted !== 'qq') return { status: 'not-found' }
  const apps = await listInstalledApps({ measureDirectories: false })
  const candidates = apps.filter((item) => {
    const text = `${item.name || ''} ${item.productName || ''}`.toLowerCase()
    return wanted === '微信'
      ? (/微信|weixin|wechat/.test(text) && !/企业微信|开发者工具|wechat.?devtools/.test(text))
      : /^(qq|腾讯qq)(\s|$)/i.test(text)
  })
  const match = candidates.find((item) => wanted === '微信' ? /^微信$|^weixin$|^wechat$/i.test(String(item.name || '').trim()) : /^qq$|^腾讯qq$/i.test(String(item.name || '').trim())) || candidates[0]
  const rawTarget = match?.executablePath || (/\.exe$/i.test(String(match?.location || '')) ? match.location : '')
  const safeTarget = localDesktopPath(rawTarget)
  if (!safeTarget || !/\.exe$/i.test(safeTarget)) return { status: 'not-found' }
  let inspected
  try { inspected = await inspectPlainPath(safeTarget) } catch { return { status: 'not-found' } }
  if (!inspected?.stat?.isFile()) return { status: 'not-found' }
  if (payload.open === false) return { status: 'ready', name: match.name }
  const error = await shell.openPath(inspected.target)
  return error ? { status: 'failed', reason: error } : { status: 'opened', name: match.name }
})
ipcMain.handle('trashvoid:open-windows-storage-settings', () => openWindowsStorageSettings({ openExternal: uri => shell.openExternal(uri) }))
// Windows 自带的存储感知页面：系统组件占用的空间只能交给 Windows 处理。
ipcMain.handle('trashvoid:open-storage-settings', () => openWindowsStorageSettings({ openExternal: uri => shell.openExternal(uri) }))
ipcMain.handle('trashvoid:open-recycle-bin', async () => {
  if (process.platform !== 'win32') return false
  const explorerPath = path.join(process.env.SystemRoot || 'C:\\Windows', 'explorer.exe')
  try {
    const child = spawn(
      explorerPath,
      ['shell:::{645FF040-5081-101B-9F08-00AA002F954E}'],
      { detached: true, stdio: 'ignore', windowsHide: false }
    )
    return await new Promise((resolve) => {
      child.once('spawn', () => {
        child.unref()
        resolve(true)
      })
      child.once('error', () => resolve(false))
    })
  } catch {
    return false
  }
})
ipcMain.handle('trashvoid:restore-last-cleanup', async (event, token) => {
  const manifest = restoreManifests.get(token)
  if (!manifest || manifest.ownerId !== event.sender.id || manifest.expiresAt < Date.now()) {
    restoreManifests.delete(token)
    return { count: 0, failed: 0, results: [], status: 'expired' }
  }
  const result = await restoreRecycleBinItems(manifest.items)
  const restoredIds = new Set(result.results.filter(item => ['restored', 'partial'].includes(item.status) && !item.remaining).map(item => item.id))
  manifest.items = manifest.items.filter(item => !restoredIds.has(item.id))
  if (!manifest.items.length) restoreManifests.delete(token)
  if (result.count) await invalidateFileState()
  return { ...result, remaining: manifest.items.length }
})
ipcMain.handle('trashvoid:scan-drive', async (event, drive, scanId, refresh = false) => {
  unifiedIndex.startManual()
  const controller = new AbortController()
  controller.ownerId = event.sender.id
  const scanKey = scanId || randomUUID()
  activeScans.get(scanKey)?.abort()
  activeScans.set(scanKey, controller)

  try {
    const sendProgress = (progress) => {
      if (!event.sender.isDestroyed()) {
        event.sender.send('trashvoid:scan-progress', { scanId, ...progress })
      }
    }
    const scannedResult = {
      ...(await scanDrive(drive, { signal: controller.signal, onProgress: sendProgress, exclusions: await listCleanupExclusions(app.getPath('userData')) })),
      scannedAt: new Date().toISOString(),
      cached: false
    }
    const result = applyCleanupExclusions(
      scannedResult,
      await listCleanupExclusions(app.getPath('userData'))
    )
    if (controller.signal.aborted || event.sender.isDestroyed()) throw new Error('扫描已停止。')
    const scanToken = createScanToken(result)
    if (result.indexedCleanup) {
      for (const [token, plan] of indexedCleanupPlans) if (plan.ownerId === event.sender.id || plan.expiresAt < Date.now()) {
        indexedCleanupPlans.delete(token); disposeInBackground(unifiedIndex.removeAnalysis(plan.filename))
      }
      indexedCleanupPlans.set(scanToken, { ...result.indexedCleanup, ownerId: event.sender.id, expiresAt: Date.now() + 30 * 60000 })
      result.indexedCleanup = { token: scanToken, summary: result.indexedCleanup.summary }
    }
    scanCacheQueue.schedule(result)
    return { ...result, scanToken }
  } finally {
    if (activeScans.get(scanKey) === controller) activeScans.delete(scanKey)
  }
})
handleDailyCleanup('trashvoid:cleanup', async (event, { scanToken, itemIds, allowCaution, deleteMode = 'recycle' } = {}, shouldContinue, recycler) => {
  const direct = deleteMode === 'direct'
  const manifest = scanManifests.get(scanToken)
  if (!manifest || manifest.expiresAt < Date.now()) {
    scanManifests.delete(scanToken)
    return { results: [], count: 0, bytes: 0, skipped: [], status: 'expired' }
  }

  const requestedIds = new Set(Array.isArray(itemIds) ? itemIds : [])
  const exclusions = await listCleanupExclusions(app.getPath('userData'))
  const items = filterCleanupItems(
    manifest.items.filter((item) => requestedIds.has(item.id)),
    exclusions
  )
  const progress = createCleanupProgress(value => { if (!event.sender.isDestroyed()) event.sender.send('trashvoid:cleanup-progress', value) })
  try {
    require('./file-storage-state').warmupStorageProbe()
    progress.update({ completed: 0, total: items.length, name: '', status: 'running', phase: 'preparing', phaseLabel: '正在核对可清理文件…', percent: 2 })
    const result = await withDiskSpaceChange(items.map(item => item.root), () => trashReviewedItems(items, {
      trashSafeItems,
      trashItem: recycler.recycleOne,
      recycleBatch: recycler.recycleBatch,
      bundleRecycle: recycler.bundleRecycle,
      recycleDirectory: recycler.recycleDirectory,
      deleteItem: (target, expectedIdentity) => deletePermanently(target, expectedIdentity),
      afterTrash: paths => unifiedIndex.scheduleMissing(paths),
      listRunningProcessNames,
      listRunningServiceNames
    }, { allowCaution: allowCaution === true, deleteMode: direct ? 'direct' : 'recycle', onProgress: progress.update, onStageProgress: progress.update, exclusions, shouldContinue }), readDriveStatsAsync)
    await invalidateFileState()
    return {
      count: Number(result.count) || 0,
      bytes: Number(result.bytes) || 0,
      failed: Number(result.failed) || 0,
      skipped: Array.isArray(result.skipped) ? result.skipped : [],
      results: Array.isArray(result.results) ? result.results.filter(item => item.status !== 'trashed' && item.status !== 'deleted').map(({ trashedPaths, ...item }) => item) : [],
      deleteMode: direct ? 'direct' : 'recycle',
      diskSpaceChange: result.diskSpaceChange,
      status: typeof result.status === 'string' ? result.status : 'done'
    }
  } catch (error) {
    return {
      count: 0,
      bytes: 0,
      failed: items.length || 1,
      results: items.map((item) => ({
        id: item.id,
        name: item.name || path.basename(item.path),
        path: item.path,
        status: 'error',
        count: 0,
        bytes: 0
      })),
      status: 'error'
    }
  } finally { progress.close() }
})
function ownedCleanupPlan(event, token) {
  const plan = indexedCleanupPlans.get(token)
  if (!plan || plan.ownerId !== event.sender.id || plan.expiresAt < Date.now()) throw Error('清理清单已过期，请重新扫描。')
  return plan
}
ipcMain.handle('trashvoid:indexed-cleanup-summary', (event, { token, selection }) => {
  const plan = ownedCleanupPlan(event, token)
  return require('./indexed-cleanup').cleanupSummary(plan.filename, plan.rules, selection)
})
ipcMain.handle('trashvoid:indexed-cleanup-page', (event, { token, group, offset, selection, selectedOnly = true }) => {
  const plan = ownedCleanupPlan(event, token)
  return require('./indexed-cleanup').cleanupPage(plan.filename, plan.rules, group, Math.max(0, Number.isSafeInteger(offset) ? offset : 0), selection, selectedOnly !== false)
})
handleDailyCleanup('trashvoid:cleanup-indexed', async (event, { token, selection, allowCaution = false, deleteMode = 'recycle' }, shouldContinue, recycler) => {
  const plan = ownedCleanupPlan(event, token)
  const { cleanupSummary, executeCleanupPlan } = require('./indexed-cleanup')
  const chosen = cleanupSummary(plan.filename, plan.rules, selection)
  const direct = deleteMode === 'direct'
  if (chosen.cautionCount && allowCaution !== true) throw Error('需确认项目必须先确认处理影响。')
  indexedCleanupPlans.delete(token)
  const progress = createCleanupProgress(value => { if (!event.sender.isDestroyed()) event.sender.send('trashvoid:cleanup-progress', value) })
  let result
  require('./file-storage-state').warmupStorageProbe()
  progress.update({ completed: 0, total: chosen.total, phase: 'preparing', phaseLabel: '正在核对规则与进程…', percent: 2 })
  const managedTemp = require('./managed-temp-recycle')
  const managedWorkspace = !direct && allowCaution && startupAvailable()
    ? await managedTemp.readManagedWorkspace(app.getPath('userData')) : null
  const [exclusions, runningProcessNames, runningServiceNames] = await Promise.all([
    listCleanupExclusions(app.getPath('userData')),
    plan.rules.some(rule => rule.requiresSoftwareClosed) ? listRunningProcessNames() : Promise.resolve(undefined),
    plan.rules.some(rule => rule.requiresServicesStopped)
      ? listRunningServiceNames(plan.rules.flatMap(rule => rule.serviceNames || []))
      : Promise.resolve(undefined)
  ])
  try { result = await withDiskSpaceChange(plan.rules.map(rule => rule.root), () => deferCleanupIndexUpdate(unifiedIndex, afterTrash => executeCleanupPlan(plan.filename, plan.rules, selection, allowCaution === true, {
    onProgress: progress.update,
    onStageProgress: progress.update,
    shouldContinue,
    deleteMode: direct ? 'direct' : 'recycle',
    batchSize: direct ? 4000 : 15000,
    recycleCacheGroups: undefined,
    recycleDirectories: managedWorkspace ? async targets => {
      const directories = await managedTemp.recycleSelectedArtifacts({ workspace: managedWorkspace, targets, shouldContinue,
        listExclusions: () => Promise.resolve(exclusions), assertHeld: () => fileOperations.assertHeld() })
      afterTrash(directories.map(directory => directory.path))
      return directories
    } : undefined,
    clean: async (items, options) => trashReviewedItems(items, {
      trashSafeItems,
      trashItem: recycler.recycleOne,
      recycleBatch: recycler.recycleBatch,
      bundleRecycle: recycler.bundleRecycle,
      deleteItem: (target, expectedIdentity) => deletePermanently(target, expectedIdentity),
      afterTrash,
      listRunningProcessNames,
      listRunningServiceNames
    }, { ...options, deleteMode: direct ? 'direct' : 'recycle', shouldContinue, exclusions, runningProcessNames, runningServiceNames })
  }), { background: true }), readDriveStatsAsync) } finally { progress.close() }
  const resultsToken = result.persistenceFailed || !result.totalResults ? null : randomUUID()
  if (resultsToken) indexedCleanupResults.set(resultsToken, { filename: plan.filename, ownerId: event.sender.id, expiresAt: Date.now() + 30 * 60000 })
  else disposeInBackground(unifiedIndex.removeAnalysis(plan.filename))
  await invalidateFileState()
  const { unsavedResults, persistenceFailed, ...publicResult } = result
  return { ...publicResult, deleteMode: direct ? 'direct' : 'recycle', results: result.results.map(({ trashedPaths, ...row }) => row), resultsToken }
})
handleDailyCleanup('trashvoid:cleanup-indexed-item', async (event, { token, path: target } = {}, shouldContinue, recycler) => {
  const plan = ownedCleanupPlan(event, token)
  const item = typeof target === 'string' && path.isAbsolute(target)
    ? require('./indexed-cleanup').cleanupItemForPath(plan.filename, plan.rules, path.resolve(target)) : null
  if (!item) throw Error('这个文件不在本次清理清单中，请重新扫描。')
  const result = await trashReviewedItems([item], {
    trashSafeItems, trashItem: recycler.recycleOne, listRunningProcessNames, listRunningServiceNames,
    afterTrash: paths => unifiedIndex.scheduleMissing(paths)
  }, { allowCaution: true, shouldContinue, exclusions: await listCleanupExclusions(app.getPath('userData')) })
  await invalidateFileState()
  return { ...result, path: item.path, status: result.skipped.length ? 'skipped' : result.status }
})
ipcMain.handle('trashvoid:cleanup-results-page', (event, { token, offset }) => {
  const plan = indexedCleanupResults.get(token)
  if (!plan || plan.ownerId !== event.sender.id || plan.expiresAt < Date.now()) throw Error('这次清理结果已过期。')
  const result = require('./indexed-cleanup').cleanupResultPage(plan.filename, Math.max(0, Number.isSafeInteger(offset) ? offset : 0))
  return { ...result, items: result.items.map(({ trashedPaths, ...row }) => row) }
})
ipcMain.handle('trashvoid:cancel-scan', (_event, scanId) => {
  const controller = activeScans.get(scanId)
  if (!controller) return false
  controller.abort()
  return true
})

function createWindow() {
  if (mainWindow && !mainWindow.isDestroyed()) return mainWindow
  // Warm recognition only when the user opens the window. Scans can also load it on demand.
  ensureInstalledSoftwareIndex().catch(() => {})
  residueRegistry.warmupOwners?.()
  if (process.platform === 'win32') nativeTheme.themeSource = 'dark'
  const window = new BrowserWindow({
    width: 1180,
    height: 780,
    minWidth: 960,
    minHeight: 640,
    backgroundColor: '#ffffff',
    title: 'TrashVoid',
    icon: app.isPackaged
      ? path.join(process.resourcesPath, 'trashvoid-blackhole.ico')
      : path.join(__dirname, '../build/trashvoid.ico'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true
    }
  })
  if (process.platform === 'win32') window.setMenu(null)
  mainWindow = window
  const ownerId = window.webContents.id
  window.webContents.on('did-finish-load', () => {
    if (!cleaningPageOnOpen || mainWindow !== window) return
    cleaningPageOnOpen = false
    window.webContents.send('trashvoid:show-daily')
  })

  if (!app.isPackaged) {
    const devUrl = process.env.VITE_DEV_SERVER_URL || 'http://127.0.0.1:5173'
    mainWindow.loadURL(devUrl)
  } else {
    mainWindow.loadFile(path.join(__dirname, '../dist/index.html'))
  }

  // 偶发整页空白（点一下刷新就好）：把原因写进 app.log，并自动再加载一次。
  const noteRendererProblem = (label, detail) => {
    try { fsSync.appendFileSync(path.join(app.getPath('userData'), 'app.log'), `${new Date().toISOString()} ${label} ${detail}\n`) } catch {}
  }
  mainWindow.webContents.on('did-fail-load', (_event, code, description, url) => {
    noteRendererProblem('did-fail-load', `${code} ${description} ${url}`)
    setTimeout(() => { if (!mainWindow?.isDestroyed()) mainWindow.reload() }, 400)
  })
  mainWindow.webContents.on('render-process-gone', (_event, details) => {
    noteRendererProblem('render-process-gone', JSON.stringify(details))
    if (!mainWindow?.isDestroyed()) mainWindow.reload()
  })
  // 首帧偶尔只加载出空壳（预加载没就绪时界面脚本会中断），这里补一次重载。
  let blankRetried = false
  mainWindow.webContents.on('did-finish-load', async () => {
    if (blankRetried) return
    try {
      const mounted = await mainWindow.webContents.executeJavaScript('document.getElementById("app")?.childElementCount ?? 0', true)
      if (mounted > 0) return
      blankRetried = true
      noteRendererProblem('blank-shell', 'reloading once')
      setTimeout(() => { if (!mainWindow?.isDestroyed()) mainWindow.reload() }, 500)
    } catch (error) { noteRendererProblem('blank-check-failed', String(error?.message || error)) }
  })
  mainWindow.webContents.on('console-message', (_event, level, message) => {
    if (level >= 3) noteRendererProblem('renderer-console', message.slice(0, 300))
  })

  secureWindow(mainWindow, { trustedPage, openExternal: url => shell.openExternal(url) })
  mainWindow.on('close', event => {
    if (!fileOperations.busy()) { closingMainWindow = window; return }
    event.preventDefault()
    notifyBusyClose()
  })

  window.on('closed', () => {
    const session = capacityScans.get(ownerId)
    session?.controller.abort(); session?.handle?.dispose(); capacityScans.delete(ownerId)
    for (const [token, manifest] of capacityManifests) if (manifest.ownerId === ownerId) disposeCapacityManifest(token)
    for (const [key, controller] of advancedScans) if (controller.ownerId === ownerId) { controller.abort(); advancedScans.delete(key) }
    for (const [key, controller] of activeScans) if (controller.ownerId === ownerId) { controller.abort(); activeScans.delete(key) }
    const search = searches.get(ownerId)
    search?.controller.abort(); search?.dispose?.().catch(() => {}); searches.delete(ownerId)
    for (const [token, manifest] of duplicateManifests) if (manifest.ownerId === ownerId) { manifest.dispose?.().catch(() => {}); duplicateManifests.delete(token) }
    for (const map of [indexedCleanupPlans, indexedCleanupResults]) for (const [token, plan] of map) if (plan.ownerId === ownerId) {
      map.delete(token); unifiedIndex.removeAnalysis(plan.filename).catch(() => {})
    }
    assistantRecognition.cancel(ownerId)
    const aiDiscoveryOwner = `cache-discovery:${ownerId}`
    aiDiscoveryScans.get(aiDiscoveryOwner)?.abort()
    aiDiscoveryScans.delete(aiDiscoveryOwner)
    assistantRecognition.cancel(aiDiscoveryOwner)
    aiDiscoveryProposals.delete(ownerId)
    fileInspector.releaseOwner(ownerId); largeFileManager.releaseOwner(ownerId)
    if (mainWindow === window) { mainWindow = null; scanManifests.clear() }
    if (closingMainWindow === window) closingMainWindow = null
    if (pendingWindowOpen) { pendingWindowOpen = false; showMainWindow() }
  })
  return window
}

let busyCloseNotice = false
function notifyBusyClose() {
  if (busyCloseNotice || !mainWindow || mainWindow.isDestroyed()) return
  busyCloseNotice = true
  dialog.showMessageBox(mainWindow, { type: 'info', title: '当前操作尚未完成',
    message: 'TV 正在清理、恢复文件或等待卸载完成。请先完成当前操作，再退出 TV。', buttons: ['知道了'] })
    .catch(() => {}).finally(() => { busyCloseNotice = false })
}
async function stopReadonlyTasks() {
  assistantRecognition.cancelAll()
  require('./search-fts-cache').stopAllFtsBuilds()
  for (const controller of aiDiscoveryScans.values()) controller.abort()
  aiDiscoveryScans.clear()
  aiDiscoveryProposals.clear()
  clearInterval(derivedRecordTimer)
  clearInterval(spaceAlertTimer)
  await auditCache.dispose()
  for (const controller of [...activeScans.values(), ...advancedScans.values()]) controller.abort()
  const stops = []
  for (const session of capacityScans.values()) { session.controller.abort(); if (session.handle) stops.push(session.handle.dispose()) }
  for (const token of capacityManifests.keys()) stops.push(disposeCapacityManifest(token))
  for (const session of searches.values()) { session.controller.abort(); if (session.dispose) stops.push(session.dispose()) }
  for (const manifest of duplicateManifests.values()) if (manifest.dispose) stops.push(manifest.dispose())
  stops.push(fileInspector.dispose())
  stops.push(scanCacheQueue.idle())
  stops.push(largeFileManager.clear(), diskMonitor?.dispose(), Promise.allSettled([...backgroundDisposals]).then(() => unifiedIndex.dispose()))
  const results = await Promise.allSettled(stops)
  const failure = results.find(result => result.status === 'rejected')
  if (failure) throw failure.reason
}
app.on('before-quit', event => {
  if (quitBarrier.beforeQuit(event)) {
    reminderTray?.destroy()
    reminderTray = null
  }
})
app.on('will-quit', () => {
  clearInterval(derivedRecordTimer)
  try { require('./batch-recycle').closeSharedBatchRecycler() } catch {}
})
async function recordScheduledRun(entry) {
  // Skipped and completed runs may arrive from different processes at once.
  for (let attempt = 0; ; attempt++) {
    try { return await scheduleHistoryWrites.run(() => recordScheduleRun(app.getPath('userData'), entry)) }
    catch (error) {
      // The interactive window may be writing its own record; wait it out instead of
      // dropping the scheduled run from history.
      if (error.code !== 'TV_OPERATION_BUSY' || attempt >= 50) throw error
      await new Promise(resolve => setTimeout(resolve, 100))
    }
  }
}

const isScheduledRun = process.argv.includes('--scheduled-monitor') || process.argv.includes('--scheduled-clean') || process.argv.includes('--scheduled-audit')
if (!lockGuiInstance(app, { scheduled: isScheduledRun, backgroundArgument: spaceAlert.LOGIN_TRAY_ARGUMENT,
  window: () => mainWindow === closingMainWindow ? null : mainWindow, restoreWindow: showMainWindow })) {
  // No window and no file operation in a second interactive instance.
} else app.whenReady().then(async () => {
  await initializeRuleUpdates(app.getPath('userData'), app.getVersion())
  try {
    const savedCustomRules = await readCustomCleanupRules(app.getPath('userData'), loadCleanupRules())
    configureCustomCleanupRules(savedCustomRules)
  } catch {}
  try { setElevationPreference((await loadScanSettings(app.getPath('userData'))).elevated) } catch { setElevationPreference(true) }
  if (process.argv.includes('--scheduled-monitor')) {
    const drive = process.argv[process.argv.indexOf('--scheduled-monitor') + 1]
    try {
      for (let attempt = 0; attempt < 20; attempt++) {
        try {
          const outcome = await monitorComparisons.runScheduled(drive)
          if (outcome?.phase !== 'waiting') break
        } catch (error) {
          if (error.code !== 'TV_OPERATION_BUSY') throw error
        }
        await new Promise(resolve => setTimeout(resolve, 15000))
      }
    } catch (error) {
      console.error('预约磁盘检查失败：', error.message)
    } finally { app.quit() }
    return
  }
  if (process.argv.includes('--scheduled-clean') || process.argv.includes('--scheduled-audit')) {
    // Old registered tasks also become read-only after the upgrade.
    try {
      const flag = process.argv.includes('--scheduled-audit') ? '--scheduled-audit' : '--scheduled-clean'
      const driveArg = auditDrive(process.argv[process.argv.indexOf(flag) + 1])
      await runScheduledAudit(driveArg, {
        withOperation: task => fileOperations.run(task),
        readConfig: () => readScheduleConfig(app.getPath('userData')),
        audit: (drive, options) => auditCache.refresh(drive, options),
        record: recordScheduledRun
      })
    } catch (error) {
      console.error('定期审查记录失败：', error.message)
    } finally { app.quit() }
    return
  }

  const startup = startupContext()
  const loginTrayOnly = startup.available && process.argv.includes(spaceAlert.LOGIN_TRAY_ARGUMENT)
  guiInitialized = true
  if (startup.available) {
    try { createReminderTray() } catch (error) { noteSpaceAlertProblem(error, 'tray startup failed') }
    try { spaceAlert.migrateLoginStartup(app, startup) } catch (error) { noteSpaceAlertProblem(error, 'login registration migration failed') }
    startSpaceAlert()
  }
  if (!loginTrayOnly) createWindow()
  // Only the installed copy may touch the real Windows task; delivery runs the app
  // from a temporary unpacked folder, which would otherwise point the task at itself.
  if (app.isPackaged && process.env.TV_DISABLE_SCHEDULE_MIGRATION !== '1' && trustedInstallation(process.execPath)) {
    migrateAuditSchedule({ userDataPath: app.getPath('userData'), appPath: app.getAppPath(), isPackaged: true })
      .catch(error => {
        if (loginTrayOnly && (!mainWindow || mainWindow.isDestroyed())) {
          noteSpaceAlertProblem(error, 'audit schedule migration failed')
          return
        }
        return dialog.showMessageBox({ type: 'error', title: '定期审查尚未启用', message: error.message, buttons: ['知道了'] })
      })
  }
  getDiskMonitor() // Creates the change-record service eagerly; it only scans on request.
  setTimeout(() => { try { require('./batch-recycle').warmupBatchRecycler() } catch {} }, 4000).unref?.()
  setTimeout(autoMaintainRecords, 15000).unref?.()
  if (pendingWindowOpen) { pendingWindowOpen = false; showMainWindow() }
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
}).catch(error => {
  console.error('TrashVoid 启动失败：', error?.message || error)
  if (isScheduledRun) app.exit(1)
})

app.on('window-all-closed', () => {
  if (!reminderTray && process.platform !== 'darwin') app.quit()
})
