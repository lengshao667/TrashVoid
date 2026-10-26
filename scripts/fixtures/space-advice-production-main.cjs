const { app } = require('electron')
const path = require('node:path')
const fs = require('node:fs')
if (!process.env.TV_ADVICE_TEST_ASAR || !process.env.TV_ADVICE_TEST_DATA || !process.env.TV_ADVICE_TEST_FILE) throw Error('Isolated advice test paths required')
app.setPath('userData', process.env.TV_ADVICE_TEST_DATA)
require('./unified-index-isolation.cjs').isolateUnifiedIndex(process.env.TV_ADVICE_TEST_ASAR, [path.dirname(process.env.TV_ADVICE_TEST_DATA), path.dirname(process.env.TV_ADVICE_TEST_FILE)], [app.getPath('userData')])
app.disableHardwareAcceleration()
Object.defineProperty(app, 'isPackaged', { get: () => true })
const root = process.env.TV_ADVICE_TEST_ASAR
const advanced = require(path.join(root, 'electron/advanced-tools.js'))
const fixtureApp = { id: 'test-app', name: 'Test app', location: path.dirname(process.env.TV_ADVICE_TEST_FILE) + '\\App', bytes: 500 * 1024 ** 2, uninstallAvailable: true }
advanced.listInstalledApps = async () => [fixtureApp]
advanced.listRegisteredApps = async () => []
advanced.listWindowsAppxApps = async () => []
const residue = require(path.join(root, 'electron/windows-residue.js'))
const originalAdapter = residue.createWindowsResidueAdapter
residue.createWindowsResidueAdapter = (...args) => ({ ...originalAdapter(...args), registeredApps: async () => [] })
require(path.join(root, 'electron/capacity-session.js')).createCapacitySession = selectedRoot => {
  const target = process.env.TV_ADVICE_TEST_FILE, stat = fs.statSync(target)
  const preferencesFile = path.join(process.env.TV_ADVICE_TEST_DATA, 'space-advice-kept.json')
  const kept = fs.existsSync(preferencesFile) ? JSON.parse(fs.readFileSync(preferencesFile, 'utf8')).items : []
  const hidden = kept.some(item => item.itemType === 'file' && item.path.toLowerCase() === target.toLowerCase())
  if (path.resolve(selectedRoot) !== path.dirname(process.env.TV_ADVICE_TEST_FILE)) throw Error('Unexpected advice fixture scope')
  return { result: Promise.resolve({ root: selectedRoot, files: 1, bytes: stat.size, directories: 1, unreadable: 0,
    roots: [], issues: [], cancelled: false, partial: false, scannedAt: new Date().toISOString(),
    adviceCandidates: hidden ? [] : [{ id: 'test-file', name: path.basename(target), path: target, bytes: stat.size, mtimeMs: stat.mtimeMs }] }),
    getPage: async () => ({ children: [] }), dispose: () => {}, cancel: () => {} }
}
app.on('browser-window-created', (_event, window) => { window.hide(); window.on('ready-to-show', () => window.hide()) })
require(path.join(root, 'electron/main.js'))
