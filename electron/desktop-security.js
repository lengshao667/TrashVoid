const path = require('node:path')
const { fileURLToPath } = require('node:url')

const PRODUCTION_CSP = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self' data:; connect-src 'none'; object-src 'none'; frame-src 'none'; base-uri 'none'; form-action 'none'"
const DEVELOPMENT_CSP = PRODUCTION_CSP.replace("connect-src 'none'", "connect-src 'self' ws://127.0.0.1:* ws://localhost:*")

function webUrl(value) {
  if (typeof value !== 'string' || value.length > 4096 || /[\x00-\x1f]/.test(value)) return null
  try {
    const url = new URL(value)
    // Only TLS links leave the app; plain http could be swapped in transit and
    // the window would follow it with the same trusted-process permissions.
    if (url.protocol !== 'https:' || url.username || url.password) return null
    return url.href
  } catch { return null }
}

function localDesktopPath(value, platform = process.platform) {
  if (typeof value !== 'string' || !value || value.length > 32767 || /[\x00-\x1f]/.test(value)) return null
  if (platform === 'win32') {
    // Reject UNC network paths (\\server\share) and device namespaces (\\?\ / \\.\)
    // so Explorer/Shell calls cannot trigger outbound SMB authentication or device opens.
    if (/^\\\\/.test(value) || !/^[a-z]:[\\/]/i.test(value)) return null
    return path.win32.resolve(value)
  }
  return path.isAbsolute(value) ? path.resolve(value) : null
}

function createPageTrust({ indexFile, devUrl, packaged = true }) {
  const expected = path.resolve(indexFile)
  const equalPath = value => process.platform === 'win32' ? value.toLowerCase() === expected.toLowerCase() : value === expected
  let development
  if (!packaged) {
    development = new URL(devUrl)
    if (!['http:', 'https:'].includes(development.protocol) ||
        !['127.0.0.1', 'localhost', '[::1]'].includes(development.hostname) || development.username || development.password) {
      throw Error('开发页面必须使用本机地址。')
    }
  }
  return value => {
    try {
      const url = new URL(value)
      if (url.username || url.password) return false
      if (packaged) return url.protocol === 'file:' && equalPath(path.resolve(fileURLToPath(url)))
      return url.origin === development.origin && url.pathname === development.pathname
    } catch { return false }
  }
}

function assertTrustedSender(event, window, trustedPage) {
  const sender = event?.sender, frame = event?.senderFrame, main = sender?.mainFrame
  if (!window || window.isDestroyed() || !sender || sender !== window.webContents || sender.isDestroyed() ||
      !frame || !main || frame.parent || frame.processId !== main.processId || frame.routingId !== main.routingId ||
      !trustedPage(frame.url)) {
    const error = Error('此操作只允许从 TV 主窗口发起，请关闭外部页面后重试。')
    error.code = 'TV_UNTRUSTED_SENDER'
    throw error
  }
}

// Every desktop handler uses the same origin check, including read/preview handlers.
function guardedIpc(ipcMain, { window, trustedPage, beforeHandle = () => {} }) {
  return {
    handle(channel, callback) {
      if (!channel.startsWith('trashvoid:')) throw Error('桌面通道名称无效。')
      return ipcMain.handle(channel, async (event, ...args) => {
        assertTrustedSender(event, window(), trustedPage)
        await beforeHandle(channel)
        assertTrustedSender(event, window(), trustedPage)
        return callback(event, ...args)
      })
    }
  }
}

function secureWindow(window, { trustedPage, openExternal }) {
  window.webContents.on('will-navigate', (event, url) => { if (!trustedPage(url)) event.preventDefault() })
  window.webContents.on('will-redirect', (event, url) => { if (!trustedPage(url)) event.preventDefault() })
  window.webContents.setWindowOpenHandler(({ url }) => {
    const target = webUrl(url)
    if (target) Promise.resolve(openExternal(target)).catch(() => {})
    return { action: 'deny' }
  })
  window.webContents.session.setPermissionRequestHandler((_contents, _permission, callback) => callback(false))
  window.webContents.session.setPermissionCheckHandler(() => false)
}

function lockGuiInstance(app, { scheduled = false, backgroundArgument, window, restoreWindow }) {
  // Task Scheduler launches a separate, windowless operation; leave its existing behaviour
  // intact. This lock prevents multiple interactive TV windows from running concurrently.
  if (scheduled) return true
  if (!app.requestSingleInstanceLock()) { app.quit(); return false }
  app.on('second-instance', (_event, args) => {
    if (backgroundArgument && args?.includes(backgroundArgument)) return
    const current = window()
    if (!current || current.isDestroyed()) { restoreWindow?.(); return }
    if (current.isMinimized()) current.restore()
    current.show(); current.focus()
  })
  return true
}

module.exports = { PRODUCTION_CSP, DEVELOPMENT_CSP, webUrl, localDesktopPath, createPageTrust, assertTrustedSender, guardedIpc, secureWindow, lockGuiInstance }
