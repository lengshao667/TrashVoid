const { app } = require('electron')
const path = require('node:path')
const assert = require('node:assert/strict')
const root = process.env.TV_STARTUP_ROOT, source = process.env.TV_STARTUP_SOURCE
if (!path.isAbsolute(root || '') || !path.basename(root).startsWith('tv-startup-comparison-') || !path.isAbsolute(source || '')) throw Error('Explicit benchmark paths required')
const data = path.join(root, 'samples'), profile = process.env.TV_STARTUP_PROFILE
if (!path.isAbsolute(profile || '') || path.dirname(profile) !== root) throw Error('Invalid benchmark profile')
app.setPath('userData', profile); app.disableHardwareAcceleration()
Object.defineProperty(app, 'isPackaged', { get: () => true })
const trace = global.startupTrace = { scans: [], completedFiles: [], violations: [], errors: [] }
const indexFile = path.join(source, 'electron/unified-index.js')
const index = require(indexFile), create = index.createUnifiedIndex
let nativeWorker = index.workerScan
if (!nativeWorker) {
  // The frozen version kept this function private. Export it from an in-memory
  // copy only; neither its implementation nor the frozen files are changed.
  const Module = require('node:module'), captured = new Module(indexFile, module)
  captured.filename = indexFile; captured.paths = Module._nodeModulePaths(path.dirname(indexFile))
  captured._compile(require('node:fs').readFileSync(indexFile, 'utf8') + '\nmodule.exports.workerScan = workerScan\n', indexFile)
  nativeWorker = captured.exports.workerScan
}
assert.equal(typeof nativeWorker, 'function')
const { key, inside } = require(path.join(source, 'electron/unified-index-store.js'))
const volume = path.parse(data).root
const mapRoot = target => key(target) === key(volume) ? data : target
require(path.join(source, 'electron/windows-change-journal.js')).createChangeJournal = () => null
index.createUnifiedIndex = options => {
  const engine = create({ ...options, changeJournal: null, syncInterval: 0, scan: async (target, filename, settings) => {
    if (key(target) !== key(data)) { trace.violations.push(target); throw Error('Benchmark scan escaped its own sample root') }
    trace.scans.push(target)
    const result = await nativeWorker(target, filename, settings).catch(error => { trace.errors.push(error.message); throw error })
    trace.completedFiles.push(result.files)
    return result
  } })
  // Retarget only the retired volume API. Database reads retain their real implementation.
  return new Proxy(engine, { get(target, name) {
    if (name === 'rootFor') return value => { assert.ok(inside(value, volume)); return data }
    if (['ensure', 'ready', 'read', 'cancel', 'permissionPlan', 'retryPermissions', 'skipPermissions', 'forgetMissing'].includes(name)) return (root, ...args) => target[name](mapRoot(root), ...args)
    if (name === 'files') return (root, selected = root, ...args) => target.files(mapRoot(root), mapRoot(selected), ...args)
    if (name === 'filesystem') return async (root, ...args) => {
      const io = await target.filesystem(mapRoot(root), ...args)
      return { ...io, lstat: (value, ...args) => io.lstat(mapRoot(value), ...args), stat: (value, ...args) => io.stat(mapRoot(value), ...args),
        readdir: (value, ...args) => io.readdir(mapRoot(value), ...args) }
    }
    return typeof target[name] === 'function' ? target[name].bind(target) : target[name]
  } })
}
const scanner = require(path.join(source, 'electron/scanner.js'))
scanner.listDrivesAsync = async () => [{ letter: volume.slice(0, 2), usedGb: 1, totalGb: 2 }]
scanner.readDriveStatsAsync = async () => ({ letter: volume.slice(0, 2), usedBytes: 1024, freeBytes: 1024 })
const storage = require(path.join(source, 'electron/cloud-storage.js'))
storage.refreshStorageRoots = async () => []; storage.setStorageRoots([])
const advanced = require(path.join(source, 'electron/advanced-tools.js'))
advanced.listRegisteredApps = async () => []; advanced.listInstalledApps = async () => []; advanced.listWindowsAppxApps = async () => []
require(path.join(source, 'electron/software-catalog.js')).listUserSoftware = async () => []
require(path.join(source, 'electron/windows-residue.js')).createWindowsResidueAdapter = () => ({ registeredApps: async () => [], capture: async () => [], references: async () => ({ complete: true, items: [] }) })
require(path.join(source, 'electron/elevated-index-reader.js')).requestElevatedRead = async () => { throw Error('No elevation permitted in startup measurement') }
app.on('browser-window-created', (_event, window) => { window.show = () => {}; window.focus = () => {}; window.hide() })
require(path.join(source, 'electron/main.js'))
