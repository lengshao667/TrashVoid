const path = require('node:path')
const { inspectStoragePath } = require('./file-storage-state')

const IMAGE_EXTENSIONS = new Set(['.ico', '.png', '.jpg', '.jpeg', '.bmp'])
function resourcePath(value) {
  return String(value || '').trim().replace(/,\s*-?\d+$/, '')
}
function simpleName(value) {
  return String(value || '').toLowerCase().replace(/\bv?\d+(?:\.\d+)+(?:\.\d+)?\b/g, '').replace(/[^\p{L}\p{N}]+/gu, '')
}
async function findIconInInstallRoot(item, filesystem, storageProbe) {
  if (item.source !== 'installed-registry' || !item.location || !/^[a-z]:\\/i.test(item.location)) return ''
  const root = path.win32.resolve(item.location).replace(/\\+$/, '')
  if (/^[a-z]:\\(?:windows|windowsapps|common files|programdata|\$recycle\.bin|system volume information|recovery|users|program files(?: \(x86\))?)$/i.test(root)) return ''
  try {
    if (!(await storageProbe(root)).allowed) return ''
    let rootStat = await filesystem.lstat(root)
    if (rootStat.isSymbolicLink()) return ''
    if (rootStat.isFile()) return ''
    if (!rootStat.isDirectory()) return ''
    const queue = [{ directory: root, depth: 0 }], candidates = [], names = [item.productName, item.name].map(simpleName).filter(name => name.length >= 3)
    let visitedDirectories = 0
    while (queue.length && visitedDirectories < 9) {
      const current = queue.shift(); visitedDirectories++
      let stream, entries = 0
      try { if (!(await storageProbe(current.directory)).allowed) continue; stream = await filesystem.opendir(current.directory) } catch { continue }
      for await (const entry of stream) {
        if (++entries > 128) break
        const target = path.win32.join(current.directory, entry.name)
        if (entry.isSymbolicLink()) continue
        if (entry.isDirectory() && current.depth === 0 && queue.length < 8) {
          queue.push({ directory: target, depth: 1 })
          continue
        }
        if (!entry.isFile()) continue
        const extension = path.win32.extname(entry.name).toLowerCase()
        if (!['.exe', '.ico'].includes(extension)) continue
        const base = simpleName(path.win32.basename(entry.name, extension))
        if (/^(unins\d*|uninstall|setup|update|updater|repair|helper|crash|crashpad|crashreporter|elevate|service|daemon)$/i.test(base)) continue
        const nameMatch = names.some(name => name === base)
        candidates.push({ path: target, depth: current.depth, icon: extension === '.ico', nameMatch })
      }
    }
    const matches = candidates.filter(candidate => candidate.nameMatch)
    if (matches.length) return matches.sort((a, b) => Number(b.icon) - Number(a.icon) || a.depth - b.depth)[0].path
    const icons = candidates.filter(candidate => candidate.icon)
    if (icons.length === 1) return icons[0].path
    const executables = candidates.filter(candidate => !candidate.icon)
    return executables.length === 1 ? executables[0].path : ''
  } catch { return '' }
}
function createApplicationIconEnricher({ app, filesystem, nativeImage, readWindowsArchitecture, readShellIcons, storageProbe = inspectStoragePath }) {
  return async function enrich(items) {
    const enriched = new Array(items.length)
    let cursor = 0
    async function worker() {
      while (cursor < items.length) {
        const index = cursor++, item = items[index]
        let candidates = [...new Set([item.iconPath, item.executablePath, item.shortcutPath].map(resourcePath)
          .filter(target => /^[a-z]:\\/i.test(target) && ['.exe', '.dll', '.ico', '.png', '.jpg', '.jpeg', '.bmp', '.lnk'].includes(path.extname(target).toLowerCase())))]
        let iconDataUrl = '', iconSource = ''
        async function tryIcon(target) {
          try {
            if (!(await storageProbe(target)).allowed) return false
            const stat = await filesystem.stat(target)
            if (!stat.isFile()) return false
            let image
            if (IMAGE_EXTENSIONS.has(path.extname(target).toLowerCase())) image = nativeImage.createFromPath(target)
            if (!image || image.isEmpty()) image = await app.getFileIcon(target, { size: 'large' })
            if (!image || image.isEmpty()) return false
            iconDataUrl = image.toDataURL(); iconSource = target
            return true
          } catch { /* An icon source can be stale while its app record remains valid. */ return false }
        }
        for (const target of candidates) if (await tryIcon(target)) break
        if (!iconDataUrl) {
          const extracted = await findIconInInstallRoot(item, filesystem, storageProbe)
          if (extracted && !candidates.includes(extracted)) await tryIcon(extracted)
        }
        let architectureLabel = item.architectureLabel || ''
        if (!architectureLabel && /^[a-z]:\\/i.test(item.executablePath || '')) {
          try { architectureLabel = await readWindowsArchitecture(item.executablePath) } catch {}
        }
        enriched[index] = { ...item, architectureLabel, ...(iconDataUrl ? { iconDataUrl } : {}), ...(iconSource ? { iconSource } : {}) }
      }
    }
    await Promise.all(Array.from({ length: Math.min(8, items.length) }, worker))
    if (readShellIcons) {
      const missing = []
      for (const item of enriched) {
        if (item.iconDataUrl || item.identityVerified === false) continue
        const location = item.executablePath || item.location
        if (location && !(await storageProbe(location)).allowed) continue
        missing.push(item)
      }
      const { icons: shellIcons, msiPaths } = await readShellIcons(missing)
      for (let index = 0; index < enriched.length; index++) {
        const found = shellIcons.get(enriched[index].id)
        if (found && !enriched[index].iconDataUrl) enriched[index] = { ...enriched[index], iconDataUrl: found, iconSource: 'Windows AppsFolder' }
        if (!enriched[index].iconDataUrl) {
          const msiPath = resourcePath(msiPaths.get(enriched[index].id))
          if (msiPath && /^[a-z]:\\/i.test(msiPath)) {
            const candidate = enriched[index]
            try {
              if (!(await storageProbe(msiPath)).allowed) continue
              const stat = await filesystem.stat(msiPath)
              if (!stat.isFile()) continue
              let image = IMAGE_EXTENSIONS.has(path.extname(msiPath).toLowerCase()) ? nativeImage.createFromPath(msiPath) : null
              if (!image || image.isEmpty()) image = await app.getFileIcon(msiPath, { size: 'large' })
              if (image && !image.isEmpty()) enriched[index] = { ...candidate, iconDataUrl: image.toDataURL(), iconSource: msiPath }
            } catch { /* An MSI product can omit or move its cached icon. */ }
          }
        }
      }
    }
    return enriched
  }
}
module.exports = { createApplicationIconEnricher, resourcePath }
