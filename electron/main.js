  const { app, BrowserWindow, dialog, ipcMain, shell } = require('electron')
  const { randomUUID } = require('node:crypto')
  const { execFile, spawn } = require('node:child_process')
  const { promisify } = require('node:util')
  const fs = require('node:fs/promises')
  const path = require('path')
const { listDrives, scanDrive } = require('./scanner')
const { trashSafeItems, trashExplicitFiles, selectDuplicateFilesToTrash } = require('./cleanup-engine')
const {
  findLargeFiles,
  findDuplicates,
  getReportData,
  listInstalledApps,
  findLeftovers,
  getRecycleBinSnapshot,
  deleteRecycleBinItems,
  captureRecycleBinState,
  findNewRecycleItems,
  restoreRecycleBinItems,
  isRecycleManifestValid,
  listMemoryProcesses
} = require('./advanced-tools')
const { getScheduleStatus, getScheduleHistory, recordScheduleRun, saveSchedule } = require('./schedule-manager')
const { listRunningProcessNames, listRunningServiceNames } = require('./cleanup-rule-engine')
const { trashReviewedItems } = require('./cleanup-orchestrator')
const {
  assessApplicationTransfer,
  executeTransfer,
  inspectTransferSource,
  prepareTransfer,
  publicTransferPlan,
  resolveSoftwareTransferSource,
  runningProcessesInside
} = require('./transfer-manager')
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
const { scanCapacity, scanCapacityIncremental } = require('./capacity-scanner')
const { buildSpaceAdvice, publicSpaceAdvice, validateAdviceDeletion } = require('./space-advisor')
const capacityScans = new Map()
const spaceAdviceManifests = new Map()
const capacityCacheVersion = 2
const capacityCacheFilename = 'capacity-scans.json'

function getCapacityCachePath() {
  return path.join(app.getPath('userData'), capacityCacheFilename)
}

async function readCapacityCache() {
  try {
    const payload = JSON.parse(await fs.readFile(getCapacityCachePath(), 'utf8'))
    return payload?.version === capacityCacheVersion && payload.drives && typeof payload.drives === 'object'
      ? payload
      : { version: capacityCacheVersion, drives: {} }
  } catch {
    return { version: capacityCacheVersion, drives: {} }
  }
}

async function saveCapacityCacheEntry(drive, result, disk) {
  const payload = await readCapacityCache()
  payload.drives[drive] = { savedAt: new Date().toISOString(), result, drive: disk }
  const target = getCapacityCachePath()
  const temporary = target + '.' + randomUUID() + '.tmp'
  await fs.mkdir(path.dirname(target), { recursive: true })
  try {
    await fs.writeFile(temporary, JSON.stringify(payload), 'utf8')
    await fs.rename(temporary, target)
  } finally {
    await fs.unlink(temporary).catch(() => {})
  }
}

async function capacityResponse(event, result, disk, meta = {}) {
  const apps = await listInstalledApps({ measureDirectories: false })
  const advice = buildSpaceAdvice({ candidates: result.adviceCandidates, apps, drive: disk.letter })
  for (const [token, manifest] of spaceAdviceManifests) {
    if (manifest.ownerId === event.sender.id || manifest.expiresAt < Date.now()) spaceAdviceManifests.delete(token)
  }
  const adviceToken = randomUUID()
  spaceAdviceManifests.set(adviceToken, {
    ownerId: event.sender.id,
    expiresAt: Date.now() + 30 * 60 * 1000,
    items: advice.items
  })
  const { adviceCandidates, ...publicResult } = result
  return {
    ...publicResult,
    drive: disk,
    usedSpaceDifference: disk.usedBytes - result.bytes,
    adviceToken,
    advice: publicSpaceAdvice(advice),
    ...meta
  }
}

ipcMain.handle('trashvoid:load-capacity-cache', async (event, drive) => {
  const disk = listDrives().find(item => item.letter === drive)
  if (!disk) return null
  const payload = await readCapacityCache()
  const cached = payload.drives[drive]
  if (!cached?.result || cached.result.root !== disk.letter + '\\') return null
  return capacityResponse(event, cached.result, cached.drive || disk, {
    cached: true,
    cachedAt: cached.savedAt || cached.result.scannedAt || null
  })
})
ipcMain.handle('trashvoid:scan-capacity', async (event, { drive, scanId }) => {
  const disk = listDrives().find(item => item.letter === drive)
  if (!disk) throw new Error('没有找到这个磁盘')
  capacityScans.get(event.sender.id)?.controller.abort()
  const session = { controller: new AbortController(), scanId }
  capacityScans.set(event.sender.id, session)
  try {
    const root = `${disk.letter}\\`
    const sendProgress = progress => {
      if (!event.sender.isDestroyed() && capacityScans.get(event.sender.id) === session) {
        event.sender.send('trashvoid:capacity-progress', { ...progress, scanId })
      }
    }
    const payload = await readCapacityCache()
    const cached = payload.drives[drive]
    const previous = cached?.result?.root === root && !cached.result.partial ? cached : null
    let result
    if (previous) {
      result = await scanCapacityIncremental(root, previous.result, { signal: session.controller.signal, onProgress: sendProgress })
      const currentDisk = listDrives().find(item => item.letter === drive) || disk
      const diskDelta = currentDisk.usedBytes - Number(previous.drive?.usedBytes || disk.usedBytes)
      const logicalDelta = result.bytes - previous.result.bytes
      const rescanned = Number(result.incremental?.rescannedRootCount || 0)
      const unsafeIncrement = previous.result.multiLinkFiles > 0 || result.multiLinkFiles > 0 ||
        (Math.abs(diskDelta) > 64 * 1024 ** 2 && rescanned === 0) ||
        Math.abs(logicalDelta - diskDelta) > 256 * 1024 ** 2
      if (unsafeIncrement && !session.controller.signal.aborted) {
        result = await scanCapacity(root, { signal: session.controller.signal, onProgress: sendProgress })
        result.incrementalFallback = '检测到无法可靠定位的变化，已自动完成全盘复核'
      }
    } else {
      result = await scanCapacity(root, { signal: session.controller.signal, onProgress: sendProgress })
    }
    const currentDisk = listDrives().find(item => item.letter === drive) || disk
    await saveCapacityCacheEntry(drive, result, currentDisk)
    return capacityResponse(event, result, currentDisk, { cached: false })
  } finally {
    if (capacityScans.get(event.sender.id) === session) capacityScans.delete(event.sender.id)
  }
})
ipcMain.handle('trashvoid:cancel-capacity', (event, scanId) => {
  const session = capacityScans.get(event.sender.id)
  if (session?.scanId === scanId) session.controller.abort()
})
ipcMain.handle('trashvoid:trash-space-advice', async (event, { token, itemId }) => {
  const manifest = spaceAdviceManifests.get(token)
  if (!manifest || manifest.ownerId !== event.sender.id || manifest.expiresAt < Date.now()) {
    throw new Error('清除建议已经过期，请重新完整统计')
  }
  const item = manifest.items.find(candidate => candidate.id === itemId)
  const target = await validateAdviceDeletion(item)
  await trashItem(target)
  manifest.items = manifest.items.filter(candidate => candidate.id !== itemId)
  await clearScanCache()
  return { success: true, itemId, bytes: item.bytes }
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
ipcMain.handle('trashvoid:ai-test', () => getAiService().analyze('', true))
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
  exclusions: () => listCleanupExclusions(app.getPath('userData'))
})
ipcMain.handle('trashvoid:ai-auto-explain', (event, input) => {
  const id = typeof input === 'string' ? input : input?.id
  const options = typeof input === 'string' ? {} : { searchTerm: input?.searchTerm }
  return getAiService().analyzeAutomatic(fileInspector.inspectionSnapshot(id, event.sender.id).path, options)
})
ipcMain.handle('trashvoid:inspect-file', (event, target) => fileInspector.inspect(target, event.sender.id))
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
  await clearScanCache()
  return result
})
ipcMain.handle('trashvoid:search-local', async (event, { query, drive, options = {} }) => {
  searches.get(event.sender.id)?.controller.abort()
  const session = { controller: new AbortController(), items: [], expires: Date.now() + 1800000 }
  searches.set(event.sender.id, session)
  const roots = (await listDrives()).filter(d => !drive || d.letter === drive).map(d => `${d.letter}\\`)
  const result = await searchLocal(roots, query, session.controller.signal, value => {
    if (searches.get(event.sender.id) === session && !event.sender.isDestroyed()) event.sender.send('trashvoid:search-progress', value)
  }, options)
  session.items = result.items
  return result
})
ipcMain.handle('trashvoid:cancel-search', event => searches.get(event.sender.id)?.controller.abort())
ipcMain.handle('trashvoid:trash-search', async (event, id) => {
  const session = searches.get(event.sender.id)
  if (!session || session.expires < Date.now()) throw new Error('搜索结果已过期，请重新搜索')
  const item = session.items.find(item => item.id === id)
  const target = await validateSearchDeletion(item, await listCleanupExclusions(app.getPath('userData')))
  await shell.trashItem(target)
  session.items = session.items.filter(item => item.id !== id)
  await clearScanCache()
  return { success: true }
})
const scanManifests = new Map()
  const duplicateManifests = new Map()
  const leftoverManifests = new Map()
  const recycleManifests = new Map()
  const restoreManifests = new Map()
  const pendingRuleUpdates = new Map()
  const softwareManifests = new Map()
  const transferSources = new Map()
  const transferPlans = new Map()
  const activeTransfers = new Set()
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
ipcMain.handle('trashvoid:find-large-files', (_event, drive) => findLargeFiles(drive))
ipcMain.handle('trashvoid:find-duplicates', async (_event, drive) => {
  const result = await findDuplicates(drive)
  const token = randomUUID()
  duplicateManifests.set(token, { expiresAt: Date.now() + 30 * 60 * 1000, groups: result.groups })
  return { ...result, token }
})
ipcMain.handle('trashvoid:get-report-data', (_event, drive) => getReportData(drive))
async function attachApplicationIcons(items) {
  const enriched = new Array(items.length)
  let cursor = 0
  async function worker() {
    while (cursor < items.length) {
      const index = cursor++
      const item = items[index]
      const iconPath = String(item.executablePath || item.iconPath || '').replace(/,\d+$/, '')
      let iconDataUrl = ''
      if (iconPath && ['.exe', '.ico', '.dll'].includes(path.extname(iconPath).toLowerCase())) {
        try {
          const stat = await fs.stat(iconPath)
          if (stat.isFile()) iconDataUrl = (await app.getFileIcon(iconPath, { size: 'large' })).toDataURL()
        } catch {
          // The application remains usable with its generated initial icon.
        }
      }
      enriched[index] = iconDataUrl ? { ...item, iconDataUrl } : item
    }
  }
  await Promise.all(Array.from({ length: Math.min(8, items.length) }, worker))
  return enriched
}
ipcMain.handle('trashvoid:list-installed-apps', async (event) => {
  const items = await listInstalledApps()
  softwareManifests.set(event.sender.id, {
    expiresAt: Date.now() + 30 * 60 * 1000,
    items
  })
  return attachApplicationIcons(items)
})
ipcMain.handle('trashvoid:select-transfer-source', async (event) => {
  const selection = await dialog.showOpenDialog(mainWindow, {
    title: '选择要安全迁移的文件夹',
    properties: ['openDirectory']
  })
  if (selection.canceled || selection.filePaths.length !== 1) return { status: 'cancelled' }
  try {
    const source = await inspectTransferSource(selection.filePaths[0])
    const token = randomUUID()
    transferSources.set(token, {
      ...source,
      ownerId: event.sender.id,
      expiresAt: Date.now() + 30 * 60 * 1000
    })
    return { status: 'ready', token, source }
  } catch (error) {
    return { status: 'blocked', reason: error.message || '该内容不能安全迁移。' }
  }
})
ipcMain.handle('trashvoid:assess-application-transfer', (event, softwareId) => {
  const manifest = softwareManifests.get(event.sender.id)
  if (!manifest || manifest.expiresAt < Date.now()) {
    return { status: 'blocked', method: 'blocked', title: '应用列表已过期', reason: '请刷新应用列表后重试。' }
  }
  return assessApplicationTransfer(manifest.items.find((item) => item.id === softwareId))
})
ipcMain.handle('trashvoid:select-software-transfer-source', async (event, softwareId) => {
  const manifest = softwareManifests.get(event.sender.id)
  if (!manifest || manifest.expiresAt < Date.now()) {
    return { status: 'blocked', reason: '软件列表已经过期，请刷新后重试。' }
  }
  const software = manifest.items.find((item) => item.id === softwareId)
  const assessment = assessApplicationTransfer(software)
  if (assessment.status !== 'ready') return assessment
  const resolved = resolveSoftwareTransferSource(software)
  if (resolved.status !== 'ready') return resolved
  try {
    const source = await inspectTransferSource(resolved.sourcePath, {
      contextType: 'software',
      label: resolved.label
    })
    const token = randomUUID()
    transferSources.set(token, {
      ...source,
      ownerId: event.sender.id,
      expiresAt: Date.now() + 30 * 60 * 1000
    })
    return { status: 'ready', token, source }
  } catch (error) {
    return {
      status: 'blocked',
      reason: error.message || '该软件不能安全迁移。',
      action: software?.uninstallAvailable ? 'open-uninstall-settings' : null
    }
  }
})
ipcMain.handle('trashvoid:select-transfer-destination', async (event, sourceToken) => {
  const source = transferSources.get(sourceToken)
  if (!source || source.ownerId !== event.sender.id || source.expiresAt < Date.now()) {
    transferSources.delete(sourceToken)
    return { status: 'blocked', reason: '来源选择已经过期，请重新选择。' }
  }
  const sourceDrive = path.parse(source.sourcePath).root.slice(0, 2).toUpperCase()
  const drives = await listDrives()
  const alternativeDrive = drives.find((drive) => drive.letter.toUpperCase() !== sourceDrive)
  const selection = await dialog.showOpenDialog(mainWindow, {
    title: '选择新位置的上一级文件夹',
    defaultPath: alternativeDrive ? `${alternativeDrive.letter}\\` : undefined,
    properties: ['openDirectory', 'createDirectory']
  })
  if (selection.canceled || selection.filePaths.length !== 1) return { status: 'cancelled' }
  try {
    const plan = await prepareTransfer({
      sourcePath: source.sourcePath,
      destinationRoot: selection.filePaths[0],
      contextType: source.contextType,
      label: source.name
    })
    transferPlans.set(plan.id, {
      ownerId: event.sender.id,
      plan
    })
    transferSources.delete(sourceToken)
    return { status: 'ready', token: plan.id, plan: publicTransferPlan(plan) }
  } catch (error) {
    return { status: 'blocked', reason: error.message || '目标位置不适合迁移。' }
  }
})
ipcMain.handle('trashvoid:execute-transfer', async (event, transferToken) => {
  const pending = transferPlans.get(transferToken)
  transferPlans.delete(transferToken)
  if (!pending || pending.ownerId !== event.sender.id) {
    return { status: 'blocked', reason: '迁移计划已经失效，请重新检查。' }
  }
  if (activeTransfers.has(event.sender.id)) {
    return { status: 'blocked', reason: '已有迁移正在进行，请等待完成。' }
  }
  activeTransfers.add(event.sender.id)
  try {
    const result = await executeTransfer(pending.plan, {
      trashItem,
      runningCheck: runningProcessesInside,
      onProgress: (progress) => {
        if (!event.sender.isDestroyed()) {
          event.sender.send('trashvoid:transfer-progress', { transferToken, ...progress })
        }
      }
    })
    scanManifests.clear()
    await clearScanCache()
    return result
  } catch (error) {
    return {
      status: error.name === 'AbortError' ? 'cancelled' : 'failed',
      reason: error.message || '迁移没有完成，原内容已保留。'
    }
  } finally {
    activeTransfers.delete(event.sender.id)
  }
})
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
ipcMain.handle('trashvoid:find-leftovers', async () => {
  const items = await findLeftovers()
  const token = randomUUID()
  leftoverManifests.set(token, { expiresAt: Date.now() + 30 * 60 * 1000, items })
  return { items, token }
})
ipcMain.handle('trashvoid:trash-duplicates', async (_event, { token, groupId, keepPath }) => {
  const manifest = duplicateManifests.get(token)
  if (!manifest || manifest.expiresAt < Date.now()) return { results: [], count: 0, bytes: 0, status: 'expired' }
  const group = manifest.groups.find((item) => item.id === groupId)
  if (!group || !Array.isArray(group.files) || group.files.length < 2) return { results: [], count: 0, bytes: 0, status: 'invalid' }
    const filesToTrash = selectDuplicateFilesToTrash(group.files, keepPath)
    if (!filesToTrash) {
      return { results: [], count: 0, bytes: 0, status: 'invalid-keep-path' }
    }
    const result = await trashExplicitFiles(filesToTrash, trashItem)
    const trashedPaths = new Set(result.results.filter((item) => item.status === 'trashed').map((item) => item.path))
    group.files = group.files.filter((filePath) => !trashedPaths.has(filePath))
    if (Array.isArray(group.copies)) {
      group.copies = group.copies.filter((copy) => !trashedPaths.has(copy.path))
    }
    group.count = group.files.length
    await clearScanCache()
    return { ...result, remainingFiles: group.files }
})
ipcMain.handle('trashvoid:trash-leftover', async (_event, { token, itemId }) => {
  const manifest = leftoverManifests.get(token)
  if (!manifest || manifest.expiresAt < Date.now()) return { results: [], count: 0, bytes: 0, status: 'expired' }
  const item = manifest.items.find((candidate) => candidate.id === itemId)
  if (!item || item.risk !== 'caution') return { results: [], count: 0, bytes: 0, status: 'invalid' }
    const result = await trashExplicitFiles([item.path], trashItem)
    await clearScanCache()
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
ipcMain.handle('trashvoid:open-uninstall-settings', () => shell.openExternal('ms-settings:appsfeatures'))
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
    await clearScanCache()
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
    for (const session of capacityScans.values()) session.controller.abort()
    mainWindow = null
  })
}

app.whenReady().then(async () => {
  await initializeRuleUpdates(app.getPath('userData'), app.getVersion())
  if (process.argv.includes('--scheduled-clean')) {
    const driveArg = process.argv[process.argv.indexOf('--scheduled-clean') + 1] || 'C:'
    scanDrive(driveArg)
      .then(async (result) => filterCleanupItems(
        result.cleanupGroups.find((group) => group.key === 'safe')?.items || [],
        await listCleanupExclusions(app.getPath('userData'))
      ))
      .then(async (items) => trashReviewedItems(items, {
        trashSafeItems,
        trashItem,
        listRunningProcessNames,
        listRunningServiceNames
      }))
      .then(async (result) => {
        await recordScheduleRun(app.getPath('userData'), { ...result, drive: driveArg })
        return result
      })
      .catch(async (error) => {
        await recordScheduleRun(app.getPath('userData'), { status: 'failed', drive: driveArg, error: error.message })
      })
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
