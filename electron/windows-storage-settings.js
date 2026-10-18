async function openWindowsStorageSettings({ platform = process.platform, openExternal } = {}) {
  if (platform !== 'win32') return { opened: false }
  try {
    // Fixed destination only: opening Settings neither chooses nor removes files.
    await openExternal('ms-settings:storagesense')
    return { opened: true }
  } catch { return { opened: false } }
}

module.exports = { openWindowsStorageSettings }
