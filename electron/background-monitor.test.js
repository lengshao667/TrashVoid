const test = require('node:test')
const assert = require('node:assert/strict')
const { EventEmitter } = require('node:events')
const fs = require('node:fs/promises')
const path = require('node:path')
const { createBackgroundMonitor } = require('./background-monitor')
const { lockGuiInstance } = require('./desktop-security')
const { createLargeFileManager } = require('./large-file-manager')

function fixture() {
  const state = { busy: false, quit: 0, opened: 0, notice: 0, errors: [], menu: [], paused: false, enabledDrives: ['C:'] }
  const tray = new EventEmitter()
  tray.setToolTip = text => state.tooltip = text
  tray.setContextMenu = menu => state.menu = menu
  tray.destroy = () => state.destroyed = true
  tray.isDestroyed = () => Boolean(state.destroyed)
  const monitor = { status: async () => ({ paused: state.paused, enabledDrives: state.enabledDrives, checking: false }),
    setPaused: async value => state.paused = value }
  const controller = createBackgroundMonitor({ app: { quit: () => state.quit++ }, createTray: () => tray, buildMenu: items => items,
    monitor, openWindow: () => state.opened++, isBusy: () => state.busy, onBusy: () => state.notice++, onError: error => state.errors.push(error.message) })
  return { state, tray, monitor, controller }
}

test('Tray keeps the monitor alive without requiring a hidden window', async () => {
  const f = fixture(); assert.equal(f.controller.start(), true); await f.controller.refresh()
  assert.equal(f.controller.keepAlive(), true)
  assert.ok(f.state.menu.some(item => item.label === '打开 TV'))
  f.tray.emit('click'); assert.equal(f.state.opened, 1)
  f.controller.dispose(); assert.equal(f.state.destroyed, true); assert.equal(f.controller.keepAlive(), false)
  f.tray.emit('click'); assert.equal(f.state.opened, 1)
})

test('Retired whole-drive monitoring cannot be presented or resumed from the tray', async () => {
  const f = fixture()
  f.monitor.status = async () => ({ automaticScanningAvailable: false, enabledDrives: ['C:'], paused: true, checking: false, runInBackground: true })
  f.monitor.setPaused = () => assert.fail('retired pause settings must not be changed')
  f.controller.start(); await f.controller.refresh()
  assert.match(f.state.tooltip, /自动全盘监管已停用/)
  assert.ok(f.state.menu.every(item => !/暂停自动检查|继续自动检查/.test(item.label || '')))
  assert.equal(f.controller.keepAlive(), true)
  f.controller.dispose()
})

test('Pause and resume actions use current state and refresh the menu', async () => {
  const f = fixture(); f.controller.start(); await f.controller.refresh()
  await f.state.menu.find(item => item.label === '暂停自动检查').click()
  assert.equal(f.state.paused, true); assert.match(f.state.tooltip, /暂停/)
  await f.state.menu.find(item => item.label === '继续自动检查').click()
  assert.equal(f.state.paused, false); assert.deepEqual(f.state.errors, [])
  f.state.enabledDrives = []; await f.controller.refresh()
  assert.equal(f.state.menu.find(item => item.label === '暂停自动检查').enabled, false)
  f.controller.dispose()
})

test('A state change during a pending tray refresh is not lost', async () => {
  const f = fixture(); let complete, calls = 0
  f.monitor.status = () => ++calls === 1 ? new Promise(resolve => complete = resolve) : Promise.resolve({ paused: true, enabledDrives: ['C:'], checking: false })
  f.controller.start(); await Promise.resolve()
  const refreshed = f.controller.refresh()
  complete({ paused: false, enabledDrives: ['C:'], checking: false })
  await refreshed
  assert.match(f.state.tooltip, /暂停/)
  assert.ok(f.state.menu.some(item => item.label === '继续自动检查'))
  f.controller.dispose()
})

test('Explicit exit stops keeping the application alive and disposes the tray', () => {
  const f = fixture(); f.controller.start()
  assert.equal(f.controller.requestQuit(), true); assert.equal(f.state.quit, 1)
  assert.equal(f.controller.keepAlive(), false); assert.equal(f.controller.isQuitting(), true)
  assert.equal(f.controller.requestQuit(), false)
  f.controller.dispose()
})

test('Busy cleanup blocks tray exit and cancelled quit restores the keep-alive state', () => {
  const f = fixture(); f.controller.start(); f.state.busy = true
  assert.equal(f.controller.requestQuit(), false); assert.equal(f.state.quit, 0); assert.equal(f.state.notice, 1)
  let prevented = false
  assert.equal(f.controller.beforeQuit({ preventDefault: () => prevented = true }), false)
  assert.equal(prevented, true); assert.equal(f.controller.keepAlive(), true)
  f.state.busy = false
  assert.equal(f.controller.beforeQuit({ preventDefault: () => assert.fail('not busy') }), true)
  assert.equal(f.controller.keepAlive(), false)
  f.controller.dispose()
})

test('Tray creation failure cannot leave an invisible application running', () => {
  const controller = createBackgroundMonitor({ createTray: () => { throw Error('tray unavailable') } })
  assert.equal(controller.start(), false); assert.equal(controller.keepAlive(), false)
  controller.dispose()
})

test('Closing the window follows the saved background choice, independently of automatic checks', async () => {
  const f = fixture()
  let runInBackground = false
  f.monitor.status = async () => ({ paused: true, enabledDrives: ['C:'], checking: false, runInBackground })
  f.controller.start(); await f.controller.refresh()
  assert.equal(f.controller.keepAlive(), false)
  assert.equal(f.state.quit, 0, 'changing the choice does not force-close an open window')
  runInBackground = true; await f.controller.refresh()
  assert.equal(f.controller.keepAlive(), true)
  f.monitor.status = async () => { throw Error('damaged settings') }
  await f.controller.refresh()
  assert.equal(f.controller.keepAlive(), false, 'unknown settings cannot silently keep TV resident')
  f.controller.dispose()
})

test('A second launch reopens a destroyed main window instead of silently disappearing', () => {
  const app = new EventEmitter(); let opened = 0
  app.requestSingleInstanceLock = () => true
  lockGuiInstance(app, { window: () => null, restoreWindow: () => opened++ })
  app.emit('second-instance'); assert.equal(opened, 1)
})

test('Closing a window releases GUI caches without changing the monitor or disk data', async () => {
  const source = await fs.readFile(path.join(__dirname, 'main.js'), 'utf8')
  const closed = source.slice(source.indexOf("window.on('closed'"), source.indexOf('return window', source.indexOf("window.on('closed'")))
  assert.match(closed, /fileInspector\.releaseOwner\(ownerId\)/)
  assert.match(closed, /largeFileManager\.releaseOwner\(ownerId\)/)
  assert.match(closed, /scanManifests\.clear\(\)/)
  assert.doesNotMatch(closed, /diskMonitor.*dispose|unlink|rmSync|deleteFile/)
  assert.match(source, /backgroundMonitor\?\.keepAlive\(\)/)
  assert.match(source, /!guiInitialized \|\| !app\.isReady\(\)/)
  assert.match(source, /const scanKey = scanId \|\| randomUUID\(\)/)
  assert.match(source, /window: \(\) => mainWindow === closingMainWindow \? null : mainWindow/)
  assert.match(closed, /pendingWindowOpen.*showMainWindow\(\)/)
  assert.match(source, /controller\.signal\.aborted \|\| event\.sender\.isDestroyed\(\)/)
  assert.doesNotMatch(source, /setLoginItemSettings|schtasks.*disk-monitor/)
})

test('Large-file plans belonging to other windows survive owner-specific cache cleanup', async () => {
  const manager = createLargeFileManager({ findLargeFiles: async () => ({ items: [] }), listRegisteredApps: async () => [], listExclusions: async () => [] })
  const first = await manager.find('C:', 1), second = await manager.find('C:', 2)
  manager.releaseOwner(1)
  await assert.rejects(manager.trash(first.token, 'any', 1), /已过期/)
  await assert.rejects(manager.trash(second.token, 'any', 2), error => !/已过期/.test(error.message))
})
