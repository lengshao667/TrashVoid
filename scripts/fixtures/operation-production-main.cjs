const { app, dialog, BrowserWindow, shell } = require('electron')
const path = require('node:path')
const fs = require('node:fs')
const root = process.env.TV_OPERATION_IPC_ROOT, archive = process.env.TV_OPERATION_IPC_ASAR
if (!path.isAbsolute(root || '') || !path.basename(root).startsWith('trashvoid-operation-ipc-') || !path.isAbsolute(archive || '')) throw Error('Explicit isolated operation test paths required')
const duplicateRoot = process.env.TV_OPERATION_DUPLICATE_ROOT
if (!path.isAbsolute(duplicateRoot || '') || !path.basename(duplicateRoot).startsWith('tv-duplicate-ipc-')) throw Error('Explicit isolated duplicate test path required')
app.setPath('userData', path.join(root, 'user-data'))
require('./unified-index-isolation.cjs').isolateUnifiedIndex(archive, [root, duplicateRoot], [app.getPath('userData')])
app.disableHardwareAcceleration()
Object.defineProperty(app, 'isPackaged', { get: () => true })
const fixture = global.operationFixture = { notices: [], launches: 0, guiScans: 0 }
fixture.trashCalls = 0
shell.trashItem = async () => { fixture.trashCalls++; throw Error('No real recycle operation permitted in this fixture') }
fixture.filterIgnored = async target => {
  const exclusions = require(path.join(archive, 'electron/exclusion-manager.js'))
  return exclusions.filterCleanupItems([{ id: 'ignored-child', path: target }], await exclusions.listCleanupExclusions(app.getPath('userData')))
}
const record = { id: 'operation-fixture-app', name: 'Operation IPC Fixture', publisher: 'Fixture Publisher',
  registryKey: 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\OperationFixture',
  location: path.join(root, 'Program'), uninstallCommand: '"' + path.join(root, 'Program/uninstall.exe') + '"',
  source: 'installed-registry', identityVerified: true, uninstallAvailable: true, bytes: 1024 }
let records = [record], finish
const nativeFinished = new Promise(done => { finish = done })
fixture.finish = () => { records = []; finish({ exitCode: 0 }) }
dialog.showMessageBox = async (...args) => { fixture.notices.push(args.at(-1).message); return { response: 0 } }
const lock = require(path.join(archive, 'electron/file-operation-lock.js'))
const createGate = lock.createFileOperationGate
lock.createFileOperationGate = options => {
  const gate = createGate(options)
  if (!options.filename) fixture.gate = gate
  return gate
}
const advanced = require(path.join(archive, 'electron/advanced-tools.js'))
advanced.findDuplicates = async () => {
  const { fileIdentity, statTimeMs } = require(path.join(archive, 'electron/file-operation-guard.js'))
  const files = ['shared-keeper.mp4', 'independent-copy.mp4'].map(name => path.join(duplicateRoot, name))
  const copies = files.map(file => {
    const stat = fs.statSync(file, { bigint: true })
    return { path: file, bytes: Number(stat.size), mtimeMs: statTimeMs(stat), fileIdentity: fileIdentity(stat), ...advanced.explainAdvancedFile(file) }
  })
  return { scannedFiles: 2, groups: [{ id: 'legacy-shared-group', files, copies,
    hash: require('node:crypto').createHash('sha256').update(fs.readFileSync(files[0])).digest('hex') }] }
}
advanced.listRegisteredApps = async () => records
advanced.listInstalledApps = async () => records
advanced.listWindowsAppxApps = async () => []
const catalog = require(path.join(archive, 'electron/software-catalog.js'))
catalog.listUserSoftware = async () => []
require(path.join(archive, 'electron/cloud-storage.js')).refreshStorageRoots = async () => []
require(path.join(archive, 'electron/windows-residue.js')).createWindowsResidueAdapter = () => ({
  registeredApps: async () => records, capture: async () => [], references: async () => ({ complete: true, items: [] }),
  read: async () => null, remove: async () => { throw Error('No real registry change allowed') }, restore: async () => { throw Error('No real registry change allowed') }
})
const uninstaller = require(path.join(archive, 'electron/application-uninstaller.js'))
const createUninstaller = uninstaller.createApplicationUninstaller
uninstaller.createApplicationUninstaller = options => createUninstaller({ ...options,
  inspectExecutable: async () => null, planOptions: { exists: async () => true },
  captureResidue: async () => ({ blocked: 'Synthetic operation test; no actual application is removed.' }),
  onRemoved: async () => null,
  launch: async () => { fixture.gate.assertHeld(); fixture.launches++; return nativeFinished }
})
const scanner = require(path.join(archive, 'electron/scanner.js'))
scanner.listDrivesAsync = async () => [{ letter: 'C:', usedGb: 1, totalGb: 2 }]
scanner.scanDrive = async () => {
  if (process.argv.includes('--scheduled-clean')) {
    fs.writeFileSync(path.join(root, 'unexpected-scan.txt'), 'a busy scheduled job must never scan')
    throw Error('No scheduled scanning permitted while an operation is running')
  }
  // The real App starts its daily analysis after the shared startup scan. Keep
  // that GUI request isolated; only the scheduled process is forbidden to scan.
  fixture.guiScans++
  return { drive: 'C:', cleanupGroups: [{ key: 'safe', items: [] }, { key: 'caution', items: [] }],
    statistics: [], largeFiles: [], software: [], totalBytes: 0 }
}
app.on('browser-window-created', (_event, window) => {
  window.hide(); window.on('ready-to-show', () => window.hide())
  fixture.window = window
})
fixture.windowAlive = () => BrowserWindow.getAllWindows().some(window => !window.isDestroyed())
require(path.join(archive, 'electron/main.js'))
