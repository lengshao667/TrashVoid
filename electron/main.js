  const { app, BrowserWindow, dialog, ipcMain, shell } = require('electron')
  const { nativeImage } = require('electron')
  const { randomUUID } = require('node:crypto')
  const { execFile, spawn } = require('node:child_process')
  const { promisify } = require('node:util')
  const fs = require('node:fs/promises')
  const path = require('path')
const { listDrivesAsync: listDrives, readDriveStatsAsync, scanDrive } = require('./scanner')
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
  findLeftovers,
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
const { createApplicationIconEnricher } = require('./application-icons')
const { readWindowsShellIcons } = require('./windows-shell-icons')
const { createApplicationUninstaller, executePlan } = require('./application-uninstaller')
const { createUninstallResidueManager } = require('./uninstall-residue-manager')
const { createRecoveryStore } = require('./residue-recovery-store')
const { createWindowsResidueAdapter } = require('./windows-residue')
const { createLargeFileManager, canOfferLargeDeletion } = require('./large-file-manager')
const { readConfig: readScheduleConfig, getScheduleStatus, getScheduleHistory, recordScheduleRun, saveSchedule } = require('./schedule-manager')
const { runScheduledCleanup } = require('./scheduled-cleanup')
const { listRunningProcessNames, listRunningServiceNames } = require('./cleanup-rule-engine')
const { trashReviewedItems } = require('./cleanup-orchestrator')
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
const { createFeedbackStore } = require('./explanation-feedback')
const capacityScans = new Map()
const capacityManifests = new Map()
const spaceAdviceManifests = new Map()
let feedbackStore
async function fileActionContext() {
  try {
    const [apps, exclusions] = await Promise.all([residueRegistry.registeredApps(), listCleanupExclusions(app.getPath('userData'))])
    return { apps, exclusions }
  } catch { return { apps: null, exclusions: null } }
}
function getFeedbackStore() {
  return feedbackStore ||= createFeedbackStore(app.getPath('userData'))
}
function disposeCapacityManifest(token) {
  const manifest = capacityManifests.get(token)
  if (!manifest) return
  clearTimeout(manifest.timer); manifest.handle.dispose(); capacityManifests.delete(token)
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
  const advice = buildSpaceAdvice({ candidates: result.cancelled ? [] : result.adviceCandidates, apps, drive: disk.letter, actionContext })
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
    largeResult: capacityLargeSnapshot(result, disk.letter),
    timer: setTimeout(() => disposeCapacityManifest(capacityToken), 30 * 60 * 1000)
  })
  spaceAdviceManifests.set(adviceToken, {
    ownerId: event.sender.id,
    expiresAt: Date.now() + 30 * 60 * 1000,
    items: advice.items
  })
  const { adviceCandidates, largeCandidates, candidateStats, ...publicResult } = result
  return {
    ...publicResult,
    drive: disk,
    usedSpaceDifference: disk.usedBytes - result.bytes,
    adviceToken,
    capacityToken,
    treeCompacted: true,
    advice: publicSpaceAdvice(advice)
  }
}

ipcMain.handle('trashvoid:scan-capacity', async (event, { drive, scanId }) => {
  const previous = capacityScans.get(event.sender.id)
  previous?.controller.abort(); previous?.handle?.dispose()
  for (const [token, manifest] of capacityManifests) if (manifest.ownerId === event.sender.id) disposeCapacityManifest(token)
  const session = { controller: new AbortController(), scanId }
  capacityScans.set(event.sender.id, session)
  try {
    const disk = await readDriveStatsAsync(drive)
    if (session.controller.signal.aborted) throw new Error('统计已停止。')
    const root = `${disk.letter}\\`
    const sendProgress = progress => {
      if (!event.sender.isDestroyed() && capacityScans.get(event.sender.id) === session) {
        event.sender.send('trashvoid:capacity-progress', { ...progress, scanId })
      }
    }
    session.handle = createCapacitySession(root, { signal: session.controller.signal, onProgress: sendProgress })
    const result = await session.handle.result
    return await capacityResponse(event, result, disk, session)
  } catch (error) {
    session.handle?.dispose()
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
  return { path: targetPath, ...await manifest.handle.getPage(targetPath, offset, limit) }
})
ipcMain.handle('trashvoid:trash-space-advice', async (event, { token, itemId }) => {
  const manifest = spaceAdviceManifests.get(token)
  if (!manifest || manifest.ownerId !== event.sender.id || manifest.expiresAt < Date.now()) {
    throw new Error('清除建议已经过期，请重新完整统计')
  }
  const item = manifest.items.find(candidate => candidate.id === itemId)
  if (manifest.processing?.has(itemId)) throw new Error('该文件正在处理中。')
  manifest.processing ||= new Set()
  manifest.processing.add(itemId)
  try {
  const context = await fileActionContext()
  const target = await validateAdviceDeletion(item, context.exclusions, context.apps)
  await trashItem(target)
  manifest.items = manifest.items.filter(candidate => candidate.id !== itemId)
  await invalidateFileState()
  return { success: true, itemId, bytes: item.bytes }
  } finally { manifest.processing.delete(itemId) }
})
const { createAiService } = require('./ai-explainer')
let aiService
function getAiService() {
  return aiService ||= createAiService({ directory: app.getPath('userData'), encryption: require('electron').safeStorage })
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
  const url = new URL(target)
  if (url.protocol !== 'https:') throw new Error('无效的来源链接')
  return shell.openExternal(url.href)
})
const { searchLocal, validateSearchDeletion } = require('./local-search')
const searches = new Map()
const { createFileInspector } = require('./file-inspector')
const fileInspector = createFileInspector({
  trashItem: target => trashItem(target),
  listRegisteredApps: () => residueRegistry.registeredApps(),
  exclusions: () => listCleanupExclusions(app.getPath('userData'))
})
ipcMain.handle('trashvoid:ai-auto-explain', (event, input) => {
  const id = typeof input === 'string' ? input : input?.id
  const options = typeof input === 'string' ? {} : { searchTerm: input?.searchTerm }
  return getAiService().analyzeAutomatic(fileInspector.inspectionSnapshot(id, event.sender.id).path, options)
})
ipcMain.handle('trashvoid:inspect-file', (event, target) => fileInspector.inspect(target, event.sender.id))
ipcMain.handle('trashvoid:measure-folder-size', async (event, id) => {
  const { sender } = event
  const cancel = () => fileInspector.cancelFolderSize(id, sender.id)
  sender.once('destroyed', cancel)
  try {
    return await fileInspector.measureFolderSize(id, sender.id, progress => {
      if (!sender.isDestroyed()) sender.send('trashvoid:folder-size-progress', { id, ...progress })
      else cancel()
    })
  } finally { sender.removeListener('destroyed', cancel) }
})
ipcMain.handle('trashvoid:cancel-folder-size', (event, id) => fileInspector.cancelFolderSize(id, event.sender.id))
ipcMain.handle('trashvoid:select-inspection-target', async (event, folder) => {
  const selection = await dialog.showOpenDialog(mainWindow, {
    title: folder === true ? '选择要了解的文件夹' : '选择要了解的文件',
    properties: [folder === true ? 'openDirectory' : 'openFile']
  })
  if (selection.canceled || selection.filePaths.length !== 1) return null
  return fileInspector.inspect(selection.filePaths[0], event.sender.id)
})
ipcMain.handle('trashvoid:trash-inspected-file', async (event, id) => {
  const result = await fileInspector.trash(id, event.sender.id)
  await invalidateFileState()
  return result
})
ipcMain.handle('trashvoid:search-local', async (event, { query, drive, options = {} }) => {
  searches.get(event.sender.id)?.controller.abort()
  const session = { controller: new AbortController(), items: [], expires: Date.now() + 1800000 }
  searches.set(event.sender.id, session)
  const roots = (await listDrives()).filter(d => !drive || d.letter === drive).map(d => `${d.letter}\\`)
  const result = await searchLocal(roots, query, session.controller.signal, value => {
    if (searches.get(event.sender.id) === session && !event.sender.isDestroyed()) event.sender.send('trashvoid:search-progress', value)
  }, options, { fileContext: fileActionContext })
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
  await shell.trashItem(target)
  session.items = session.items.filter(item => item.id !== id)
  await invalidateFileState()
  return { success: true }
})
const scanManifests = new Map()
  const duplicateManifests = new Map()
  const leftoverManifests = new Map()
  const recycleManifests = new Map()
  const restoreManifests = new Map()
  const pendingRuleUpdates = new Map()
  const softwareManifests = new Map()
  const execFileAsync = promisify(execFile)
  let mainWindow = null
  const scanCacheFilename = 'last-scan.json'
  const scanCacheVersion = 19

  function getScanCachePath() {
    return path.join(app.getPath('userData'), scanCacheFilename)
  }

  async function saveScanCache(result) {
    try {
      const cachePath = getScanCachePath()
      await fs.mkdir(path.dirname(cachePath), { recursive: true })
      await fs.writeFile(cachePath, JSON.stringify({
        version: scanCacheVersion,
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
      if (payload?.version !== scanCacheVersion
        || payload?.ruleSetVersion !== getRuleUpdateStatus().version) return null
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
    for (const manifest of capacityManifests.values()) {
      if (manifest.ownerId === ownerId && manifest.drive === drive && manifest.expiresAt > Date.now() && manifest.handle.isLive()) return manifest.largeResult
    }
    return null
  },
  listExclusions: () => listCleanupExclusions(app.getPath('userData')),
  validateDeletion: validateSearchDeletion, trashItem, onChanged: invalidateFileState
})
ipcMain.handle('trashvoid:find-large-files', (event, input) => {
  const drive = typeof input === 'string' ? input : input?.drive
  if (input?.refresh === true) {
    for (const manifest of capacityManifests.values()) if (manifest.ownerId === event.sender.id && manifest.drive === drive) manifest.largeResult = null
  }
  return runAdvancedScan(event, 'large', signal => largeFileManager.find(drive, event.sender.id, { signal, refresh: input?.refresh === true }))
})
ipcMain.handle('trashvoid:trash-large-file', (event, { token, itemId } = {}) => largeFileManager.trash(token, itemId, event.sender.id))
ipcMain.handle('trashvoid:find-duplicates', (event, drive) => runAdvancedScan(event, 'duplicates', async signal => {
  const [result, apps, exclusions] = await Promise.all([findDuplicates(drive, { signal }), residueRegistry.registeredApps(), listCleanupExclusions(app.getPath('userData'))])
  if (signal.aborted) throw new Error('扫描已停止。')
  for (const group of result.groups) group.copies = group.copies.map(copy => ({ ...copy, canDelete: canOfferLargeDeletion(copy, apps, exclusions) }))
  for (const [key, manifest] of duplicateManifests) if (manifest.ownerId === event.sender.id || manifest.expiresAt < Date.now()) duplicateManifests.delete(key)
  const token = randomUUID()
  duplicateManifests.set(token, { ownerId: event.sender.id, expiresAt: Date.now() + 30 * 60 * 1000, groups: result.groups })
  return { ...result, token, groups: result.groups.map(({ hash, ...group }) => ({ ...group, copies: group.copies.map(({ mtimeMs, fileIdentity, ...copy }) => copy) })) }
}))
ipcMain.handle('trashvoid:get-report-data', (_event, drive) => getReportData(drive))
const attachApplicationIcons = createApplicationIconEnricher({ app, filesystem: fs, nativeImage, readWindowsArchitecture, readShellIcons: readWindowsShellIcons })
const applicationInventory = createApplicationInventory({
  listRegisteredApps, listWindowsAppxApps, listUserSoftware, decorate: attachApplicationIcons
})
function rememberApplicationInventory(event, snapshot) {
  if (snapshot.revision === applicationInventory.revision() && !event.sender.isDestroyed()) {
    softwareManifests.set(event.sender.id, { expiresAt: Date.now() + 30 * 60 * 1000, items: snapshot.items })
  }
  return { ...snapshot, items: snapshot.items.map(({ uninstallCommand, iconSource, appUserModelId, ...item }) => item) }
}
ipcMain.handle('trashvoid:application-inventory', async (event, options) =>
  rememberApplicationInventory(event, await applicationInventory.basic({ refresh: options?.refresh === true })))
ipcMain.handle('trashvoid:application-details', async event =>
  rememberApplicationInventory(event, await applicationInventory.details()))
ipcMain.handle('trashvoid:list-installed-apps', async (event) => {
  return rememberApplicationInventory(event, await applicationInventory.details()).items
})
async function invalidateApplicationState() {
    applicationInventory.invalidate()
    softwareManifests.clear()
    await invalidateFileState()
}
async function invalidateFileState() {
    scanManifests.clear()
    for (const token of capacityManifests.keys()) disposeCapacityManifest(token)
    spaceAdviceManifests.clear()
    if (mainWindow && !mainWindow.webContents.isDestroyed()) mainWindow.webContents.send('trashvoid:files-changed')
    await clearScanCache().catch(() => {})
}
const residueRegistry = createWindowsResidueAdapter()
const residueManager = createUninstallResidueManager({
  registry: residueRegistry,
  store: createRecoveryStore({ directory: () => path.join(app.getPath('userData'), 'uninstall-recovery'), encryption: require('electron').safeStorage }),
  listRegisteredApps: () => residueRegistry.registeredApps(), listExclusions: () => listCleanupExclusions(app.getPath('userData')),
  trashItem, captureRecycleBinState, findNewRecycleItems, restoreRecycleBinItems,
  operationBusy: () => applicationUninstaller.isBusy(), onChanged: invalidateApplicationState
})
const applicationUninstaller = createApplicationUninstaller({
  listRegisteredApps, listWindowsAppxApps,
  listRegisteredIdentities: () => residueRegistry.registeredApps(),
  launch: plan => executePlan(plan, { openExternal: uri => shell.openExternal(uri) }),
  captureResidue: record => residueManager.capture(record),
  inspectResidue: (record, baseline, owner, options) => residueManager.preview(record, baseline, owner, options),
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
    if (manifest && manifest.ownerId === event.sender.id && manifest.expiresAt > Date.now()) selected = manifest.items.find(item => item.id === reference.id && item.itemType === 'app' && item.action === 'uninstall')
  }
  if (!selected) throw new Error('应用列表已变化或过期，请在 TV 的应用管理中刷新后选择。')
  return selected
}
ipcMain.handle('trashvoid:prepare-application-uninstall', (event, reference) => {
  if (residueManager.busy()) throw new Error('残留清理或恢复正在进行，请稍候。')
  return applicationUninstaller.prepare(uninstallSelection(event, reference), event.sender.id)
})
ipcMain.handle('trashvoid:execute-application-uninstall', (event, token) => {
  if (residueManager.busy()) throw new Error('残留清理或恢复正在进行，请稍候。')
  return applicationUninstaller.execute(token, event.sender.id)
})
ipcMain.handle('trashvoid:application-uninstall-status', (event, { id, recheck } = {}) => applicationUninstaller.status(id, event.sender.id, recheck === true))
ipcMain.handle('trashvoid:application-uninstall-remainder', (event, id) => applicationUninstaller.remainder(id, event.sender.id))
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
  return deleteRecycleBinItems(manifest.items, {
    retentionDays: manifest.retentionDays,
    onProgress: (progress) => {
      if (!event.sender.isDestroyed()) event.sender.send('trashvoid:recycle-progress', progress)
    }
  })
})
ipcMain.handle('trashvoid:list-memory-processes', () => listMemoryProcesses())
ipcMain.handle('trashvoid:open-task-manager', () => {
  const child = execFile('taskmgr.exe', [], { detached: true, windowsHide: false })
  child.unref()
  return true
})
ipcMain.handle('trashvoid:find-leftovers', async event => {
  const items = await findLeftovers()
  const reviewed = []
  for (const item of items) {
    try { const { stat } = await inspectPlainPath(item.path, await listCleanupExclusions(app.getPath('userData'))); reviewed.push({ ...item, fileIdentity: fileIdentity(stat), mtimeMs: stat.mtimeMs }) } catch {}
  }
  const token = randomUUID()
  leftoverManifests.set(token, { ownerId: event.sender.id, expiresAt: Date.now() + 30 * 60 * 1000, items: reviewed })
  return { items: reviewed.map(({ fileIdentity, mtimeMs, ...item }) => item), token }
})
ipcMain.handle('trashvoid:trash-duplicates', async (event, { token, groupId, keepPath }) => {
  const manifest = duplicateManifests.get(token)
  if (!manifest || manifest.ownerId !== event.sender.id || manifest.expiresAt < Date.now()) return { results: [], count: 0, bytes: 0, status: 'expired' }
  const group = manifest.groups.find((item) => item.id === groupId)
  if (!group || !Array.isArray(group.files) || group.files.length < 2) return { results: [], count: 0, bytes: 0, status: 'invalid' }
  if (group.processing) throw new Error('这组副本正在处理中。')
  group.processing = true
  try {
    const [apps, exclusions] = await Promise.all([residueRegistry.registeredApps(), listCleanupExclusions(app.getPath('userData'))])
    const checkedGroup = { ...group, copies: group.copies.map(copy => ({ ...copy, canDelete: canOfferLargeDeletion(copy, apps, exclusions) })) }
    const result = await trashDuplicateGroup(checkedGroup, keepPath, trashItem, { exclusions })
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
ipcMain.handle('trashvoid:trash-leftover', async (event, { token, itemId }) => {
  const manifest = leftoverManifests.get(token)
  if (!manifest || manifest.ownerId !== event.sender.id || manifest.expiresAt < Date.now()) return { results: [], count: 0, bytes: 0, status: 'expired' }
  const item = manifest.items.find((candidate) => candidate.id === itemId)
  if (!item || item.risk !== 'caution') return { results: [], count: 0, bytes: 0, status: 'invalid' }
    manifest.items = manifest.items.filter(candidate => candidate.id !== itemId)
    const [apps, exclusions] = await Promise.all([residueRegistry.registeredApps(), listCleanupExclusions(app.getPath('userData'))])
    if (apps.some(app => app.location && (isIgnored(item.path, [{ path: app.location }]) || isIgnored(app.location, [{ path: item.path }])))) throw new Error('该目录仍被已安装应用使用。')
    const { stat } = await inspectPlainPath(item.path, exclusions)
    if (!sameIdentity(stat, item.fileIdentity) || stat.mtimeMs !== item.mtimeMs) throw new Error('残留目录已经变化，请重新检查。')
    const result = await trashExplicitFiles([item.path], trashItem)
    if (result.count) await invalidateFileState()
    return result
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
ipcMain.handle('trashvoid:scan-drive', async (event, drive, scanId) => {
  const controller = new AbortController()
  if (scanId) activeScans.set(scanId, controller)

  try {
    const sendProgress = (progress) => {
      if (!event.sender.isDestroyed()) {
        event.sender.send('trashvoid:scan-progress', { scanId, ...progress })
      }
    }
    const scannedResult = {
      ...(await scanDrive(drive, { signal: controller.signal, onProgress: sendProgress })),
      scannedAt: new Date().toISOString(),
      cached: false
    }
    const result = applyCleanupExclusions(
      scannedResult,
      await listCleanupExclusions(app.getPath('userData'))
    )
    const scanToken = createScanToken(result)
    await saveScanCache(result)
    return { ...result, scanToken }
  } finally {
    if (scanId) activeScans.delete(scanId)
  }
})
ipcMain.handle('trashvoid:cleanup', async (event, { scanToken, itemIds, allowCaution }) => {
  const manifest = scanManifests.get(scanToken)
  if (!manifest || manifest.expiresAt < Date.now()) {
    scanManifests.delete(scanToken)
    return { results: [], count: 0, bytes: 0, status: 'expired' }
  }

  const requestedIds = new Set(Array.isArray(itemIds) ? itemIds : [])
  const items = filterCleanupItems(
    manifest.items.filter((item) => requestedIds.has(item.id)),
    await listCleanupExclusions(app.getPath('userData'))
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
    const result = await trashReviewedItems(items, {
      trashSafeItems,
      trashItem,
      listRunningProcessNames,
      listRunningServiceNames
    }, { allowCaution: allowCaution === true, onProgress: sendProgress })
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
    icon: app.isPackaged
      ? path.join(process.resourcesPath, 'trashvoid-blackhole.ico')
      : path.join(__dirname, '../build/trashvoid.ico'),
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
    for (const session of capacityScans.values()) { session.controller.abort(); session.handle?.dispose() }
    for (const token of capacityManifests.keys()) disposeCapacityManifest(token)
    for (const controller of advancedScans.values()) controller.abort()
    mainWindow = null
  })
}

app.whenReady().then(async () => {
  await initializeRuleUpdates(app.getPath('userData'), app.getVersion())
  if (process.argv.includes('--scheduled-clean')) {
    const driveArg = process.argv[process.argv.indexOf('--scheduled-clean') + 1] || 'C:'
    runScheduledCleanup(driveArg, {
      readConfig: () => readScheduleConfig(app.getPath('userData')),
      scan: async drive => {
        const result = await scanDrive(drive)
        return filterCleanupItems(
        result.cleanupGroups.find((group) => group.key === 'safe')?.items || [],
        await listCleanupExclusions(app.getPath('userData'))
        )
      },
      clean: (items, options) => trashReviewedItems(items, {
        trashSafeItems,
        trashItem,
        listRunningProcessNames,
        listRunningServiceNames
      }, options),
      record: entry => recordScheduleRun(app.getPath('userData'), entry)
    })
      .catch(error => console.error('定期清理记录失败：', error.message))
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
