'use strict'

const path = require('path')
const { BrowserWindow, screen } = require('electron')
const { alertPlacement } = require('./space-alert')
const { secureWindow } = require('./desktop-security')

const CARD_WIDTH = 420
const CARD_HEIGHT = 194
const MARGIN = 16

function createSpaceAlertWindow({ appPath, onAction, anchor, trustedPage } = {}) {
  const point = anchor || screen.getPrimaryDisplay().workArea
  const area = point.workArea || point
  // Size must come from the constants, or the window keeps the older default
  // rectangle and leaves a transparent strip that still swallows clicks.
  const bounds = alertPlacement(area, { width: CARD_WIDTH, height: CARD_HEIGHT })
  const window = new BrowserWindow({
    ...bounds,
    frame: false,
    transparent: true,
    hasShadow: false,
    resizable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    show: false,
    backgroundColor: '#00000000',
    title: '磁盘空间提醒',
    webPreferences: {
      preload: path.join(__dirname, 'space-alert-preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      spellcheck: false
    }
  })
  secureWindow(window, {
    trustedPage: typeof trustedPage === 'function' ? trustedPage : () => false,
    openExternal: () => {}
  })
  window.setAlwaysOnTop(true, 'floating')
  // The card is shown without stealing focus, so a blur handler would close it
  // the moment the user touches any other window. It stays until answered.
  window.once('ready-to-show', () => window.showInactive())
  // Never leave a reminder on screen forever if the user walks away.
  // A reminder nobody answers should get out of the way instead of sitting on top
  // of the desktop all afternoon.
  const dismiss = setTimeout(() => { if (!window.isDestroyed()) window.close() }, 30 * 1000)
  window.on('closed', () => clearTimeout(dismiss))
  return { window, bounds }
}

module.exports = { CARD_WIDTH, CARD_HEIGHT, alertPlacement, createSpaceAlertWindow }
