const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('trashVoidAPI', {
  scanCapacity: (drive, scanId) => ipcRenderer.invoke('trashvoid:scan-capacity', { drive, scanId }),
  getCapacityChildren: (capacityToken, targetPath) => ipcRenderer.invoke('trashvoid:get-capacity-children', { token: capacityToken, targetPath }),
  cancelCapacity: scanId => ipcRenderer.invoke('trashvoid:cancel-capacity', scanId),
  trashSpaceAdvice: (token, itemId) => ipcRenderer.invoke('trashvoid:trash-space-advice', { token, itemId }),
  onCapacityProgress: callback => {
    const listener = (_event, progress) => callback(progress)
    ipcRenderer.on('trashvoid:capacity-progress', listener)
    return () => ipcRenderer.removeListener('trashvoid:capacity-progress', listener)
  },
  inspectFile: (path) => ipcRenderer.invoke('trashvoid:inspect-file', path),
  selectInspectionTarget: (folder = false) => ipcRenderer.invoke('trashvoid:select-inspection-target', folder),
  trashInspectedFile: (id) => ipcRenderer.invoke('trashvoid:trash-inspected-file', id),
  platform: process.platform,
  aiSettings: () => ipcRenderer.invoke('trashvoid:ai-settings'),
  aiSave: input => ipcRenderer.invoke('trashvoid:ai-save', input),
  aiSetEnabled: (enabled, consentScope) => ipcRenderer.invoke('trashvoid:ai-set-enabled', { enabled, consentScope }),
  aiAutoExplain: (id, options = {}) => ipcRenderer.invoke('trashvoid:ai-auto-explain', { id, searchTerm: options.searchTerm }),
  aiSaveSearch: input => ipcRenderer.invoke('trashvoid:ai-save-search', input),
  aiTestSearch: () => ipcRenderer.invoke('trashvoid:ai-test-search'),
  aiPreview: target => ipcRenderer.invoke('trashvoid:ai-preview', target),
  aiAnalyze: target => ipcRenderer.invoke('trashvoid:ai-analyze', target),
  aiBatchAnalyze: (batchId, targets) => ipcRenderer.invoke('trashvoid:ai-batch-analyze', { batchId, targets }),
  aiCancelBatch: batchId => ipcRenderer.invoke('trashvoid:ai-cancel-batch', batchId),
  onAiBatchProgress: callback => {
    const listener = (_event, value) => callback(value)
    ipcRenderer.on('trashvoid:ai-batch-progress', listener)
    return () => ipcRenderer.removeListener('trashvoid:ai-batch-progress', listener)
  },
  aiTest: () => ipcRenderer.invoke('trashvoid:ai-test'),
  saveExplanationFeedback: (snapshot, dimension, verdict) => ipcRenderer.invoke('trashvoid:save-explanation-feedback', { snapshot, dimension, verdict }),
  explanationFeedbackSummary: () => ipcRenderer.invoke('trashvoid:explanation-feedback-summary'),
  openAiSource: target => ipcRenderer.invoke('trashvoid:open-ai-source', target),
  searchLocal: (query, drive, options = {}) => ipcRenderer.invoke('trashvoid:search-local', { query, drive, options }),
  cancelSearch: () => ipcRenderer.invoke('trashvoid:cancel-search'),
  trashSearch: id => ipcRenderer.invoke('trashvoid:trash-search', id),
  onSearchProgress: callback => {
    const listener = (_event, value) => callback(value)
    ipcRenderer.on('trashvoid:search-progress', listener)
    return () => ipcRenderer.removeListener('trashvoid:search-progress', listener)
  },
  listDrives: () => ipcRenderer.invoke('trashvoid:list-drives'),
  findLargeFiles: (drive) => ipcRenderer.invoke('trashvoid:find-large-files', drive),
  findDuplicates: (drive) => ipcRenderer.invoke('trashvoid:find-duplicates', drive),
  trashDuplicates: (token, groupId, keepPath) => ipcRenderer.invoke('trashvoid:trash-duplicates', { token, groupId, keepPath }),
  getReportData: (drive) => ipcRenderer.invoke('trashvoid:get-report-data', drive),
  listInstalledApps: () => ipcRenderer.invoke('trashvoid:list-installed-apps'),
  selectTransferSource: () => ipcRenderer.invoke('trashvoid:select-transfer-source'),
  assessApplicationTransfer: (softwareId) => ipcRenderer.invoke('trashvoid:assess-application-transfer', softwareId),
  selectSoftwareTransferSource: (softwareId) => ipcRenderer.invoke('trashvoid:select-software-transfer-source', softwareId),
  selectTransferDestination: (sourceToken) => ipcRenderer.invoke('trashvoid:select-transfer-destination', sourceToken),
  executeTransfer: (transferToken) => ipcRenderer.invoke('trashvoid:execute-transfer', transferToken),
  onTransferProgress: (callback) => {
    const listener = (_event, progress) => callback(progress)
    ipcRenderer.on('trashvoid:transfer-progress', listener)
    return () => ipcRenderer.removeListener('trashvoid:transfer-progress', listener)
  },
  getRecycleBinInfo: (retentionDays = 30) => ipcRenderer.invoke('trashvoid:get-recycle-bin-info', retentionDays),
  emptyRecycleBin: (token) => ipcRenderer.invoke('trashvoid:empty-recycle-bin', { token }),
  onRecycleProgress: (callback) => {
    const listener = (_event, progress) => callback(progress)
    ipcRenderer.on('trashvoid:recycle-progress', listener)
    return () => ipcRenderer.removeListener('trashvoid:recycle-progress', listener)
  },
  listMemoryProcesses: () => ipcRenderer.invoke('trashvoid:list-memory-processes'),
  openTaskManager: () => ipcRenderer.invoke('trashvoid:open-task-manager'),
  findLeftovers: () => ipcRenderer.invoke('trashvoid:find-leftovers'),
  trashLeftover: (token, itemId) => ipcRenderer.invoke('trashvoid:trash-leftover', { token, itemId }),
  getSchedule: () => ipcRenderer.invoke('trashvoid:get-schedule'),
  getScheduleHistory: () => ipcRenderer.invoke('trashvoid:get-schedule-history'),
  setSchedule: (config) => ipcRenderer.invoke('trashvoid:set-schedule', config),
  showItemInFolder: (targetPath) => ipcRenderer.invoke('trashvoid:show-item-in-folder', targetPath),
  openUninstallSettings: () => ipcRenderer.invoke('trashvoid:open-uninstall-settings'),
  openApplicationByName: (name, options = {}) => ipcRenderer.invoke('trashvoid:open-application-by-name', { name, ...options }),
  loadScanCache: () => ipcRenderer.invoke('trashvoid:load-scan-cache'),
  listCleanupExclusions: () => ipcRenderer.invoke('trashvoid:list-cleanup-exclusions'),
  addCleanupExclusion: (targetPath) => ipcRenderer.invoke('trashvoid:add-cleanup-exclusion', targetPath),
  removeCleanupExclusion: (targetPath) => ipcRenderer.invoke('trashvoid:remove-cleanup-exclusion', targetPath),
  getRuleUpdateStatus: () => ipcRenderer.invoke('trashvoid:get-rule-update-status'),
  selectRuleUpdate: () => ipcRenderer.invoke('trashvoid:select-rule-update'),
  applyRuleUpdate: (token) => ipcRenderer.invoke('trashvoid:apply-rule-update', token),
  rollbackRuleUpdate: () => ipcRenderer.invoke('trashvoid:rollback-rule-update'),
  scanDrive: (drive, scanId) => ipcRenderer.invoke('trashvoid:scan-drive', drive, scanId),
  onScanProgress: (callback) => {
    const listener = (_event, progress) => callback(progress)
    ipcRenderer.on('trashvoid:scan-progress', listener)
    return () => ipcRenderer.removeListener('trashvoid:scan-progress', listener)
  },
  cancelScan: (scanId) => ipcRenderer.invoke('trashvoid:cancel-scan', scanId),
  cleanup: (scanToken, itemIds, allowCaution = false) => ipcRenderer.invoke('trashvoid:cleanup', {
    scanToken,
    itemIds,
    allowCaution
  }),
  onCleanupProgress: (callback) => {
    const listener = (_event, progress) => callback(progress)
    ipcRenderer.on('trashvoid:cleanup-progress', listener)
    return () => ipcRenderer.removeListener('trashvoid:cleanup-progress', listener)
  },
  openRecycleBin: () => ipcRenderer.invoke('trashvoid:open-recycle-bin'),
  restoreLastCleanup: token => ipcRenderer.invoke('trashvoid:restore-last-cleanup', token)
})
