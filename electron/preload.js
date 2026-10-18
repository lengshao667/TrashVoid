const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('trashVoidAPI', {
  unifiedScan: (drive, refresh = false) => ipcRenderer.invoke('trashvoid:unified-scan', { drive, refresh }),
  cancelUnifiedScan: drive => ipcRenderer.invoke('trashvoid:cancel-unified-scan', drive),
  scanRecordInfo: () => ipcRenderer.invoke('trashvoid:scan-record-info'),
  retryUnifiedPermissions: (drive, generation) => ipcRenderer.invoke('trashvoid:retry-unified-permissions', { drive, generation }),
  skipUnifiedPermissions: (drive, generation) => ipcRenderer.invoke('trashvoid:skip-unified-permissions', { drive, generation }),
  clearScanRecords: () => ipcRenderer.invoke('trashvoid:clear-scan-records'),
  indexedCleanupSummary: (token, selection) => ipcRenderer.invoke('trashvoid:indexed-cleanup-summary', { token, selection }),
  indexedCleanupPage: (token, group, offset, selection, selectedOnly = true) => ipcRenderer.invoke('trashvoid:indexed-cleanup-page', { token, group, offset, selection, selectedOnly }),
  cleanupIndexed: (token, selection, allowCaution) => ipcRenderer.invoke('trashvoid:cleanup-indexed', { token, selection, allowCaution }),
  cleanupResultsPage: (token, offset) => ipcRenderer.invoke('trashvoid:cleanup-results-page', { token, offset }),
  largeFilesPage: (token, offset) => ipcRenderer.invoke('trashvoid:large-files-page', { token, offset }),
  searchPage: (token, offset, ascending, kind) => ipcRenderer.invoke('trashvoid:search-page', { token, offset, ascending, kind }),
  duplicatesPage: (token, offset) => ipcRenderer.invoke('trashvoid:duplicates-page', { token, offset }),
  duplicateCopiesPage: (token, groupId, offset) => ipcRenderer.invoke('trashvoid:duplicate-copies-page', { token, groupId, offset }),
  onUnifiedScanProgress: callback => {
    const listener = (_event, value) => callback(value)
    ipcRenderer.on('trashvoid:unified-scan-progress', listener)
    return () => ipcRenderer.removeListener('trashvoid:unified-scan-progress', listener)
  },
  onScanRecordsCleared: callback => {
    const listener = () => callback()
    ipcRenderer.on('trashvoid:scan-records-cleared', listener)
    return () => ipcRenderer.removeListener('trashvoid:scan-records-cleared', listener)
  },
  openWindowsStorageSettings: () => ipcRenderer.invoke('trashvoid:open-windows-storage-settings'),
  diskMonitorReport: input => ipcRenderer.invoke('trashvoid:disk-monitor-report', input),
  diskMonitorDetails: input => ipcRenderer.invoke('trashvoid:disk-monitor-details', input),
  diskMonitorConfigure: input => ipcRenderer.invoke('trashvoid:disk-monitor-configure', input),
  diskMonitorCheck: drive => ipcRenderer.invoke('trashvoid:disk-monitor-check', drive),
  cancelDiskMonitor: drive => ipcRenderer.invoke('trashvoid:cancel-disk-monitor', drive),
  onDiskMonitorChanged: callback => {
    const listener = (_event, value) => callback(value)
    ipcRenderer.on('trashvoid:disk-monitor-changed', listener)
    return () => ipcRenderer.removeListener('trashvoid:disk-monitor-changed', listener)
  },
  scanCapacity: (drive, scanId, refresh = false) => ipcRenderer.invoke('trashvoid:scan-capacity', { drive, scanId, refresh }),
  getCapacityChildren: (capacityToken, targetPath, offset = 0, limit = 30) => ipcRenderer.invoke('trashvoid:get-capacity-children', { token: capacityToken, targetPath, offset, limit }),
  cancelCapacity: scanId => ipcRenderer.invoke('trashvoid:cancel-capacity', scanId),
  trashSpaceAdvice: (token, itemId) => ipcRenderer.invoke('trashvoid:trash-space-advice', { token, itemId }),
  listSpaceAdviceKept: () => ipcRenderer.invoke('trashvoid:list-space-advice-kept'),
  keepSpaceAdvice: (token, itemId) => ipcRenderer.invoke('trashvoid:keep-space-advice', { token, itemId }),
  restoreSpaceAdvice: (key, token) => ipcRenderer.invoke('trashvoid:restore-space-advice', token ? { key, token } : key),
  onCapacityProgress: callback => {
    const listener = (_event, progress) => callback(progress)
    ipcRenderer.on('trashvoid:capacity-progress', listener)
    return () => ipcRenderer.removeListener('trashvoid:capacity-progress', listener)
  },
  inspectFile: (path) => ipcRenderer.invoke('trashvoid:inspect-file', path),
  measureInspectedFolder: id => ipcRenderer.invoke('trashvoid:measure-folder-size', id),
  cancelFolderSize: id => ipcRenderer.invoke('trashvoid:cancel-folder-size', id),
  onFolderSizeProgress: callback => {
    const listener = (_event, progress) => callback(progress)
    ipcRenderer.on('trashvoid:folder-size-progress', listener)
    return () => ipcRenderer.removeListener('trashvoid:folder-size-progress', listener)
  },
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
  aiPreviewApplication: id => ipcRenderer.invoke('trashvoid:ai-preview-application', id),
  aiAnalyzeApplication: id => ipcRenderer.invoke('trashvoid:ai-analyze-application', id),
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
  findLargeFiles: (drive, options = {}) => ipcRenderer.invoke('trashvoid:find-large-files', { drive, refresh: options.refresh === true }),
  cancelAdvancedScan: feature => ipcRenderer.invoke('trashvoid:cancel-advanced-scan', feature),
  onFilesChanged: callback => {
    const listener = () => callback()
    ipcRenderer.on('trashvoid:files-changed', listener)
    return () => ipcRenderer.removeListener('trashvoid:files-changed', listener)
  },
  trashLargeFile: (token, itemId) => ipcRenderer.invoke('trashvoid:trash-large-file', { token, itemId }),
  findDuplicates: (drive, refresh = false) => ipcRenderer.invoke('trashvoid:find-duplicates', refresh ? { drive, refresh } : drive),
  trashDuplicates: (token, groupId, keepPath) => ipcRenderer.invoke('trashvoid:trash-duplicates', { token, groupId, keepPath }),
  getReportData: (drive) => ipcRenderer.invoke('trashvoid:get-report-data', drive),
  listInstalledApps: () => ipcRenderer.invoke('trashvoid:list-installed-apps'),
  getApplicationInventory: (refresh = false) => ipcRenderer.invoke('trashvoid:application-inventory', { refresh }),
  getApplicationDetails: () => ipcRenderer.invoke('trashvoid:application-details'),
  prepareApplicationUninstall: reference => ipcRenderer.invoke('trashvoid:prepare-application-uninstall', {
    id: reference.id, source: reference.source, ...(reference.source === 'advice' ? { token: reference.token } : {})
  }),
  executeApplicationUninstall: token => ipcRenderer.invoke('trashvoid:execute-application-uninstall', token),
  applicationUninstallStatus: (id, recheck = false) => ipcRenderer.invoke('trashvoid:application-uninstall-status', { id, recheck }),
  applicationUninstallRemainder: id => ipcRenderer.invoke('trashvoid:application-uninstall-remainder', id),
  uninstallResidueHistory: () => ipcRenderer.invoke('trashvoid:uninstall-residue-history'),
  inspectUninstallHistory: id => ipcRenderer.invoke('trashvoid:inspect-uninstall-history', id),
  cleanUninstallResidue: (token, ids) => ipcRenderer.invoke('trashvoid:clean-uninstall-residue', { token, ids }),
  uninstallRecoveryHistory: () => ipcRenderer.invoke('trashvoid:uninstall-recovery-history'),
  restoreUninstallResidue: id => ipcRenderer.invoke('trashvoid:restore-uninstall-residue', id),
  onResidueProgress: callback => {
    const listener = (_event, progress) => callback(progress)
    ipcRenderer.on('trashvoid:residue-progress', listener)
    return () => ipcRenderer.removeListener('trashvoid:residue-progress', listener)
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
  openApplicationByName: (name, options = {}) => ipcRenderer.invoke('trashvoid:open-application-by-name', { name, ...options }),
  loadScanCache: () => ipcRenderer.invoke('trashvoid:load-scan-cache'),
  listCleanupExclusions: () => ipcRenderer.invoke('trashvoid:list-cleanup-exclusions'),
  addCleanupExclusion: (targetPath) => ipcRenderer.invoke('trashvoid:add-cleanup-exclusion', targetPath),
  removeCleanupExclusion: (targetPath) => ipcRenderer.invoke('trashvoid:remove-cleanup-exclusion', targetPath),
  getRuleUpdateStatus: () => ipcRenderer.invoke('trashvoid:get-rule-update-status'),
  selectRuleUpdate: () => ipcRenderer.invoke('trashvoid:select-rule-update'),
  applyRuleUpdate: (token) => ipcRenderer.invoke('trashvoid:apply-rule-update', token),
  rollbackRuleUpdate: () => ipcRenderer.invoke('trashvoid:rollback-rule-update'),
  scanDrive: (drive, scanId, refresh = false) => ipcRenderer.invoke('trashvoid:scan-drive', drive, scanId, refresh),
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
