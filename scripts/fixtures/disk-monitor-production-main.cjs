const { app } = require('electron')
const path = require('node:path')
const root = process.env.TV_MONITOR_IPC_ROOT, archive = process.env.TV_MONITOR_IPC_ASAR
if (!path.isAbsolute(root || '') || !path.basename(root).startsWith('trashvoid-monitor-ipc-') || !path.isAbsolute(archive || '')) {
  throw Error('Explicit isolated monitor test paths required')
}
app.setPath('userData', path.join(root, 'user-data'))
require('./unified-index-isolation.cjs').isolateUnifiedIndex(archive, [root], [app.getPath('userData')])
app.disableHardwareAcceleration()
Object.defineProperty(app, 'isPackaged', { get: () => true })
const fixture = global.monitorFixture = {}
const lock = require(path.join(archive, 'electron/file-operation-lock.js'))
const createGate = lock.createFileOperationGate
lock.createFileOperationGate = options => {
  const gate = createGate(options)
  if (!options.filename) fixture.gate = gate
  return gate
}
fixture.beginBusy = async () => {
  let started
  const ready = new Promise(resolve => { started = resolve })
  fixture.busyJob = fixture.gate.run(() => new Promise(resolve => { fixture.releaseBusy = resolve; started() }))
  await ready
}
fixture.endBusy = async () => { fixture.releaseBusy(); await fixture.busyJob }
const scanner = require(path.join(archive, 'electron/scanner.js'))
scanner.listDrivesAsync = async () => [{ letter: 'C:', usedGb: 1, totalGb: 2 }, { letter: 'D:', usedGb: 1, totalGb: 2 }]
scanner.readDriveStatsAsync = async drive => {
  if (!['C:', 'D:'].includes(drive)) throw Error('Only isolated fixture drives are allowed')
  return { letter: path.join(root, drive === 'C:' ? 'disk-c' : 'disk-d') }
}
scanner.scanDrive = async () => { throw Error('Real user disk scanning is forbidden in this fixture') }
const storage = require(path.join(archive, 'electron/cloud-storage.js'))
storage.refreshStorageRoots = async () => []
storage.setStorageRoots([])
const monitor = require(path.join(archive, 'electron/disk-monitor.js'))
const createMonitor = monitor.createDiskMonitor
// A temporary directory stands in for a volume root; normalize its trailing slash.
monitor.createDiskMonitor = options => createMonitor({ ...options, validateDrive: async drive => {
  const target = path.resolve(await options.validateDrive(drive))
  if (![path.join(root, 'disk-c'), path.join(root, 'disk-d')].includes(target)) throw Error('Unexpected fixture root')
  return target
} })
app.on('browser-window-created', (_event, window) => { window.hide(); window.on('ready-to-show', () => window.hide()) })
require(path.join(archive, 'electron/main.js'))
