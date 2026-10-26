if (process.argv.includes('--tv-read-index')) { require('./elevated-index-reader').runReaderProcess(); return }
  const { app, BrowserWindow, dialog, ipcMain: rawIpcMain, shell, Tray, Menu } = require('electron')
  const { nativeImage } = require('electron')
  const { randomUUID } = require('node:crypto')
  const { execFile, spawn } = require('node:child_process')
  const { promisify } = require('node:util')
  const fs = require('node:fs/promises')
  const path = require('path')
const { createPageTrust, guardedIpc, secureWindow, lockGuiInstance, assertTrustedSender, webUrl } = require('./desktop-security')
const { FILE_MUTATION_CHANNELS, createFileOperationGate } = require('./file-operation-lock')
const fileOperations = createFileOperationGate({ directory: () => app.getPath('userData') })
const scheduleHistoryWrites = createFileOperationGate({ directory: () => app.getPath('userData'), filename: 'schedule-history.lock' })
const quitBarrier = require('./quit-barrier').createQuitBarrier({ busy: () => fileOperations.busy(), onBusy: notifyBusyClose,
  stop: stopReadonlyTasks, quit: () => app.quit(), onError: async error => {
    backgroundMonitor?.cancelQuit()
    const response = await dialog.showMessageBox({ type: 'error', title: '退出尚未完成',
      message: '仍有检查未能正常结束，暂未退出。请重试退出，不会开始新的检查。', detail: error.message,
      buttons: ['重试退出', '稍后重试'], cancelId: 1 }).catch(() => ({ response: 1 }))
    if (response.response === 0) setImmediate(() => app.quit())
  } })
const { SCAN_CACHE_VERSION, createCacheContentVersion, isCurrentScanCache } = require('./cache-content-version')
const { refreshStorageRoots, storageRoots, storageContext } = require('./cloud-storage')
const { assertLocalStoragePath } = require('./file-storage-state')
const trustedPage = createPageTrust({ indexFile: path.join(__dirname, '../dist/index.html'),
  devUrl: process.env.VITE_DEV_SERVER_URL || 'http://127.0.0.1:5173', packaged: app.isPackaged })
const trustedIpcMain = guardedIpc(rawIpcMain, { window: () => mainWindow, trustedPage, beforeHandle: async channel => {
  if (quitBarrier.closing() && !channel.startsWith('trashvoid:cancel-')) throw Error('TV 正在结束检查并退出，不会开始新的操作。')
  if (channel.startsWith('trashvoid:cancel-')) return
  if (/^trashvoid:(?:ai-(?:settings|save|save-search|set-enabled|test|test-search)|open-ai-source)$/.test(channel)) return
  try { await refreshStorageRoots({ force: /^trashvoid:(?:trash-|cleanup(?:-indexed)?$|clean-uninstall-residue)/.test(channel) }) }
  catch { throw new Error('暂时无法核对同步盘和网络盘位置，请稍后重试；不会处理文件。') }
} })
const ipcMain = { handle(channel, callback) {
  const guarded = (...args) => {
    if (quitBarrier.closing() && !channel.startsWith('trashvoid:cancel-')) throw Error('TV 正在结束检查并退出，不会开始新的操作。')
    return callback(...args)
  }
  return trustedIpcMain.handle(channel, FILE_MUTATION_CHANNELS.has(channel)
    ? (event, ...args) => fileOperations.run(() => {
      assertTrustedSender(event, mainWindow, trustedPage)
      return guarded(event, ...args)
    })
    : guarded)
} }
const { listDrivesAsync: listDrives, readDriveStatsAsync, scanDrive } = require('./scanner')
const { createScopedRuntime } = require('./scoped-runtime')
const { configureUnifiedRuntime, waitForTask } = require('./unified-runtime')
const { selectedScanRoot } = require('./scoped-index-scan')
const unifiedStates = new Map()
const indexedCleanupPlans = new Map(), indexedCleanupResults = new Map()
const unifiedIndex = createScopedRuntime({ directory: () => path.join(app.getPath('userData'), 'scoped-records'), legacyDirectory: () => path.join(app.getPath('userData'), 'scan-records'), storageRoots,
  readerProfileDirectory: () => path.join(app.getPath('userData'), 'reader-profiles'),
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
  if (backgroundMonitor) return backgroundMonitor.requestQuit()
  app.quit()
})
ipcMain.handle('trashvoid:scan-record-info', async () => ({ ...await unifiedIndex.info(), busy: unifiedIndex.busy() || Boolean(monitorForegroundTasks || activeScans.size || capacityScans.size || advancedScans.size) }))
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
ipcMain.handle('trashvoid:clear-scan-records', async () => {
  if (activeScans.size || capacityScans.size || advancedScans.size || monitorForegroundTasks) throw Error('请先停止扫描或分析，或等待它们结束。')
  for (const token of capacityManifests.keys()) disposeCapacityManifest(token)
  const result = await unifiedIndex.clear()
  scanManifests.clear(); indexedCleanupPlans.clear(); indexedCleanupResults.clear(); await largeFileManager.clear(); searches.clear(); duplicateManifests.clear(); spaceAdviceManifests.clear()
  await clearScanCache()
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('trashvoid:scan-records-cleared')
  return result
})
const { trashSafeItems, trashExplicitFiles } = require('./cleanup-engine')
const { trashDuplicateGroup } = require('./duplicate-cleaner')
const { inspectPlainPath, fileIdentity, sameIdentity, isIgnored } = require('./file-operation-guard')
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
  isRecycleManifestValid,
  listMemoryProcesses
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
const { readConfig: readScheduleConfig, getScheduleStatus, getScheduleHistory, recordScheduleRun, saveSchedule } = require('./schedule-manager')
const { runScheduledCleanup } = require('./scheduled-cleanup')
const { listRunningProcessNames, listRunningServiceNames } = require('./cleanup-rule-engine')
const { trashReviewedItems } = require('./cleanup-orchestrator')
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
  removeCleanupExclusion,
  applyCleanupExclusions,
  filterCleanupItems
} = require('./exclusion-manager')

const activeScans = new Map()
const advancedScans = new Map()
const { createCapacitySession } = require('./capacity-session')
const { capacityLargeSnapshot } = require('./capacity-large-snapshot')
const { buildSpaceAdvice, publicSpaceAdvice, validateAdviceDeletion } = require('./space-advisor')
const { createAdvicePreferenceStore } = require('./space-advice-preferences')
const { createAdviceRestorer } = require('./space-advice-restorer')
const { createFeedbackStore } = require('./explanation-feedback')
const { enrichRecognitionRows } = require('./recognition-engine')
const { fileActionPolicy } = require('./file-action-policy')
const capacityScans = new Map()
const capacityManifests = new Map()
const spaceAdviceManifests = new Map()
const { createDiskMonitor } = require('./disk-monitor')
let diskMonitor
const { createBackgroundMonitor } = require('./background-monitor')
let backgroundMonitor
let guiInitialized = false, pendingWindowOpen = false, closingMainWindow = null
let monitorForegroundTasks = 0
function getDiskMonitor() {
  return diskMonitor ||= createDiskMonitor({ directory: () => app.getPath('userData'),
    automaticScanning: false,
    validateDrive: async drive => { const disk = await readDriveStatsAsync(drive); await assertLocalStoragePath(`${disk.letter}\\`); return `${disk.letter}\\` },
    getStorageRoots: async () => { await refreshStorageRoots(); return storageRoots() },
    scanIndex: (input, options) => unifiedIndex.run({ label: '磁盘监管', owner: require('./unified-index-store').key(input.root), root: input.root, scopes: [input.root], signal: options.signal,
      onProgress: options.onProgress }, (_snapshot, taskSignal) => require('./indexed-monitor').scanIndexedMonitor(unifiedIndex, { ...input, ...options, signal: taskSignal })),
    isBusy: () => fileOperations.busy(),
    onChange: value => {
      if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('trashvoid:disk-monitor-changed', value)
      if (value.phase !== 'checking' || value.files === 0) backgroundMonitor?.refresh()
    }
  })
}
function showMainWindow() {
  if (mainWindow && mainWindow === closingMainWindow) { pendingWindowOpen = true; return }
  if (!guiInitialized || !app.isReady()) { pendingWindowOpen = true; return }
  if (!mainWindow || mainWindow.isDestroyed()) createWindow()
  if (mainWindow.isMinimized()) mainWindow.restore()
  mainWindow.show(); mainWindow.focus()
}
function getBackgroundMonitor() {
  return backgroundMonitor ||= createBackgroundMonitor({ app, monitor: getDiskMonitor(),
    createTray: () => new Tray(app.isPackaged ? path.join(process.resourcesPath, 'trashvoid-blackhole.ico') : path.join(__dirname, '../build/trashvoid.ico')),
    buildMenu: template => Menu.buildFromTemplate(template), openWindow: showMainWindow,
    isBusy: () => fileOperations.busy(), onBusy: notifyBusyClose,
    onError: error => { showMainWindow(); dialog.showMessageBox(mainWindow, { type: 'error', title: '后台监控', message: error.message, buttons: ['知道了'] }).catch(() => {}) }
  })
}
ipcMain.handle('trashvoid:disk-monitor-report', (_event, input) => getDiskMonitor().report(input))
ipcMain.handle('trashvoid:disk-monitor-details', (_event, input) => getDiskMonitor().details(input))
ipcMain.handle('trashvoid:disk-monitor-configure', async (_event, input) => {
  const result = await getDiskMonitor().configure(input)
  await backgroundMonitor?.refresh()
  return result
})
ipcMain.handle('trashvoid:disk-monitor-check', async (_event, input) => {
  const drive = require('./scanner').normalizeDriveLetter(input?.drive)
  const root = await selectedScanRoot(input?.root, drive)
  return getDiskMonitor().check(drive, false, root)
})
ipcMain.handle('trashvoid:cancel-disk-monitor', (_event, drive) => getDiskMonitor().cancel(drive))
let feedbackStore
let advicePreferenceStore
function getAdvicePreferenceStore() {
  return advicePreferenceStore ||= createAdvicePreferenceStore(app.getPath('userData'))
}
async function advicePreferenceSnapshot() {
  try { return { keptItems: await getAdvicePreferenceStore().list(), preferenceError: '' } }
  catch (error) { return { keptItems: [], preferenceError: error.message } }
}
function adviceItemBusy(key) {
  return Boolean(key) && [...spaceAdviceManifests.values()].some(state =>
    state.items.some(item => item.preferenceKey === key && state.processing?.has(item.id)))
}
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
  clearTimeout(manifest.timer); const stopped = manifest.handle.dispose(); capacityManifests.delete(token); return stopped
}
async function capacityResponse(event, result, disk, session) {
  let stopWaiting
  const emptyContext = [[], { apps: [], exclusions: [] }]
  const [apps, actionContext] = result.cancelled || session.controller.signal.aborted ? emptyContext : await Promise.race([
    Promise.all([listInstalledApps({ measureDirectories: false }), fileActionContext()]),
    new Promise(resolve => { stopWaiting = () => resolve(emptyContext); session.controller.signal.addEventListener('abort', stopWaiting, { once: true }) })
  ]).finally(() => { if (stopWaiting) session.controller.signal.removeEventListener('abort', stopWaiting) })
  if (capacityScans.get(event.sender.id) !== session || event.sender.isDestroyed()) throw new Error('统计已被新的操作替换。')
  if (session.controller.signal.aborted) { result.cancelled = true; result.partial = true }
  const preferences = await waitForTask(advicePreferenceSnapshot, session.controller.signal)
  if (capacityScans.get(event.sender.id) !== session || event.sender.isDestroyed()) throw new Error('统计已被新的操作替换。')
  const wholeDrive = require('./unified-index-store').key(result.root) === require('./unified-index-store').key(`${disk.letter}\\`)
  const scopedApps = wholeDrive ? apps : apps.filter(item => {
    const target = item.installLocation || item.location || item.sizePath || item.path
    return target && path.isAbsolute(target) && require('./unified-index-store').inside(target, result.root)
  })
  const advice = buildSpaceAdvice({ candidates: result.cancelled ? [] : result.adviceCandidates, apps: scopedApps, drive: disk.letter, actionContext, ...preferences })
  if (!result.cancelled) {
    for (const item of advice.items) if (item.itemType === 'file' && item.canTrash) {
      const decision = fileActionPolicy(item, actionContext)
      if (!decision.canDelete) Object.assign(item, { canTrash: false, action: 'blocked', impact: decision.reason })
    }
    const byId = new Map(advice.items.map(item => [item.id, item]))
    for (const group of advice.groups) {
      group.items = group.items.map(item => byId.get(item.id) || item)
      if (['priority', 'confirm'].includes(group.key)) group.items = group.items.filter(item => item.itemType !== 'file' || item.canTrash)
      group.bytes = group.items.reduce((sum, item) => sum + (item.bytes || 0), 0)
    }
  }
  if (capacityScans.get(event.sender.id) !== session || event.sender.isDestroyed()) throw new Error('统计已被新的操作替换。')
  if (session.controller.signal.aborted) { result.cancelled = true; result.partial = true; advice.items = []; advice.groups = [] }
  for (const [token, manifest] of spaceAdviceManifests) {
    if (manifest.ownerId === event.sender.id || manifest.expiresAt < Date.now()) spaceAdviceManifests.delete(token)
  }
  const adviceToken = randomUUID()
  const capacityToken = randomUUID()
  for (const [token, manifest] of capacityManifests) {
    if (manifest.ownerId === event.sender.id || manifest.expiresAt < Date.now()) disposeCapacityManifest(token)
  }
  capacityManifests.set(capacityToken, {
    ownerId: event.sender.id,
    expiresAt: Date.now() + 30 * 60 * 1000,
    handle: session.handle,
    drive: disk.letter,
    largeResult: capacityLargeSnapshot(result, disk.letter, { lazyRecognition: true }),
    timer: setTimeout(() => disposeCapacityManifest(capacityToken), 30 * 60 * 1000)
  })
  spaceAdviceManifests.set(adviceToken, {
    ownerId: event.sender.id,
    drive: disk.letter,
    expiresAt: Date.now() + 30 * 60 * 1000,
    items: advice.items,
    preferenceError: advice.preferenceError
  })
  const { adviceCandidates, largeCandidates, candidateStats, ...publicResult } = result
  return {
    ...publicResult,
    drive: disk,
    wholeDrive,
    usedSpaceDifference: wholeDrive ? disk.usedBytes - result.bytes : null,
    adviceToken,
    capacityToken,
    treeCompacted: true,
    advice: publicSpaceAdvice(advice)
  }
}

ipcMain.handle('trashvoid:scan-capacity', async (event, { drive, root: selectedRoot, scanId }) => {
  const root = await selectedScanRoot(selectedRoot, require('./scanner').normalizeDriveLetter(drive))
  const previous = capacityScans.get(event.sender.id)
  previous?.controller.abort(); await previous?.handle?.dispose()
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
    const [adviceContext, preferences, installedSoftware] = await waitForTask(() => Promise.all([fileActionContext(), advicePreferenceSnapshot(), ensureInstalledSoftwareIndex()]), session.controller.signal)
    if (session.controller.signal.aborted) throw new Error('统计已停止。')
    return await unifiedIndex.run({ label: '空间统计', owner: event.sender.id, root, scopes: [root], signal: session.controller.signal, onProgress: sendProgress }, async (indexed, taskSignal) => {
      const release = unifiedIndex.retain(indexed)
      try {
    session.handle = createCapacitySession(root, { signal: taskSignal, onProgress: sendProgress,
      workerData: { indexFilename: indexed.filename, adviceContext, keptKeys: preferences.keptItems.map(item => item.key), installedSoftware, storageRoots: storageRoots() } })
    const result = await session.handle.result
    if (taskSignal.aborted || result.cancelled) {
      await session.handle.dispose()
      throw Object.assign(Error('本次范围统计已停止。'), { code: 'ABORT_ERR' })
    }
    return await capacityResponse(event, result, disk, session)
    } catch (error) { await session.handle?.dispose(); throw error
    } finally { release() }
    })
  } catch (error) {
    await session.handle?.dispose()
    if (session.controller.signal.aborted && session.root) {
      const latest = unifiedStates.get(session.root) || {}
      return { drive: disk || { letter: session.root.slice(0, 2) }, root: session.root, files: latest.files || 0, directories: latest.directories || 0, bytes: 0, unreadable: latest.unreadable || 0,
        linksSkipped: latest.linksSkipped || 0, duplicateLinks: 0, rootCount: 0, roots: [], issues: [], partial: true, cancelled: true,
        scannedAt: new Date().toISOString(), wholeDrive: false, usedSpaceDifference: null, advice: { groups: [], items: [] }, stopReason: '本次范围统计已停止，后台读取已结束。没有生成可展开目录或清理建议。' }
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
ipcMain.handle('trashvoid:trash-space-advice', async (event, { token, itemId }) => {
  const manifest = spaceAdviceManifests.get(token)
  if (!manifest || manifest.ownerId !== event.sender.id || manifest.expiresAt < Date.now()) {
    throw new Error('清除建议已经过期，请重新完整统计')
  }
  const item = manifest.items.find(candidate => candidate.id === itemId)
  if (item?.kept || manifest.preferenceError) throw new Error('这个项目已保留或保留清单无法读取，未删除文件。')
  if (adviceItemBusy(item?.preferenceKey)) throw new Error('该文件正在处理中。')
  manifest.processing ||= new Set()
  manifest.processing.add(itemId)
  try {
  const kept = await getAdvicePreferenceStore().list()
  if (kept.some(record => record.key === item?.preferenceKey)) throw new Error('这个项目已保留，未删除文件。')
  const context = await fileActionContext()
  const target = await validateAdviceDeletion(item, context.exclusions, context.apps)
  await trashItem(target)
  manifest.items = manifest.items.filter(candidate => candidate.id !== itemId)
  await invalidateFileState()
  return { success: true, itemId, bytes: item.bytes }
  } finally { manifest.processing.delete(itemId) }
})
ipcMain.handle('trashvoid:list-space-advice-kept', () => getAdvicePreferenceStore().list())
ipcMain.handle('trashvoid:keep-space-advice', async (event, { token, itemId } = {}) => {
  const manifest = spaceAdviceManifests.get(token)
  if (!manifest || manifest.ownerId !== event.sender.id || manifest.expiresAt <= Date.now()) throw new Error('建议已过期，请重新统计后再保留。')
  const item = manifest.items.find(row => row.id === itemId && ['trash', 'trash-after-confirm', 'uninstall'].includes(row.action))
  if (!item || adviceItemBusy(item.preferenceKey)) throw new Error('项目不可保留或正在处理中。')
  manifest.processing ||= new Set()
  manifest.processing.add(itemId)
  try {
    const records = await getAdvicePreferenceStore().keep(item)
    for (const state of spaceAdviceManifests.values()) for (const row of state.items) if (row.preferenceKey === item.preferenceKey) row.kept = true
    return records
  } finally { manifest.processing.delete(itemId) }
})
const restoreSpaceAdvice = createAdviceRestorer({
  preferences: { list: () => getAdvicePreferenceStore().list(), restore: key => getAdvicePreferenceStore().restore(key) },
  manifests: spaceAdviceManifests, loadApps: () => listInstalledApps({ measureDirectories: false }),
  loadContext: fileActionContext, enrich: rows => enrichRecognitionRows(rows), isBusy: adviceItemBusy
})
ipcMain.handle('trashvoid:restore-space-advice', (event, input) => typeof input === 'string'
  ? restoreSpaceAdvice(input, null, event.sender.id)
  : restoreSpaceAdvice(input?.key, input?.token, event.sender.id))
const { createAiService } = require('./ai-explainer')
let aiService
function getAiService() {
  return aiService ||= createAiService({ directory: app.getPath('userData'), encryption: require('electron').safeStorage,
    prepareRecognition: ensureInstalledSoftwareIndex })
}
ipcMain.handle('trashvoid:ai-settings', () => getAiService().settings())
ipcMain.handle('trashvoid:ai-save', (_event, input) => getAiService().save(input))
ipcMain.handle('trashvoid:ai-save-search', (_event, input) => getAiService().saveSearch(input))
ipcMain.handle('trashvoid:ai-test-search', () => getAiService().testSearch())
ipcMain.handle('trashvoid:ai-set-enabled', (_event, { enabled, consentScope }) => getAiService().setEnabled(enabled, consentScope))
ipcMain.handle('trashvoid:ai-preview', (_event, target) => getAiService().preview(target))
ipcMain.handle('trashvoid:ai-analyze', (_event, target) => getAiService().analyze(String(target || '')))
function applicationForAi(event, id) {
  const manifest = softwareManifests.get(event.sender.id)
  if (!manifest || manifest.expiresAt < Date.now()) throw new Error('应用身份已过期，请刷新应用列表。')
  const application = manifest.items.find(item => item.id === id && item.identityVerified === true)
  if (!application) throw new Error('只能分析已由 Windows 登记的应用，请刷新应用列表。')
  return application
}
ipcMain.handle('trashvoid:ai-preview-application', (event, id) =>
  getAiService().previewApplication(applicationForAi(event, id)))
ipcMain.handle('trashvoid:ai-analyze-application', (event, id) =>
  getAiService().analyzeApplication(applicationForAi(event, id)))
ipcMain.handle('trashvoid:ai-test', () => getAiService().analyze('', true))
ipcMain.handle('trashvoid:save-explanation-feedback', (_event, { snapshot, dimension, verdict }) =>
  getFeedbackStore().save(snapshot, dimension, verdict))
ipcMain.handle('trashvoid:explanation-feedback-summary', () => getFeedbackStore().summary())
ipcMain.handle('trashvoid:open-ai-source', (_event, target) => {
  const url = webUrl(target)
  if (!url || new URL(url).protocol !== 'https:') throw new Error('无效的来源链接')
  return shell.openExternal(url)
})
const { searchLocal, validateSearchDeletion } = require('./local-search')
const searches = new Map()
const { createFileInspector } = require('./file-inspector')
const fileInspector = createFileInspector({
  trashItem: target => trashItem(target),
  listRegisteredApps: () => residueRegistry.registeredApps(),
  exclusions: () => listCleanupExclusions(app.getPath('userData')),
  prepareRecognition: ensureInstalledSoftwareIndex,
  recognize: require('./file-read-session').recognizeInWorker, storageRoots
})
const inspectionPickers = new Map()
ipcMain.handle('trashvoid:ai-auto-explain', (event, input) => {
  const id = typeof input === 'string' ? input : input?.id
  const options = typeof input === 'string' ? {} : { searchTerm: input?.searchTerm }
  return getAiService().analyzeAutomatic(fileInspector.inspectionSnapshot(id, event.sender.id).path, options)
})
ipcMain.handle('trashvoid:inspect-file', (event, input) => fileInspector.inspect(typeof input === 'string' ? input : input?.target, event.sender.id, input?.requestId))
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
    return await fileInspector.inspect(selection.filePaths[0], ownerId, requestId)
  } finally { if (inspectionPickers.get(ownerId) === requestId) inspectionPickers.delete(ownerId) }
})
ipcMain.handle('trashvoid:trash-inspected-file', async (event, id) => {
  const result = await fileInspector.trash(id, event.sender.id)
  await invalidateFileState()
  return result
})
ipcMain.handle('trashvoid:search-local', async (event, { query, drive, options = {} }) => {
  const root = await selectedScanRoot(options.root, drive ? require('./scanner').normalizeDriveLetter(drive) : undefined)
  const previous = searches.get(event.sender.id)
  previous?.controller.abort(); await previous?.dispose?.().catch(() => {})
  const session = { token: randomUUID(), controller: new AbortController(), items: [], expires: Date.now() + 1800000 }
  searches.set(event.sender.id, session)
  const roots = [root]
  monitorForegroundTasks++
  const progress = value => {
    if (searches.get(event.sender.id) === session && !event.sender.isDestroyed()) event.sender.send('trashvoid:search-progress', value)
  }
  const result = await unifiedIndex.run({ label: '搜索', owner: event.sender.id, root, scopes: roots, signal: session.controller.signal,
    onProgress: value => progress({ ...value, checked: value.files || 0, found: 0, items: [] }) }, (_snapshot, taskSignal) =>
    searchLocal(roots, query, taskSignal, progress, options, { fileContext: async () => { await ensureInstalledSoftwareIndex(); return fileActionContext() } }))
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
ipcMain.handle('trashvoid:cancel-search', event => searches.get(event.sender.id)?.controller.abort())
ipcMain.handle('trashvoid:trash-search', async (event, id) => {
  const session = searches.get(event.sender.id)
  if (!session || session.expires < Date.now()) throw new Error('搜索结果已过期，请重新搜索')
  const item = session.items.find(item => item.id === id)
  const context = await fileActionContext()
  const target = await validateSearchDeletion(item, context.exclusions, context.apps)
  fileOperations.assertHeld()
  await assertLocalStoragePath(target)
  await trashItem(target)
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

  function getScanCachePath() {
    return path.join(app.getPath('userData'), scanCacheFilename)
  }

  async function saveScanCache(result) {
    try {
      if (result.indexedCleanup) { await clearScanCache(); return }
      if (result.cleanupGroups.reduce((count, group) => count + group.items.length, 0) > 10000) {
        await clearScanCache()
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
    } catch {
      // A scan should still be usable when the local cache cannot be written.
    }
  }

  async function clearScanCache() {
    try {
      await fs.unlink(getScanCachePath())
    } catch (error) {
      if (error.code !== 'ENOENT') throw error
    }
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

      return {
        ...filteredResult,
        scanToken: createScanToken(filteredResult),
        cached: true,
        cachedAt: payload.savedAt || null
      }
    } catch {
      return null
    }
  }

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
    fileOperations.assertHeld()
    if (storageContext(targetPath)) throw new Error('同步盘或网络盘内容不能在这里直接清理，请在对应服务中处理。')
    await assertLocalStoragePath(targetPath)
    try {
      await shell.trashItem(targetPath)
      await unifiedIndex.forgetMissing(targetPath).catch(() => {})
      return
    } catch (primaryError) {
      try {
        await recycleWithWindowsFallback(targetPath)
        await unifiedIndex.forgetMissing(targetPath).catch(() => {})
      } catch (fallbackError) {
        fallbackError.cause = primaryError
        throw fallbackError
      }
    }
  }

ipcMain.handle('trashvoid:list-drives', () => listDrives())
ipcMain.handle('trashvoid:load-scan-cache', () => loadScanCache())
ipcMain.handle('trashvoid:list-cleanup-exclusions', () => listCleanupExclusions(app.getPath('userData')))
ipcMain.handle('trashvoid:add-cleanup-exclusion', async (_event, targetPath) => {
  const items = await addCleanupExclusion(app.getPath('userData'), targetPath)
  await clearScanCache()
  return items
})
ipcMain.handle('trashvoid:remove-cleanup-exclusion', async (_event, targetPath) => {
  const items = await removeCleanupExclusion(app.getPath('userData'), targetPath)
  await clearScanCache()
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
  await clearScanCache()
  return result
})
ipcMain.handle('trashvoid:rollback-rule-update', async () => {
  if (activeScans.size > 0) return { status: 'busy' }
  const result = await rollbackRulePackage(app.getPath('userData'), app.getVersion())
  if (result.status === 'rolled-back') {
    scanManifests.clear()
    await clearScanCache()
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
  validateDeletion: validateSearchDeletion, trashItem, onChanged: invalidateFileState
})
const derivedRecordTimer = setInterval(() => expireDerivedRecords().catch(() => {}), 60000)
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
    return unifiedIndex.run({ label: '大文件', owner: event.sender.id, root, scopes: [root], signal }, async (_snapshot, taskSignal) => {
      await ensureInstalledSoftwareIndex()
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
  const [apps, exclusions] = await Promise.all([residueRegistry.registeredApps(), listCleanupExclusions(app.getPath('userData'))])
  const result = await unifiedIndex.run({ label: '重复文件', owner: event.sender.id, root, scopes: [root], signal }, (_snapshot, taskSignal) =>
    findDuplicates(drive, { roots: [root], signal: taskSignal, context: { apps, exclusions } }))
  if (signal.aborted) throw new Error('扫描已停止。')
  for (const group of result.groups) group.copies = group.copies.map(copy => ({ ...copy, canDelete: canOfferLargeDeletion(copy, apps, exclusions) }))
  for (const [key, manifest] of duplicateManifests) if (manifest.ownerId === event.sender.id || manifest.expiresAt < Date.now()) { await manifest.dispose?.().catch(() => {}); duplicateManifests.delete(key) }
  const token = randomUUID()
  duplicateManifests.set(token, { ownerId: event.sender.id, drive, scopes: [root], scannedAt: new Date().toISOString(), partial: result.partial,
    total: result.total ?? result.groups.length, expiresAt: Date.now() + 30 * 60 * 1000, groups: result.groups, loadPage: result.loadPage, loadCopies: result.loadCopies, execute: result.execute, dispose: result.dispose })
  const { loadPage, loadCopies, execute, dispose, ...publicResult } = result
  return { ...publicResult, token, groups: result.groups.map(publicDuplicate) }
}))
ipcMain.handle('trashvoid:duplicates-page', async (event, { token, offset }) => {
  const plan = duplicateManifests.get(token)
  if (!plan || plan.ownerId !== event.sender.id || plan.expiresAt < Date.now() || !plan.loadPage) throw Error('重复文件结果已失效，请重新查找。')
  const result = await plan.loadPage(Math.max(0, Number.isSafeInteger(offset) ? offset : 0))
  plan.groups = result.groups
  return { ...result, groups: result.groups.map(publicDuplicate) }
})
ipcMain.handle('trashvoid:duplicate-copies-page', async (event, { token, groupId, offset }) => {
  const plan = duplicateManifests.get(token)
  if (!plan || plan.ownerId !== event.sender.id || plan.expiresAt < Date.now() || !plan.loadCopies) throw Error('重复文件结果已失效，请重新查找。')
  const loaded = await plan.loadCopies(groupId, Math.max(0, Number.isSafeInteger(offset) ? offset : 0))
  const [apps, exclusions] = await Promise.all([residueRegistry.registeredApps(), listCleanupExclusions(app.getPath('userData'))])
  return { ...loaded, copies: loaded.copies.map(copy => { const { mtimeMs, fileIdentity, ...value } = copy; return { ...value, canDelete: canOfferLargeDeletion(copy, apps, exclusions) } }) }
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
    residueManager.invalidate()
    scanManifests.clear()
    for (const plan of indexedCleanupPlans.values()) await unifiedIndex.removeAnalysis(plan.filename).catch(() => {})
    indexedCleanupPlans.clear()
    for (const search of searches.values()) { search.controller.abort(); await search.dispose?.().catch(() => {}) }
    searches.clear()
    for (const plan of duplicateManifests.values()) await plan.dispose?.().catch(() => {})
    duplicateManifests.clear()
    await largeFileManager.clear()
    for (const token of capacityManifests.keys()) disposeCapacityManifest(token)
    spaceAdviceManifests.clear()
    if (mainWindow && !mainWindow.webContents.isDestroyed()) mainWindow.webContents.send('trashvoid:files-changed')
    await clearScanCache().catch(() => {})
}
const residueRegistry = createWindowsResidueAdapter()
const uninstallHistory = createUninstallHistoryStore({ directory: () => path.join(app.getPath('userData'), 'uninstall-history'), encryption: require('electron').safeStorage })
const residueManager = createUninstallResidueManager({
  registry: residueRegistry,
  store: createRecoveryStore({ directory: () => path.join(app.getPath('userData'), 'uninstall-recovery'), encryption: require('electron').safeStorage }),
  listRegisteredApps: () => residueRegistry.registeredApps(), listExclusions: () => listCleanupExclusions(app.getPath('userData')),
  trashItem, captureRecycleBinState, findNewRecycleItems, restoreRecycleBinItems,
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
  onRemoved: async job => { await uninstallHistory.remember(job); if (job.record?.location) await unifiedIndex.forgetMissing(job.record.location).catch(() => {}) },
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
  } else if (reference.source === 'advice') {
    const manifest = spaceAdviceManifests.get(reference.token)
    if (manifest && !manifest.preferenceError && manifest.ownerId === event.sender.id && manifest.expiresAt > Date.now()) selected = manifest.items.find(item => item.id === reference.id && !item.kept && item.itemType === 'app' && item.action === 'uninstall')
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
ipcMain.handle('trashvoid:get-recycle-bin-info', async (_event, retentionDays) => {
  const snapshot = await getRecycleBinSnapshot(retentionDays)
  const { items, cutoffMs, ...info } = snapshot
  for (const [existingToken, manifest] of recycleManifests) {
    if (manifest.expiresAt < Date.now()) recycleManifests.delete(existingToken)
  }
  const token = items.length > 0 ? randomUUID() : null
  if (token) {
    recycleManifests.set(token, {
      expiresAt: Date.now() + 10 * 60 * 1000,
      retentionDays: snapshot.retentionDays,
      items
    })
  }
  return { ...info, token }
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
ipcMain.handle('trashvoid:list-memory-processes', () => listMemoryProcesses())
ipcMain.handle('trashvoid:open-task-manager', () => {
  const child = execFile('taskmgr.exe', [], { detached: true, windowsHide: false })
  child.unref()
  return true
})
ipcMain.handle('trashvoid:find-leftovers', (event, input = {}) => runAdvancedScan(event, 'leftovers', async signal => {
  const root = await selectedScanRoot(input.root, input.drive ? require('./scanner').normalizeDriveLetter(input.drive) : undefined)
  const [registered, packaged, exclusions] = await Promise.all([residueRegistry.registeredApps(), listWindowsAppxApps(), listCleanupExclusions(app.getPath('userData'))])
  const history = await uninstallHistory.list().catch(() => ({ records: [], warnings: ['卸载记录未能读取；旧目录只供查看，未开放删除。'] }))
  const result = await unifiedIndex.run({ label: '旧目录检查', owner: event.sender.id, root, scopes: [root], signal }, (_snapshot, taskSignal) =>
    findHistoricalLeftovers({ registered: [...registered, ...packaged], tracked: history.records, exclusions, roots: [root], signal: taskSignal }))
  return { ...result, warnings: [...history.warnings, ...result.warnings] }
}))
ipcMain.handle('trashvoid:trash-duplicates', async (event, { token, groupId, keepPath }) => {
  const manifest = duplicateManifests.get(token)
  if (!manifest || manifest.ownerId !== event.sender.id || manifest.expiresAt < Date.now()) return { results: [], count: 0, bytes: 0, status: 'expired' }
  if (manifest.execute) {
    const [apps, exclusions] = await Promise.all([residueRegistry.registeredApps(), listCleanupExclusions(app.getPath('userData'))])
    const result = await manifest.execute(groupId, keepPath, trashItem, { apps, exclusions })
    if (result.count) await invalidateFileState()
    return result
  }
  const group = manifest.groups.find((item) => item.id === groupId)
  if (!group || !Array.isArray(group.files) || group.files.length < 2) return { results: [], count: 0, bytes: 0, status: 'invalid' }
  if (group.processing) throw new Error('这组副本正在处理中。')
  group.processing = true
  try {
    const [apps, exclusions] = await Promise.all([residueRegistry.registeredApps(), listCleanupExclusions(app.getPath('userData'))])
    const checkedGroup = { ...group, copies: group.copies.map(copy => ({ ...copy, canDelete: canOfferLargeDeletion(copy, apps, exclusions) })) }
    const result = await trashDuplicateGroup(checkedGroup, keepPath, trashItem, { exclusions, apps })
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
ipcMain.handle('trashvoid:get-schedule-history', () => getScheduleHistory(app.getPath('userData')))
ipcMain.handle('trashvoid:set-schedule', (_event, config) => saveSchedule({
  userDataPath: app.getPath('userData'),
  appPath: app.getAppPath(),
  isPackaged: app.isPackaged,
  config
}))
ipcMain.handle('trashvoid:show-item-in-folder', (_event, targetPath) => {
  if (typeof targetPath !== 'string' || !path.isAbsolute(targetPath)) return false
  shell.showItemInFolder(targetPath)
  return true
})
ipcMain.handle('trashvoid:open-application-by-name', async (_event, request) => {
  const payload = typeof request === 'string' ? { name: request, open: true } : (request || {})
  const name = payload.name
  const wanted = String(name || '').toLowerCase()
  const apps = await listInstalledApps({ measureDirectories: false })
  const candidates = apps.filter((item) => {
    const text = `${item.name || ''} ${item.productName || ''}`.toLowerCase()
    return wanted === '微信'
      ? (/微信|weixin|wechat/.test(text) && !/企业微信|开发者工具|wechat.?devtools/.test(text))
      : /^(qq|腾讯qq)(\s|$)/i.test(text)
  })
  const match = candidates.find((item) => wanted === '微信' ? /^微信$|^weixin$|^wechat$/i.test(String(item.name || '').trim()) : /^qq$|^腾讯qq$/i.test(String(item.name || '').trim())) || candidates[0]
  const target = match?.executablePath || (/\.exe$/i.test(String(match?.location || '')) ? match.location : '')
  if (!target) return { status: 'not-found' }
  if (payload.open === false) return { status: 'ready', name: match.name }
  const error = await shell.openPath(target)
  return error ? { status: 'failed', reason: error } : { status: 'opened', name: match.name }
})
ipcMain.handle('trashvoid:open-windows-storage-settings', () => openWindowsStorageSettings({ openExternal: uri => shell.openExternal(uri) }))
ipcMain.handle('trashvoid:open-recycle-bin', async () => {
  if (process.platform !== 'win32') return false
  const explorerPath = process.env.SystemRoot
    ? path.join(process.env.SystemRoot, 'explorer.exe')
    : 'explorer.exe'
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
  const restoredIds = new Set(result.results.filter(item => ['restored', 'partial'].includes(item.status)).map(item => item.id))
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
        indexedCleanupPlans.delete(token); await unifiedIndex.removeAnalysis(plan.filename).catch(() => {})
      }
      indexedCleanupPlans.set(scanToken, { ...result.indexedCleanup, ownerId: event.sender.id, expiresAt: Date.now() + 30 * 60000 })
      result.indexedCleanup = { token: scanToken, summary: result.indexedCleanup.summary }
    }
    await saveScanCache(result)
    return { ...result, scanToken }
  } finally {
    if (activeScans.get(scanKey) === controller) activeScans.delete(scanKey)
  }
})
ipcMain.handle('trashvoid:cleanup', async (event, { scanToken, itemIds, allowCaution }) => {
  const manifest = scanManifests.get(scanToken)
  if (!manifest || manifest.expiresAt < Date.now()) {
    scanManifests.delete(scanToken)
    return { results: [], count: 0, bytes: 0, status: 'expired' }
  }

  const requestedIds = new Set(Array.isArray(itemIds) ? itemIds : [])
  const exclusions = await listCleanupExclusions(app.getPath('userData'))
  const items = filterCleanupItems(
    manifest.items.filter((item) => requestedIds.has(item.id)),
    exclusions
  )
  try {
    const cleanupStartedAt = Date.now()
    const recycleBefore = await captureRecycleBinState().catch(() => null)
    const sendProgress = (progress) => {
      if (!event.sender.isDestroyed()) {
        event.sender.send('trashvoid:cleanup-progress', progress)
      }
    }
    sendProgress({ completed: 0, total: items.length, name: '', status: 'running' })
    const result = await withDiskSpaceChange(items.map(item => item.root), () => trashReviewedItems(items, {
      trashSafeItems,
      trashItem,
      listRunningProcessNames,
      listRunningServiceNames
    }, { allowCaution: allowCaution === true, onProgress: sendProgress, exclusions }), readDriveStatsAsync)
    let restoreToken = null
    let restoreCount = 0
    if (recycleBefore) {
      const trashedPaths = result.results.flatMap(item => Array.isArray(item.trashedPaths) ? item.trashedPaths : [])
      const restorableItems = await findNewRecycleItems(trashedPaths, recycleBefore, { deletedAfterMs: cleanupStartedAt }).catch(() => [])
      if (restorableItems.length) {
        restoreToken = randomUUID()
        restoreCount = restorableItems.length
        restoreManifests.set(restoreToken, {
          ownerId: event.sender.id,
          expiresAt: Date.now() + 30 * 60 * 1000,
          items: restorableItems
        })
      }
    }
    await invalidateFileState()
    return {
      count: Number(result.count) || 0,
      bytes: Number(result.bytes) || 0,
      failed: Number(result.failed) || 0,
      results: Array.isArray(result.results) ? result.results.map(({ trashedPaths, ...item }) => item) : [],
      restoreToken,
      restoreCount,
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
  }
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
ipcMain.handle('trashvoid:cleanup-indexed', async (event, { token, selection, allowCaution = false }) => {
  const plan = ownedCleanupPlan(event, token)
  const { cleanupSummary, executeCleanupPlan } = require('./indexed-cleanup')
  const chosen = cleanupSummary(plan.filename, plan.rules, selection)
  if (chosen.cautionCount && allowCaution !== true) throw Error('需确认项目必须先确认处理影响。')
  indexedCleanupPlans.delete(token)
  const cleanupStartedAt = Date.now(), recycleBefore = await captureRecycleBinState().catch(() => null)
  const result = await withDiskSpaceChange(plan.rules.map(rule => rule.root), () => executeCleanupPlan(plan.filename, plan.rules, selection, allowCaution === true, {
    onProgress: value => { if (!event.sender.isDestroyed()) event.sender.send('trashvoid:cleanup-progress', value) },
    clean: async (items, options) => trashReviewedItems(items, { trashSafeItems, trashItem, listRunningProcessNames, listRunningServiceNames }, { ...options, exclusions: await listCleanupExclusions(app.getPath('userData')) })
  }), readDriveStatsAsync)
  let restoreToken = null, restoreCount = 0
  if (recycleBefore && result.count) {
    let db, paths = (result.unsavedResults || result.results).flatMap(value => value.status === 'trashed' ? value.trashedPaths || [value.path] : [])
    try { db = require('./indexed-analysis-store').openAnalysis(plan.filename); paths.push(...db.prepare('SELECT payload FROM results LIMIT 10000').all().flatMap(row => { const value = JSON.parse(row.payload); return value.status === 'trashed' ? value.trashedPaths || [value.path] : [] })) }
    catch { result.warning ||= '清理已完成，但本次快速还原记录未能全部保存。需要恢复时请到系统回收站查看。' }
    finally { db?.close() }
    const restorable = await findNewRecycleItems(paths, recycleBefore, { deletedAfterMs: cleanupStartedAt }).catch(() => [])
    if (restorable.length) { restoreToken = randomUUID(); restoreCount = restorable.length; restoreManifests.set(restoreToken, { ownerId: event.sender.id, expiresAt: Date.now() + 30 * 60000, items: restorable }) }
  }
  const resultsToken = result.persistenceFailed ? null : randomUUID()
  if (resultsToken) indexedCleanupResults.set(resultsToken, { filename: plan.filename, ownerId: event.sender.id, expiresAt: Date.now() + 30 * 60000 })
  await invalidateFileState()
  const { unsavedResults, persistenceFailed, ...publicResult } = result
  return { ...publicResult, results: result.results.map(({ trashedPaths, ...row }) => row), resultsToken, restoreToken, restoreCount }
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
  mainWindow = window
  const ownerId = window.webContents.id

  if (!app.isPackaged) {
    const devUrl = process.env.VITE_DEV_SERVER_URL || 'http://127.0.0.1:5173'
    mainWindow.loadURL(devUrl)
  } else {
    mainWindow.loadFile(path.join(__dirname, '../dist/index.html'))
  }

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
    for (const [token, manifest] of spaceAdviceManifests) if (manifest.ownerId === ownerId) spaceAdviceManifests.delete(token)
    for (const [key, controller] of advancedScans) if (controller.ownerId === ownerId) { controller.abort(); advancedScans.delete(key) }
    for (const [key, controller] of activeScans) if (controller.ownerId === ownerId) { controller.abort(); activeScans.delete(key) }
    const search = searches.get(ownerId)
    search?.controller.abort(); search?.dispose?.().catch(() => {}); searches.delete(ownerId)
    for (const [token, manifest] of duplicateManifests) if (manifest.ownerId === ownerId) { manifest.dispose?.().catch(() => {}); duplicateManifests.delete(token) }
    for (const map of [indexedCleanupPlans, indexedCleanupResults]) for (const [token, plan] of map) if (plan.ownerId === ownerId) {
      map.delete(token); unifiedIndex.removeAnalysis(plan.filename).catch(() => {})
    }
    fileInspector.releaseOwner(ownerId); largeFileManager.releaseOwner(ownerId)
    if (mainWindow === window) { mainWindow = null; scanManifests.clear() }
    if (closingMainWindow === window) closingMainWindow = null
    if (pendingWindowOpen && !backgroundMonitor?.isQuitting()) { pendingWindowOpen = false; showMainWindow() }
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
  clearInterval(derivedRecordTimer)
  for (const controller of [...activeScans.values(), ...advancedScans.values()]) controller.abort()
  const stops = []
  for (const session of capacityScans.values()) { session.controller.abort(); if (session.handle) stops.push(session.handle.dispose()) }
  for (const token of capacityManifests.keys()) stops.push(disposeCapacityManifest(token))
  for (const session of searches.values()) { session.controller.abort(); if (session.dispose) stops.push(session.dispose()) }
  for (const manifest of duplicateManifests.values()) if (manifest.dispose) stops.push(manifest.dispose())
  stops.push(fileInspector.dispose())
  stops.push(largeFileManager.clear(), diskMonitor?.dispose(), unifiedIndex.dispose())
  const results = await Promise.allSettled(stops)
  const failure = results.find(result => result.status === 'rejected')
  if (failure) throw failure.reason
}
app.on('before-quit', event => {
  if (!quitBarrier.beforeQuit(event)) return
  backgroundMonitor?.beforeQuit(event)
})
app.on('will-quit', () => { clearInterval(derivedRecordTimer); backgroundMonitor?.dispose() })
async function recordScheduledRun(entry) {
  // Skipped and completed runs may arrive from different processes at once.
  for (let attempt = 0; ; attempt++) {
    try { return await scheduleHistoryWrites.run(() => recordScheduleRun(app.getPath('userData'), entry)) }
    catch (error) {
      if (error.code !== 'TV_OPERATION_BUSY' || attempt >= 9) throw error
      await new Promise(resolve => setTimeout(resolve, 100))
    }
  }
}

if (!lockGuiInstance(app, { scheduled: process.argv.includes('--scheduled-clean'), window: () => mainWindow === closingMainWindow ? null : mainWindow, restoreWindow: showMainWindow })) {
  // No window and no file operation in a second interactive instance.
} else app.whenReady().then(async () => {
  await initializeRuleUpdates(app.getPath('userData'), app.getVersion())
  // Warm the recognition index in the background. Reading Windows install records costs a
  // subprocess round-trip, so it must never sit in front of the window or a scheduled run;
  // every scan and inspector call already waits for it when the index is still empty.
  ensureInstalledSoftwareIndex().catch(() => {})
  if (process.argv.includes('--scheduled-clean')) {
    const driveArg = process.argv[process.argv.indexOf('--scheduled-clean') + 1] || 'C:'
    runScheduledCleanup(driveArg, {
      withOperation: task => fileOperations.run(task),
      readConfig: () => readScheduleConfig(app.getPath('userData')),
      scan: async drive => {
        await refreshStorageRoots({ force: true })
        const result = await scanDrive(drive)
        if (result.cleanupRuleError) throw Error('安全规则未能加载，定期清理未处理文件。')
        if (result.indexedCleanup) return result.indexedCleanup
        return filterCleanupItems(
        result.cleanupGroups.find((group) => group.key === 'safe')?.items || [],
        await listCleanupExclusions(app.getPath('userData'))
        )
      },
      clean: async (items, options) => {
        const clean = async (batch, extra = {}) => trashReviewedItems(batch, {
        trashSafeItems,
        trashItem,
        listRunningProcessNames,
        listRunningServiceNames
        }, { ...options, ...extra, exclusions: await listCleanupExclusions(app.getPath('userData')) })
        if (Array.isArray(items)) return clean(items)
        try { return await require('./indexed-cleanup').executeCleanupPlan(items.filename, items.rules, null, false, { clean }) }
        finally { await unifiedIndex.removeAnalysis(items.filename).catch(() => {}) }
      },
      record: recordScheduledRun
    })
      .catch(error => console.error('定期清理记录失败：', error.message))
      .finally(() => app.quit())
    return
  }

  guiInitialized = true
  createWindow()
  getBackgroundMonitor().start()
  getDiskMonitor().start()
  if (pendingWindowOpen) { pendingWindowOpen = false; showMainWindow() }
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

app.on('window-all-closed', async () => {
  await backgroundMonitor?.refresh()
  if (BrowserWindow.getAllWindows().length > 0) return
  if (backgroundMonitor?.keepAlive() || backgroundMonitor?.isQuitting()) return
  if (process.platform !== 'darwin') app.quit()
})
