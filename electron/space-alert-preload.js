'use strict'

const { contextBridge, ipcRenderer } = require('electron')

// The space-alert card is a tiny standalone window; it only needs to tell the
// main window whether the user wants to clean now or be reminded later.
contextBridge.exposeInMainWorld('spaceAlert', {
  action: (kind) => ipcRenderer.send('trashvoid:space-alert-action', kind === 'clean' ? 'clean' : 'dismiss')
})
