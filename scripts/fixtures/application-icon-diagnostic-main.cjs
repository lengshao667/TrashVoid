const { app, BrowserWindow, nativeImage } = require('electron')
const fs = require('node:fs/promises')
const path = require('node:path')
const { createApplicationInventory } = require('../../electron/application-inventory')
const { createApplicationIconEnricher } = require('../../electron/application-icons')
const { readWindowsShellIcons } = require('../../electron/windows-shell-icons')
const { listRegisteredApps, listWindowsAppxApps } = require('../../electron/advanced-tools')
const { listUserSoftware, readWindowsArchitecture } = require('../../electron/software-catalog')
const dataPath = process.env.TV_ICON_DIAGNOSTIC_DATA, resultPath = process.env.TV_ICON_DIAGNOSTIC_RESULT
if (!dataPath || !resultPath || !path.isAbsolute(dataPath) || !path.isAbsolute(resultPath)) throw Error('隔离的图标诊断配置缺失。')
app.setPath('userData', dataPath)
app.disableHardwareAcceleration()
app.on('window-all-closed', () => app.quit())
app.whenReady().then(async () => {
  const window = new BrowserWindow({ show: false, width: 2, height: 2, webPreferences: { nodeIntegration: false, contextIsolation: true } })
  try {
    await window.loadURL('data:text/html,<title>TrashVoid icon diagnostic</title>')
    let shellDiagnostic = null
    const decorate = createApplicationIconEnricher({ app, filesystem: fs, nativeImage, readWindowsArchitecture,
      readShellIcons: items => readWindowsShellIcons(items, { onDiagnostic: value => { shellDiagnostic = value } }) })
    const inventory = createApplicationInventory({ listRegisteredApps, listWindowsAppxApps, listUserSoftware, decorate })
    const { items, warnings } = await inventory.details()
    const unavailable = items.filter(item => !item.iconDataUrl)
    const source = rows => rows.reduce((counts, item) => { counts[item.source || 'unknown'] = (counts[item.source || 'unknown'] || 0) + 1; return counts }, {})
    const iconPaths = unavailable.map(item => item.iconPath || '').filter(Boolean)
    const executablePaths = unavailable.map(item => item.executablePath || '').filter(Boolean)
    const exists = async targets => (await Promise.all(targets.map(target => fs.stat(target).then(stat => stat.isFile(), () => false)))).filter(Boolean).length
    const locations = unavailable.map(item => item.location || '').filter(target => /^[a-z]:\\/i.test(target))
    const locationExists = await Promise.all(locations.map(target => fs.stat(target).then(stat => stat.isDirectory(), () => false)))
    let locatedExecutableCandidates = 0, locatedImageCandidates = 0
    for (const [index, target] of locations.entries()) {
      if (!locationExists[index]) continue
      try {
        const entries = (await fs.readdir(target, { withFileTypes: true })).slice(0, 128).filter(entry => entry.isFile())
        locatedExecutableCandidates += entries.filter(entry => /\.(exe|dll)$/i.test(entry.name)).length
        locatedImageCandidates += entries.filter(entry => /\.(ico|png|jpe?g|bmp)$/i.test(entry.name)).length
      } catch {}
    }
    const appxUnavailable = unavailable.filter(item => item.source === 'appx')
    const registryUnavailable = unavailable.filter(item => item.source === 'installed-registry')
    let appxAssets = 0, appxLogoFiles = 0, appxAssetsWithImages = 0
    for (const item of unavailable.filter(row => row.source === 'appx' && row.location)) {
      try {
        const assets = path.join(item.location, 'Assets')
        const entries = (await fs.readdir(assets, { withFileTypes: true })).slice(0, 256).filter(entry => entry.isFile())
        appxAssets++
        const images = entries.filter(entry => /\.(png|ico|jpe?g|bmp)$/i.test(entry.name))
        if (images.length) appxAssetsWithImages++
        appxLogoFiles += images.filter(entry => /logo|store|square|icon/i.test(entry.name)).length
      } catch {}
    }
    const summary = { total: items.length, withIcon: items.filter(item => item.iconDataUrl).length,
      withoutIcon: unavailable.length, missingIconPath: source(unavailable.filter(item => !item.iconPath)),
      iconPathPresent: iconPaths.length, iconPathFilesExist: await exists(iconPaths),
      executablePathPresent: executablePaths.length, executablePathFilesExist: await exists(executablePaths),
      locationPresent: locations.length, locationExists: locationExists.filter(Boolean).length,
      locatedExecutableCandidates, locatedImageCandidates,
      appxLocationPresent: appxUnavailable.filter(item => item.location).length,
      appxWithModelId: appxUnavailable.filter(item => item.appUserModelId).length,
      registryMsiWithoutIcon: registryUnavailable.filter(item => item.windowsInstaller && /\{[0-9a-f-]{36}\}/i.test(item.registryKey || '')).length,
      appxAssets, appxAssetsWithImages, appxLogoFiles,
      iconSource: items.reduce((counts, item) => { if (item.iconSource) counts[item.source || 'unknown'] = (counts[item.source || 'unknown'] || 0) + 1; return counts }, {}),
      sourceCounts: source(items), warnings: warnings.length, shellDiagnostic }
    await fs.writeFile(resultPath, JSON.stringify(summary))
  } catch (error) {
    await fs.writeFile(resultPath, JSON.stringify({ error: error.message }))
  } finally { window.destroy(); app.quit() }
})
