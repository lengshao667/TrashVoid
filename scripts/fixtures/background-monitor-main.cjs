const path = require('node:path')
const Module = require('node:module')
const electron = require('electron')
const { app } = electron
const root = process.env.TV_BACKGROUND_ROOT, source = process.env.TV_BACKGROUND_SOURCE
if (!path.isAbsolute(root || '') || !path.basename(root).startsWith('trashvoid-background-') || !path.isAbsolute(source || '')) throw Error('Explicit isolated background test paths required')
app.setPath('userData', path.join(root, 'user-data'))
require('./unified-index-isolation.cjs').isolateUnifiedIndex(source, [root], [app.getPath('userData')])
const packagedResources = source.endsWith('.asar') ? path.dirname(source) : null
if (source.endsWith('.asar')) {
  Object.defineProperty(app, 'isPackaged', { get: () => true })
}
function fixtureIcon(icon) {
  if (!packagedResources) return icon
  // The QA executable has a read-only runtime resourcesPath, unlike the candidate's
  // installation location. Check the real main's choice and use its packaged icon.
  if (icon !== path.join(process.resourcesPath, 'trashvoid-blackhole.ico')) throw Error('Unexpected packaged icon requested')
  return path.join(packagedResources, 'trashvoid-blackhole.ico')
}
app.requestSingleInstanceLock = () => true // Do not signal the user's running TV instance.
const fixture = global.backgroundFixture = { peaks: [], menu: [] }
const scanner = require(path.join(source, 'electron/scanner.js'))
scanner.listDrivesAsync = async () => [{ letter: 'C:', usedGb: 1, totalGb: 2, freeGb: 1 }]
scanner.readDriveStatsAsync = async drive => {
  if (drive !== 'C:') throw Error('Only the isolated C fixture is available')
  return { letter: path.join(root, 'disk-c') }
}
scanner.scanDrive = async () => { throw Error('Real disk scanning forbidden') }
const storage = require(path.join(source, 'electron/cloud-storage.js'))
storage.refreshStorageRoots = async () => []
storage.setStorageRoots([])
const advanced = require(path.join(source, 'electron/advanced-tools.js'))
for (const key of ['listRegisteredApps', 'listInstalledApps', 'listWindowsAppxApps']) advanced[key] = async () => []
require(path.join(source, 'electron/software-catalog.js')).listUserSoftware = async () => []
const monitor = require(path.join(source, 'electron/disk-monitor.js')), createMonitor = monitor.createDiskMonitor
monitor.createDiskMonitor = options => fixture.monitor = createMonitor({ ...options, validateDrive: async drive => {
  const target = path.resolve(await options.validateDrive(drive))
  if (target !== path.join(root, 'disk-c')) throw Error('Unexpected fixture disk')
  return target
} })
const background = require(path.join(source, 'electron/background-monitor.js')), createBackground = background.createBackgroundMonitor
background.createBackgroundMonitor = options => fixture.background = createBackground(options)
const lock = require(path.join(source, 'electron/file-operation-lock.js')), createGate = lock.createFileOperationGate
lock.createFileOperationGate = options => {
  const gate = createGate(options)
  if (!options.filename) fixture.gate = gate
  return gate
}
fixture.beginBusy = async () => {
  let entered
  const started = new Promise(resolve => entered = resolve)
  fixture.busy = fixture.gate.run(() => new Promise(resolve => { fixture.releaseBusy = resolve; entered() }))
  await started
}
fixture.endBusy = async () => { fixture.releaseBusy(); await fixture.busy }
fixture.memory = () => {
  const metrics = app.getAppMetrics().map(row => ({ pid: row.pid, type: row.type, workingSetKb: row.memory.workingSetSize, privateKb: row.memory.privateBytes || 0 }))
  return { metrics, privateMb: metrics.reduce((sum, row) => sum + row.privateKb, 0) / 1024,
    workingSetMb: metrics.reduce((sum, row) => sum + row.workingSetKb, 0) / 1024, windows: electron.BrowserWindow.getAllWindows().length }
}
const NativeWindow = electron.BrowserWindow
function HiddenWindow(options) {
  const window = new NativeWindow({ ...options, icon: fixtureIcon(options.icon), show: false })
  // Keep this QA instance invisible, including tray and second-instance reopen tests.
  window.show = () => {}; window.focus = () => {}
  return window
}
HiddenWindow.getAllWindows = () => NativeWindow.getAllWindows()
const NativeTray = electron.Tray
function TestTray(icon) {
  const tray = new NativeTray(fixtureIcon(icon)), setTip = tray.setToolTip.bind(tray), setMenu = tray.setContextMenu.bind(tray)
  tray.setToolTip = value => setTip('TV 后台测试 · ' + value)
  tray.setContextMenu = menu => { fixture.menu = menu.items; setMenu(menu) }
  return tray
}
const load = Module._load
Module._load = function(request, parent, ...args) {
  if (request === 'electron' && parent?.filename === path.join(source, 'electron/main.js')) return new Proxy(electron, {
    get(target, key) {
      if (key === 'BrowserWindow') return HiddenWindow
      if (key === 'Tray') return TestTray
      if (key === 'dialog') return new Proxy(target.dialog, { get(dialog, method) {
        if (method === 'showMessageBox') return async () => { fixture.notices = (fixture.notices || 0) + 1; return { response: 0 } }
        return dialog[method]
      } })
      return target[key]
    }
  })
  return load.call(this, request, parent, ...args)
}
require(path.join(source, 'electron/main.js'))
Module._load = load
