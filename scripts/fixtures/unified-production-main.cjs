const { app, shell } = require('electron')
const path = require('node:path')
const root = process.env.TV_UNIFIED_IPC_ROOT, source = process.env.TV_UNIFIED_IPC_SOURCE
if (!path.isAbsolute(root || '') || !path.basename(root).startsWith('tv-unified-ipc-') || !path.isAbsolute(source || '')) throw Error('Explicit isolated unified scan paths required')
app.setPath('userData', path.join(root, 'user-data')); app.disableHardwareAcceleration()
Object.defineProperty(app, 'isPackaged', { get: () => true })
global.unifiedTrace = require('./unified-index-isolation.cjs').isolateUnifiedIndex(source, [path.join(root, 'data')])
process.env.TEMP = path.join(root, 'data', 'Temp')
process.env.LOCALAPPDATA = path.join(root, 'data', 'Local')
process.env.APPDATA = path.join(root, 'data', 'Roaming')
const advanced = require(path.join(source, 'electron/advanced-tools.js'))
advanced.listRegisteredApps = async () => []; advanced.listWindowsAppxApps = async () => []; advanced.listInstalledApps = async () => []
require(path.join(source, 'electron/software-catalog.js')).listUserSoftware = async () => []
require(path.join(source, 'electron/windows-residue.js')).createWindowsResidueAdapter = () => ({ registeredApps: async () => [] })
require(path.join(source, 'electron/cloud-storage.js')).refreshStorageRoots = async () => []
require(path.join(source, 'electron/scanner.js')).listDrivesAsync = async () => [{ letter: path.parse(root).root.slice(0, 2), usedGb: 1, totalGb: 2 }]
shell.trashItem = async () => { throw Error('Actual cleanup forbidden in unified IPC fixture') }
app.on('browser-window-created', (_event, window) => { window.hide(); window.on('ready-to-show', () => window.hide()) })
require(path.join(source, 'electron/main.js'))
