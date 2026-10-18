const { app, safeStorage } = require('electron')
const fs = require('node:fs/promises')
const path = require('node:path')
const root = process.env.TV_RESIDUE_TEST_ROOT, archive = process.env.TV_RESIDUE_TEST_ASAR
if (!path.isAbsolute(root || '') || !path.basename(root).startsWith('trashvoid-residue-ipc-') || !path.isAbsolute(archive || '')) throw Error('Explicit isolated test paths required')
app.setPath('userData', path.join(root, 'user-data'))
require('./unified-index-isolation.cjs').isolateUnifiedIndex(archive, [root], [app.getPath('userData')])
app.disableHardwareAcceleration()
// The harness loads a packaged archive, not an arbitrary development URL.
Object.defineProperty(app, 'isPackaged', { get: () => true })
const record = { id: 'test-app', registryKey: 'HKCU\\Uninstall\\FixtureApp', name: 'Residue IPC Fixture', location: path.join(root, 'Program'), source: 'installed-registry' }
const state = global.residueWorkspaceFixture = { reinstalled: false, removed: 0, restored: 0, createdHistory: false, id: '44444444-4444-4444-8444-444444444444' }
const registered = async () => state.reinstalled ? [record] : []
const advanced = require(path.join(archive, 'electron/advanced-tools.js'))
advanced.listRegisteredApps = registered; advanced.listInstalledApps = registered; advanced.listWindowsAppxApps = async () => []
require(path.join(archive, 'electron/software-catalog.js')).listUserSoftware = async () => []
const windows = require(path.join(archive, 'electron/windows-residue.js'))
windows.createWindowsResidueAdapter = () => ({ registeredApps: registered, capture: async () => [], references: async () => ({ complete: true, items: [] }),
  read: async () => null, remove: async () => { state.removed++; throw Error('No registry mutation permitted in fixture') }, restore: async () => { state.restored++; throw Error('No registry restoration permitted in fixture') } })
const scanner = require(path.join(archive, 'electron/scanner.js'))
scanner.listDrivesAsync = async () => [{ letter: path.parse(root).root.slice(0, 2), usedGb: 100, totalGb: 256 }]
app.on('browser-window-created', (_event, window) => { window.hide(); window.on('ready-to-show', () => window.hide()) })
global.residueWorkspaceReady = app.whenReady().then(async () => {
  const { createUninstallHistoryStore } = require(path.join(archive, 'electron/uninstall-history.js'))
  const { scanTree } = require(path.join(archive, 'electron/uninstall-residue-policy.js'))
  const store = createUninstallHistoryStore({ directory: path.join(root, 'user-data', 'uninstall-history'), encryption: safeStorage })
  global.residueProofDiagnostics = async () => {
    const saved = (await store.list()).records[0]
    const file = saved.baseline.tree.files.find(item => item.name === 'engine.dll' || path.basename(item.path) === 'engine.dll')
    const actual = require(path.join(archive, 'electron/uninstall-residue-policy.js')).statStamp(await fs.lstat(file.path, { bigint: true }))
    return { saved: file.stamp, actual, differingFields: file.stamp.map((value, index) => value === actual[index] ? null : ['device', 'identity', 'size', 'modified', 'changed', 'created'][index]).filter(Boolean) }
  }
  if (!(await store.list()).records.length) {
    await fs.mkdir(record.location, { recursive: true })
    await fs.writeFile(path.join(record.location, 'engine.dll'), 'synthetic fixture engine, not an executable')
    await fs.writeFile(path.join(record.location, 'settings.json'), '{"preserve":"personal fixture data"}')
    const tree = await scanTree(record.location, { fresh: true })
    await store.remember({ id: state.id, record, baseline: { root: record.location, tree, registry: [], warnings: [] }, restartRequired: false })
    state.createdHistory = true
  }
})
require(path.join(archive, 'electron/main.js'))
