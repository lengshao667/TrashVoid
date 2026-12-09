const test = require('node:test')
const assert = require('node:assert/strict')
const path = require('node:path')
const { pathToFileURL } = require('node:url')
const { EventEmitter } = require('node:events')
const { webUrl, localDesktopPath, createPageTrust, guardedIpc, secureWindow, lockGuiInstance, PRODUCTION_CSP } = require('./desktop-security')

test('Web links reject executable/local/custom schemes, credentials and control characters', () => {
  for (const value of ['file:///C:/Windows/System32/cmd.exe', 'javascript:alert(1)', 'data:text/html,hi', 'ms-settings:appsfeatures', 'https://name:pass@example.com', 'https://example.com\n']) assert.equal(webUrl(value), null)
  assert.equal(webUrl('https://example.com/help'), 'https://example.com/help')
  assert.equal(webUrl('http://example.com/help'), null, 'plain http is not allowed for outbound links')
})

test('Local desktop paths reject UNC network shares, device namespaces, relative paths and control characters', () => {
  for (const value of [
    '\\\\attacker.invalid\\share\\file.txt',
    '\\\\?\\C:\\Windows\\System32\\cmd.exe',
    '\\\\.\\pipe\\TrashVoid-mft-test',
    'relative\\file.txt',
    'C:\\Temp\\bad\0file.txt',
    'C:\\Temp\\bad\nfile.txt',
    ''
  ]) assert.equal(localDesktopPath(value, 'win32'), null)
  assert.equal(localDesktopPath('C:\\Users\\demo\\file.txt', 'win32'), 'C:\\Users\\demo\\file.txt')
  assert.equal(localDesktopPath('D:/Games/demo', 'win32'), 'D:\\Games\\demo')
})

test('Only the exact packaged page or configured loopback dev page is trusted', () => {
  const index = path.resolve('dist/index.html'), url = pathToFileURL(index).href
  const trust = createPageTrust({ indexFile: index })
  assert.equal(trust(url), true)
  assert.equal(trust(url + '?view=test#test'), true)
  for (const value of ['https://example.com', pathToFileURL(path.resolve('dist/another.html')).href, 'file:///C:/Other/index.html', 'about:blank']) assert.equal(trust(value), false)
  const dev = createPageTrust({ indexFile: index, packaged: false, devUrl: 'http://127.0.0.1:5173/' })
  assert.equal(dev('http://127.0.0.1:5173/?view=test'), true)
  for (const value of ['http://127.0.0.1:5174/', 'http://127.0.0.1:5173/other', 'http://localhost.evil.invalid:5173/']) assert.equal(dev(value), false)
  assert.throws(() => createPageTrust({ indexFile: index, packaged: false, devUrl: 'https://evil.invalid' }))
})

function fixture() {
  const frame = { processId: 1, routingId: 2, parent: null, url: 'https://trusted.invalid/' }
  const sender = { mainFrame: frame, isDestroyed: () => false }
  return { frame, sender, event: { sender, senderFrame: frame }, window: { webContents: sender, isDestroyed: () => false } }
}
test('Every IPC call rejects foreign windows, iframe callers and navigated pages before reaching handlers', async () => {
  const f = fixture(), callbacks = new Map(); let calls = 0
  const api = guardedIpc({ handle: (name, callback) => callbacks.set(name, callback) }, { window: () => f.window, trustedPage: url => url === f.frame.url })
  api.handle('trashvoid:test', () => ++calls)
  const call = callbacks.get('trashvoid:test')
  assert.equal(await call(f.event), 1)
  for (const event of [
    { ...f.event, sender: { ...f.sender } }, { ...f.event, senderFrame: null },
    { ...f.event, senderFrame: { ...f.frame, parent: f.frame } },
    { ...f.event, senderFrame: { ...f.frame, url: 'https://evil.invalid' } },
    { ...f.event, senderFrame: { ...f.frame, processId: 3 } }
  ]) await assert.rejects(call(event), /TV 主窗口/)
  assert.equal(calls, 1)
})
test('An IPC caller must remain trusted after asynchronous setup', async () => {
  const f = fixture(); let call
  const api = guardedIpc({ handle: (_name, callback) => { call = callback } }, {
    window: () => f.window, trustedPage: value => value === 'https://trusted.invalid/',
    beforeHandle: () => { f.frame.url = 'https://evil.invalid/' }
  })
  api.handle('trashvoid:test', () => assert.fail('No handler on a changed origin'))
  await assert.rejects(call(f.event), /TV 主窗口/)
})
test('Navigation and browser permissions are blocked while safe links go to the external browser', async () => {
  const wc = new EventEmitter(), opened = []; let handler, request, check, blocked = 0
  wc.session = { setPermissionRequestHandler: fn => { request = fn }, setPermissionCheckHandler: fn => { check = fn } }
  wc.setWindowOpenHandler = fn => { handler = fn }
  secureWindow({ webContents: wc }, { trustedPage: value => value === 'file:///app/index.html', openExternal: value => opened.push(value) })
  wc.emit('will-navigate', { preventDefault: () => blocked++ }, 'https://evil.invalid')
  wc.emit('will-redirect', { preventDefault: () => blocked++ }, 'https://evil.invalid')
  assert.equal(blocked, 2)
  assert.deepEqual(handler({ url: 'file:///C:/file.exe' }), { action: 'deny' })
  assert.deepEqual(handler({ url: 'https://example.com/help' }), { action: 'deny' })
  assert.deepEqual(opened, ['https://example.com/help'])
  request(null, 'geolocation', result => assert.equal(result, false)); assert.equal(check(), false)
  assert.match(PRODUCTION_CSP, /script-src 'self'.*connect-src 'none'.*frame-src 'none'/)
  assert.doesNotMatch(PRODUCTION_CSP, /unsafe-eval|script-src[^;]*unsafe-inline/)
})
test('A second interactive process exits; the first window is restored and focused', () => {
  const app = new EventEmitter(); let quit = 0, focus = 0, restore = 0, show = 0
  app.requestSingleInstanceLock = () => false; app.quit = () => quit++
  assert.equal(lockGuiInstance(app, { window: () => null }), false); assert.equal(quit, 1)
  app.requestSingleInstanceLock = () => true
  const window = { isDestroyed: () => false, isMinimized: () => true, focus: () => focus++, restore: () => restore++, show: () => show++ }
  assert.equal(lockGuiInstance(app, { backgroundArgument: '--startup-tray', window: () => window }), true)
  app.emit('second-instance', {}, ['TrashVoid.exe', '--startup-tray'])
  assert.equal(show, 0, 'a duplicate Windows login launch must not show a window')
  app.emit('second-instance', {}, ['TrashVoid.exe']); assert.equal(focus, 1); assert.equal(restore, 1); assert.equal(show, 1)
  assert.equal(lockGuiInstance(app, { scheduled: true, window: () => null }), true)
})
