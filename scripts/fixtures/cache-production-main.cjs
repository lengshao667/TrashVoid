const { app } = require('electron')
const fs = require('node:fs/promises')
const path = require('node:path')
const root = process.env.TV_CACHE_TEST_ROOT, archive = process.env.TV_CACHE_TEST_ASAR
if (!path.isAbsolute(root || '') || !path.basename(root).startsWith('trashvoid-cache-production-') || !path.isAbsolute(archive || '')) throw Error('Explicit isolated cache test paths required')
app.setPath('userData', path.join(root, 'user-data')); app.disableHardwareAcceleration()
require('./unified-index-isolation.cjs').isolateUnifiedIndex(archive, [root], [app.getPath('userData')])
Object.defineProperty(app, 'isPackaged', { get: () => true })
const advanced = require(path.join(archive, 'electron/advanced-tools.js'))
advanced.listRegisteredApps = async () => []; advanced.listInstalledApps = async () => []; advanced.listWindowsAppxApps = async () => []
require(path.join(archive, 'electron/software-catalog.js')).listUserSoftware = async () => []
require(path.join(archive, 'electron/windows-residue.js')).createWindowsResidueAdapter = () => ({ registeredApps: async () => [] })
require(path.join(archive, 'electron/cloud-storage.js')).refreshStorageRoots = async () => []
const drive = { letter: path.parse(root).root.slice(0, 2), usedGb: 1, totalGb: 2, freeGb: 1 }
require(path.join(archive, 'electron/scanner.js')).listDrivesAsync = async () => [drive]
const { SCAN_CACHE_VERSION, createCacheContentVersion } = require(path.join(archive, 'electron/cache-content-version.js'))
const getContentVersion = createCacheContentVersion({ root: archive })
global.seedCacheFixture = async mode => {
  const { getRuleUpdateStatus } = require(path.join(archive, 'electron/rule-update-manager.js'))
  const started = Date.now(), contentVersion = await getContentVersion()
  const payload = { version: SCAN_CACHE_VERSION, contentVersion, ruleSetVersion: getRuleUpdateStatus().version, savedAt: new Date().toISOString(),
    result: { drive, categories: [], cleanupGroups: [], partial: false } }
  if (mode === 'old-schema') { payload.version = 20; delete payload.contentVersion }
  if (mode === 'old-content') payload.contentVersion = '0'.repeat(64)
  if (mode === 'old-rules') payload.ruleSetVersion = 'old-fixture-rules'
  const directory = path.join(root, 'user-data')
  await fs.mkdir(directory, { recursive: true }); await fs.writeFile(path.join(directory, 'last-scan.json'), JSON.stringify(payload))
  return { contentVersion, fingerprintMs: Date.now() - started }
}
app.on('browser-window-created', (_event, window) => { window.hide(); window.on('ready-to-show', () => window.hide()) })
require(path.join(archive, 'electron/main.js'))
