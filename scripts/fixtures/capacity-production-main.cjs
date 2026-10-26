const { app } = require('electron')
const path = require('node:path')
if (!process.env.TV_CAPACITY_TEST_DATA || !process.env.TV_CAPACITY_TEST_ASAR || process.argv.includes('--scheduled-clean')) throw Error('Isolated capacity test configuration required')
app.setPath('userData', process.env.TV_CAPACITY_TEST_DATA)
app.disableHardwareAcceleration()
Object.defineProperty(app, 'isPackaged', { get: () => true })
const blocked = process.env.TV_CAPACITY_TEST_BLOCK || 'index'
if (!['index', 'drive', 'context', 'response'].includes(blocked)) throw Error('Unknown isolated prerequisite fixture')
const source = process.env.TV_CAPACITY_TEST_ASAR
const samples = path.join(path.dirname(process.env.TV_CAPACITY_TEST_DATA), 'samples')
global.capacityFixtureTrace = require('./unified-index-isolation.cjs').isolateUnifiedIndex(source, [samples], [], async config => {
  if (blocked !== 'index') return
  global.capacityFixtureBlocked = 'index'
  while (!Atomics.load(new Int32Array(config.cancellation), 0)) await new Promise(resolve => setTimeout(resolve, 10))
  throw Object.assign(Error('Isolated base scan cancelled'), { code: 'ABORT_ERR' })
})
const scanner = require(path.join(source, 'electron/scanner.js'))
scanner.listDrivesAsync = async () => [{ letter: 'C:', usedBytes: 1000000, totalBytes: 2000000 }]
scanner.readDriveStatsAsync = async () => {
  if (blocked === 'drive') { global.capacityFixtureBlocked = 'drive'; return new Promise(() => {}) }
  return { letter: 'C:', usedBytes: 1000000, totalBytes: 2000000 }
}
require(path.join(source, 'electron/cloud-storage.js')).refreshStorageRoots = async () => []
const advanced = require(path.join(source, 'electron/advanced-tools.js'))
advanced.listInstalledApps = async () => []
advanced.listRegisteredApps = async () => []
advanced.listWindowsAppxApps = async () => []
require(path.join(source, 'electron/software-catalog.js')).listUserSoftware = async () => []
require(path.join(source, 'electron/windows-residue.js')).createWindowsResidueAdapter = () => ({
  registeredApps: async () => {
    if (blocked === 'context') { global.capacityFixtureBlocked = 'context'; return new Promise(() => {}) }
    return []
  }
})
global.capacityFixtureEnrichmentCalls = 0
const recognition = require(path.join(source, 'electron/recognition-engine.js'))
const enrich = recognition.enrichRecognitionRows
recognition.enrichRecognitionRows = (rows, options) => {
  global.capacityFixtureEnrichmentCalls += rows.length
  return enrich(rows, options)
}
if (blocked === 'response') {
  const capacity = require(path.join(source, 'electron/capacity-session.js'))
  const create = capacity.createCapacitySession
  capacity.createCapacitySession = (...args) => {
    const handle = create(...args)
    handle.result.then(() => { global.capacityFixtureWorkerCompleted = true }, () => {})
    return handle
  }
  const preferences = require(path.join(source, 'electron/space-advice-preferences.js'))
  const createStore = preferences.createAdvicePreferenceStore
  preferences.createAdvicePreferenceStore = (...args) => {
    const store = createStore(...args), list = store.list; let reads = 0
    return { ...store, list: () => {
      if (++reads === 2) { global.capacityFixtureBlocked = 'response'; return new Promise(() => {}) }
      return list()
    } }
  }
}
app.on('browser-window-created', (_event, window) => { window.hide(); window.on('ready-to-show', () => window.hide()) })
require(path.join(process.env.TV_CAPACITY_TEST_ASAR, 'electron/main.js'))
