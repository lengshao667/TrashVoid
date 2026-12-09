const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('trashVoidAPI', {
  unifiedScan: (drive, refresh = false, rebuild = false) => ipcRenderer.invoke('trashvoid:unified-scan', { drive, refresh, rebuild }),
  cancelUnifiedScan: drive => ipcRenderer.invoke('trashvoid:cancel-unified-scan', drive),
  exitAfterScan: drive => ipcRenderer.invoke('trashvoid:cancel-scan-and-quit', drive),
  scanRecordInfo: () => ipcRenderer.invoke('trashvoid:scan-record-info'),
  maintainRecords: () => ipcRenderer.invoke('trashvoid:maintain-records'),
  unifiedPermissionPlan: (drive, generation) => ipcRenderer.invoke('trashvoid:unified-permission-plan', { drive, generation }),
  retryUnifiedPermissions: (drive, generation, scopeToken) => ipcRenderer.invoke('trashvoid:retry-unified-permissions', { drive, generation, scopeToken }),
  skipUnifiedPermissions: (drive, generation) => ipcRenderer.invoke('trashvoid:skip-unified-permissions', { drive, generation }),
  clearScanRecords: (all = false) => ipcRenderer.invoke('trashvoid:clear-scan-records', all === true),
  scanSettings: () => ipcRenderer.invoke('trashvoid:scan-settings'),
  spaceAlertSettings: () => ipcRenderer.invoke('trashvoid:space-alert-settings'),
  setSpaceAlert: value => ipcRenderer.invoke('trashvoid:set-space-alert', value),
  testSpaceAlert: () => ipcRenderer.invoke('trashvoid:test-space-alert'),
  startupSettings: () => ipcRenderer.invoke('trashvoid:startup-settings'),
  setStartup: enabled => ipcRenderer.invoke('trashvoid:set-startup', enabled),
  listStartupItems: () => ipcRenderer.invoke('trashvoid:list-startup-items'),
  toggleStartupItem: (id, enabled) => ipcRenderer.invoke('trashvoid:toggle-startup-item', { id, enabled }),
  openWindowsStartupSettings: () => ipcRenderer.invoke('trashvoid:open-windows-startup-settings'),
  onShowDaily: callback => {
    const listener = () => callback()
    ipcRenderer.on('trashvoid:show-daily', listener)
    return () => ipcRenderer.removeListener('trashvoid:show-daily', listener)
  },
  setScanSettings: input => ipcRenderer.invoke('trashvoid:set-scan-settings', input),
  enableFastScan: () => ipcRenderer.invoke('trashvoid:enable-fast-scan'),
  disableFastScan: () => ipcRenderer.invoke('trashvoid:disable-fast-scan'),
  indexedCleanupSummary: (token, selection) => ipcRenderer.invoke('trashvoid:indexed-cleanup-summary', { token, selection }),
  cleanupIndexedItem: (token, path) => ipcRenderer.invoke('trashvoid:cleanup-indexed-item', { token, path }),
  indexedCleanupPage: (token, group, offset, selection, selectedOnly = true) => ipcRenderer.invoke('trashvoid:indexed-cleanup-page', { token, group, offset, selection, selectedOnly }),
  cleanupIndexed: (token, selection, allowCaution, deleteMode = 'recycle') => ipcRenderer.invoke('trashvoid:cleanup-indexed', { token, selection, allowCaution, deleteMode }),
  scanOldInstallers: drive => ipcRenderer.invoke('trashvoid:scan-old-installers', drive),
  trashOldInstallers: options => ipcRenderer.invoke('trashvoid:trash-old-installers', options),
  cancelDailyCleanup: () => ipcRenderer.invoke('trashvoid:cancel-daily-cleanup'),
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
  openStorageSettings: () => ipcRenderer.invoke('trashvoid:open-storage-settings'),
  diskMonitorReport: input => ipcRenderer.invoke('trashvoid:disk-monitor-report', input),
  diskMonitorDetails: input => ipcRenderer.invoke('trashvoid:disk-monitor-details', input),
  diskMonitorConfigure: input => ipcRenderer.invoke('trashvoid:disk-monitor-configure', input),
  diskMonitorCheck: (drive, options = {}) => ipcRenderer.invoke('trashvoid:disk-monitor-check', { drive, root: options.root, mode: options.mode }),
  cancelDiskMonitor: drive => ipcRenderer.invoke('trashvoid:cancel-disk-monitor', drive),
  bookMonitorComparison: input => ipcRenderer.invoke('trashvoid:disk-monitor-book', input),
  cancelMonitorAppointment: drive => ipcRenderer.invoke('trashvoid:cancel-monitor-appointment', drive),
  onDiskMonitorChanged: callback => {
    const listener = (_event, value) => callback(value)
    ipcRenderer.on('trashvoid:disk-monitor-changed', listener)
    return () => ipcRenderer.removeListener('trashvoid:disk-monitor-changed', listener)
  },
  scanCapacity: (drive, scanId, options = {}) => ipcRenderer.invoke('trashvoid:scan-capacity', { drive, scanId, root: options?.root, reuse: options?.reuse === true }),
  getCapacityChildren: (capacityToken, targetPath, offset = 0, limit = 30) => ipcRenderer.invoke('trashvoid:get-capacity-children', { token: capacityToken, targetPath, offset, limit }),
  cancelCapacity: scanId => ipcRenderer.invoke('trashvoid:cancel-capacity', scanId),
  onCapacityProgress: callback => {
    const listener = (_event, progress) => callback(progress)
    ipcRenderer.on('trashvoid:capacity-progress', listener)
    return () => ipcRenderer.removeListener('trashvoid:capacity-progress', listener)
  },
  inspectFile: (path, requestId) => ipcRenderer.invoke('trashvoid:inspect-file', { target: path, requestId }),
  cancelInspection: requestId => ipcRenderer.invoke('trashvoid:cancel-inspection', requestId),
  measureInspectedFolder: id => ipcRenderer.invoke('trashvoid:measure-folder-size', id),
  cancelFolderSize: id => ipcRenderer.invoke('trashvoid:cancel-folder-size', id),
  onFolderSizeProgress: callback => {
    const listener = (_event, progress) => callback(progress)
    ipcRenderer.on('trashvoid:folder-size-progress', listener)
    return () => ipcRenderer.removeListener('trashvoid:folder-size-progress', listener)
  },
  selectInspectionTarget: (folder = false, requestId) => ipcRenderer.invoke('trashvoid:select-inspection-target', { folder, requestId }),
  trashInspectedFile: (id) => ipcRenderer.invoke('trashvoid:trash-inspected-file', id),
  platform: process.platform,
  assistantRecognize: (requestId, target, providerId, customPort) => ipcRenderer.invoke('trashvoid:assistant-recognize', { requestId, target, providerId, customPort }),
  cancelAssistantRecognition: requestId => ipcRenderer.invoke('trashvoid:cancel-assistant-recognition', requestId),
  pickCustomAssistantPort: preferred => ipcRenderer.invoke('trashvoid:pick-custom-assistant-port', preferred),
  discoverAiCaches: (requestId, providerId, customPort, projectOnly) => ipcRenderer.invoke('trashvoid:discover-ai-caches', { requestId, providerId, customPort, projectOnly }),
  cancelAiCacheDiscovery: requestId => ipcRenderer.invoke('trashvoid:cancel-ai-cache-discovery', requestId),
  listCustomCleanupRules: () => ipcRenderer.invoke('trashvoid:list-custom-cleanup-rules'),
  saveCustomCleanupRules: rules => ipcRenderer.invoke('trashvoid:save-custom-cleanup-rules', rules),
  removeCustomCleanupRule: ruleId => ipcRenderer.invoke('trashvoid:remove-custom-cleanup-rule', ruleId),
  describeApplication: id => ipcRenderer.invoke('trashvoid:describe-application', id),
  saveExplanationFeedback: (snapshot, dimension, verdict) => ipcRenderer.invoke('trashvoid:save-explanation-feedback', { snapshot, dimension, verdict }),
  explanationFeedbackSummary: () => ipcRenderer.invoke('trashvoid:explanation-feedback-summary'),
  openReference: target => ipcRenderer.invoke('trashvoid:open-reference', target),
  searchLocal: (query, drive, options = {}) => ipcRenderer.invoke('trashvoid:search-local', { query, drive, options }),
  cancelSearch: () => ipcRenderer.invoke('trashvoid:cancel-search'),
  trashSearch: id => ipcRenderer.invoke('trashvoid:trash-search', id),
  onSearchProgress: callback => {
    const listener = (_event, value) => callback(value)
    ipcRenderer.on('trashvoid:search-progress', listener)
    return () => ipcRenderer.removeListener('trashvoid:search-progress', listener)
  },
  listDrives: () => ipcRenderer.invoke('trashvoid:list-drives'),
  selectScanScope: drive => ipcRenderer.invoke('trashvoid:select-scan-scope', drive),
  cancelScopedTask: id => ipcRenderer.invoke('trashvoid:cancel-scoped-task', id),
  scopedPermissionPlan: input => ipcRenderer.invoke('trashvoid:scoped-permission-plan', input),
  retryScopedPermissions: input => ipcRenderer.invoke('trashvoid:retry-scoped-permissions', input),
  findLargeFiles: (drive, options = {}) => ipcRenderer.invoke('trashvoid:find-large-files', { drive, root: options.root, refresh: options.refresh === true }),
  cancelAdvancedScan: feature => ipcRenderer.invoke('trashvoid:cancel-advanced-scan', feature),
  onFilesChanged: callback => {
    const listener = () => callback()
    ipcRenderer.on('trashvoid:files-changed', listener)
    return () => ipcRenderer.removeListener('trashvoid:files-changed', listener)
  },
  onCleanupRecordError: callback => {
    const listener = () => callback()
    ipcRenderer.on('trashvoid:cleanup-record-error', listener)
    return () => ipcRenderer.removeListener('trashvoid:cleanup-record-error', listener)
  },
  trashLargeFile: (token, itemId) => ipcRenderer.invoke('trashvoid:trash-large-file', { token, itemId }),
  onAnalysisProgress: (callback) => {
    const listener = (_event, value) => callback(value)
    ipcRenderer.on('trashvoid:analysis-progress', listener)
    return () => ipcRenderer.removeListener('trashvoid:analysis-progress', listener)
  },
  findDuplicates: (drive, options = {}) => ipcRenderer.invoke('trashvoid:find-duplicates', { drive, root: options?.root, refresh: options?.refresh === true }),
  trashDuplicates: (token, groupId, keepPath, deletePaths) => ipcRenderer.invoke('trashvoid:trash-duplicates', { token, groupId, keepPath, ...(Array.isArray(deletePaths) ? { deletePaths } : {}) }),
  getReportData: (drive) => ipcRenderer.invoke('trashvoid:get-report-data', drive),
  listInstalledApps: () => ipcRenderer.invoke('trashvoid:list-installed-apps'),
  getApplicationInventory: (refresh = false) => ipcRenderer.invoke('trashvoid:application-inventory', { refresh }),
  getApplicationDetails: () => ipcRenderer.invoke('trashvoid:application-details'),
  prepareApplicationUninstall: reference => ipcRenderer.invoke('trashvoid:prepare-application-uninstall', {
    id: reference.id, source: reference.source
  }),
  executeApplicationUninstall: token => ipcRenderer.invoke('trashvoid:execute-application-uninstall', token),
  cancelUninstallPreparation: () => ipcRenderer.invoke('trashvoid:cancel-uninstall-preparation'),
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
  restoreRecycleFile: (token, itemId) => ipcRenderer.invoke('trashvoid:restore-recycle-file', { token, itemId }),
  restoreRecycleBundle: (token, bundleId) => ipcRenderer.invoke('trashvoid:restore-recycle-bundle', { token, bundleId }),
  onRecycleProgress: (callback) => {
    const listener = (_event, progress) => callback(progress)
    ipcRenderer.on('trashvoid:recycle-progress', listener)
    return () => ipcRenderer.removeListener('trashvoid:recycle-progress', listener)
  },
  onRecycleRestoreProgress: (callback) => {
    const listener = (_event, progress) => callback(progress)
    ipcRenderer.on('trashvoid:recycle-restore-progress', listener)
    return () => ipcRenderer.removeListener('trashvoid:recycle-restore-progress', listener)
  },
  openTaskManager: () => ipcRenderer.invoke('trashvoid:open-task-manager'),
  findResidueRegistryClues: () => ipcRenderer.invoke('trashvoid:find-residue-registry-clues'),
  findLeftovers: (options = {}) => ipcRenderer.invoke('trashvoid:find-leftovers', { root: options.root, drive: options.drive, deep: options.deep === true }),
  discoverAiLeftovers: (requestId, providerId, customPort, drive) => ipcRenderer.invoke('trashvoid:discover-ai-leftovers', { requestId, providerId, customPort, drive }),
  cancelAiLeftovers: (requestId) => ipcRenderer.invoke('trashvoid:cancel-ai-leftovers', requestId),
  trashLeftover: (token, itemId) => ipcRenderer.invoke('trashvoid:trash-leftover', { token, itemId }),
  getSchedule: () => ipcRenderer.invoke('trashvoid:get-schedule'),
  clearScheduleHistory: () => ipcRenderer.invoke('trashvoid:clear-schedule-history'),
  getScheduleHistory: () => ipcRenderer.invoke('trashvoid:get-schedule-history'),
  setSchedule: (config) => ipcRenderer.invoke('trashvoid:set-schedule', config),
  showItemInFolder: (targetPath) => ipcRenderer.invoke('trashvoid:show-item-in-folder', targetPath),
  openApplicationByName: (name, options = {}) => ipcRenderer.invoke('trashvoid:open-application-by-name', { name, ...options }),
  loadScanCache: () => ipcRenderer.invoke('trashvoid:load-scan-cache'),
  listCleanupExclusions: () => ipcRenderer.invoke('trashvoid:list-cleanup-exclusions'),
  addCleanupExclusion: (targetPath) => ipcRenderer.invoke('trashvoid:add-cleanup-exclusion', targetPath),
  addCleanupExclusions: (targetPaths) => ipcRenderer.invoke('trashvoid:add-cleanup-exclusions', targetPaths),
  ignoreCleanupSelection: (token, selection) => ipcRenderer.invoke('trashvoid:ignore-cleanup-selection', { token, selection }),
  runQuickAudit: drive => ipcRenderer.invoke('trashvoid:quick-audit', drive),
  lastQuickAudit: drive => ipcRenderer.invoke('trashvoid:last-quick-audit', drive),
  onAuditChanged: callback => {
    const listener = (_event, result) => callback(result)
    ipcRenderer.on('trashvoid:audit-changed', listener)
    return () => ipcRenderer.removeListener('trashvoid:audit-changed', listener)
  },
  auditCleanup: (ids, deleteMode = 'recycle', auditToken) => ipcRenderer.invoke('trashvoid:audit-cleanup', { ids, deleteMode, auditToken }),
  prepareCleanup: () => ipcRenderer.invoke('trashvoid:prepare-cleanup'),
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
  cleanup: (scanToken, itemIds, allowCaution = false, deleteMode = 'recycle') => ipcRenderer.invoke('trashvoid:cleanup', {
    scanToken,
    itemIds,
    allowCaution,
    deleteMode
  }),
  onCleanupProgress: (callback) => {
    const listener = (_event, progress) => callback(progress)
    ipcRenderer.on('trashvoid:cleanup-progress', listener)
    return () => ipcRenderer.removeListener('trashvoid:cleanup-progress', listener)
  },
  openRecycleBin: () => ipcRenderer.invoke('trashvoid:open-recycle-bin'),
  restoreLastCleanup: token => ipcRenderer.invoke('trashvoid:restore-last-cleanup', token)
})
