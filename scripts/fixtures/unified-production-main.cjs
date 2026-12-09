const { app, shell } = require('electron')
const path = require('node:path')
const root = process.env.TV_UNIFIED_IPC_ROOT, source = process.env.TV_UNIFIED_IPC_SOURCE
if (!path.isAbsolute(root || '') || !path.basename(root).startsWith('tv-unified-ipc-') || !path.isAbsolute(source || '')) throw Error('Explicit isolated unified scan paths required')
app.setPath('userData', path.join(root, 'user-data')); app.disableHardwareAcceleration()
Object.defineProperty(app, 'isPackaged', { get: () => true })
global.fixturePauseAfterRead = false
const scopedScan = require(path.join(source, 'electron/scoped-index-scan.js')), selectScope = scopedScan.selectedScanRoot
scopedScan.selectedScanRoot = async (...args) => {
  if (global.fixturePauseScope) {
    global.fixturePauseScope = false; global.fixtureScopePaused = true
    await new Promise(resolve => { global.fixtureReleaseScope = resolve })
    global.fixtureScopePaused = false
  }
  return selectScope(...args)
}
global.unifiedTrace = require('./unified-index-isolation.cjs').isolateUnifiedIndex(source, [path.join(root, 'data')], [], async config => {
  if (!global.fixturePauseAfterRead) return
  global.fixturePauseAfterRead = false; global.fixtureReadPaused = true
  // Test-only lifecycle barrier, never used as a performance measurement.
  await new Promise((resolve, reject) => {
    const timeout = setTimeout(() => { clearInterval(timer); reject(Error('Fixture cancellation did not reach the reader')) }, 8000)
    const timer = setInterval(() => {
      if (!Atomics.load(new Int32Array(config.cancellation), 0)) return
      clearInterval(timer); clearTimeout(timeout)
      setTimeout(() => { global.fixtureReadPaused = false; resolve() }, global.fixtureQuitDelay || 0)
    }, 10)
  })
})
// Cancellation scenarios need an active reader. Normal requests still exercise persisted reuse.
const indexModule = require(path.join(source, 'electron/unified-index.js'))
const createIndex = indexModule.createUnifiedIndex
indexModule.createUnifiedIndex = options => {
  const index = createIndex(options)
  const ready = index.ready
  return { ...index, ready: (...args) => global.fixturePauseAfterRead ? Promise.resolve(null) : ready(...args) }
}
app.on('will-quit', () => {
  if (global.fixtureQuitAudit) require('node:fs').writeFileSync(path.join(root, 'quit-audit.json'), JSON.stringify({
    readerStillRunning: global.fixtureReadPaused, tasks: global.unifiedTrace.requests.length, violations: global.unifiedTrace.scopeViolations
  }))
})
global.permissionLaunches = 0
require(path.join(source, 'electron/elevated-index-reader.js')).requestElevatedRead = async () => { global.permissionLaunches++; throw Error('Real elevation forbidden in isolated IPC verification') }
global.readNativeJournalProbe = async () => {
  const fs = require('node:fs/promises'), journal = require(path.join(source, 'electron/windows-change-journal.js')).createChangeJournal()
  try {
    const volume = path.parse(root).root, point = await journal.query(volume), page = await journal.read(volume, point, point.next, point.next)
    const id = String((await fs.lstat(root, { bigint: true })).ino), locations = await journal.resolve(volume, [id])
    return { readable: true, emptyBoundedRead: page.rows.length === 0, resolvedOwnDirectory: path.resolve(locations[0].path) === path.resolve(root) }
  } finally { journal.dispose() }
}
process.env.TEMP = path.join(root, 'data', 'Temp')
process.env.LOCALAPPDATA = path.join(root, 'data', 'Local')
process.env.APPDATA = path.join(root, 'data', 'Roaming')
process.env.WINDIR = path.join(root, 'data', 'Windows')
process.env.PROGRAMDATA = path.join(root, 'data', 'ProgramData')
const historical = require(path.join(source, 'electron/historical-leftovers.js'))
const multiDriveStandardRoots = historical.multiDriveStandardRoots
// Keep the packaged verification inside the fixture instead of visiting real ProgramData.
historical.multiDriveStandardRoots = roots => multiDriveStandardRoots(roots, [])
const advanced = require(path.join(source, 'electron/advanced-tools.js'))
advanced.listRegisteredApps = async () => []; advanced.listWindowsAppxApps = async () => []; advanced.listInstalledApps = async () => []
const findDuplicates = advanced.findDuplicates
advanced.findDuplicates = async (...args) => {
  if (!global.fixtureDuplicateRecordFailure) return findDuplicates(...args)
  const copy = { id: 'fixture-copy', path: path.join(root, 'data', 'Temp', 'fixture-0.tmp'), bytes: 26 }
  return { groups: [{ id: 'fixture-group', name: 'fixture', count: 2, copies: [copy], files: [copy.path] }], total: 1,
    loadPage: async () => ({ groups: [], total: 0 }),
    execute: async (_id, _keep, _trash, options) => {
      if (options?.retireAfterSuccess !== true) throw Error('Retired result handling was not enabled')
      if (global.fixtureDuplicateRecordFailure === 'moved') return { count: 1, failed: 0, results: [{ status: 'trashed' }] }
      return { count: 0, failed: 1, needsRescan: true, warning: 'fixture record failure', results: [] }
    },
    dispose: async () => { global.fixtureDuplicateDisposals = (global.fixtureDuplicateDisposals || 0) + 1 } }
}
require(path.join(source, 'electron/software-catalog.js')).listUserSoftware = async () => []
require(path.join(source, 'electron/windows-residue.js')).createWindowsResidueAdapter = () => ({ registeredApps: async () => [],
  capture: async () => [], references: async () => ({ complete: true, items: [] }), read: async () => null,
  remove: async () => { throw Error('Real registry mutations forbidden in isolated IPC fixture') } })
const residue = require(path.join(source, 'electron/uninstall-residue-manager.js')), createResidue = residue.createUninstallResidueManager
residue.createUninstallResidueManager = options => { const manager = createResidue(options); global.fixtureResidueManager = manager; return manager }
const inspector = require(path.join(source, 'electron/file-inspector.js')), createInspector = inspector.createFileInspector
inspector.createFileInspector = options => {
  const instance = createInspector(options), trash = instance.trash
  instance.trash = (id, ownerId) => {
    if (global.fixtureAllowInvalidation && id === 'fixture-invalidate') { global.fixtureInvalidations = (global.fixtureInvalidations || 0) + 1; return { success: true } }
    return trash(id, ownerId)
  }
  return instance
}
const history = require(path.join(source, 'electron/uninstall-history.js')), createHistory = history.createUninstallHistoryStore
history.createUninstallHistoryStore = options => { const store = createHistory(options); global.fixtureHistoryStore = store; return store }
require(path.join(source, 'electron/cloud-storage.js')).refreshStorageRoots = async () => []
require(path.join(source, 'electron/scanner.js')).listDrivesAsync = async () => [{ letter: path.parse(root).root.slice(0, 2), usedGb: 1, totalGb: 2 }]
shell.trashItem = async () => { throw Error('Actual cleanup forbidden in unified IPC fixture') }
app.on('browser-window-created', (_event, window) => { window.hide(); window.on('ready-to-show', () => window.hide()) })
require(path.join(source, 'electron/main.js'))
