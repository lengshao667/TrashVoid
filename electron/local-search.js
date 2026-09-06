const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { randomUUID } = require('node:crypto')
const { explainAdvancedFile } = require('./advanced-tools')
const { listUserSoftware, measureSoftwareDirectory } = require('./software-catalog')

const LARGE_FILE_BYTES = 100 * 1024 ** 2
const LARGE_SOFTWARE_BYTES = 500 * 1024 ** 2
const MAX_SEARCH_MS = 30000
const SKIPPED_DIRECTORIES = new Set(['appdata', 'node_modules', 'windows', 'program files', 'program files (x86)', 'programdata', '$recycle.bin', 'system volume information'])

function driveFromRoots(roots) {
  return String(roots.find(root => /^[A-Za-z]:\\$/.test(root)) || roots[0] || '').slice(0, 2).toUpperCase()
}

function isInsideDrive(target, drive) {
  return String(target || '').slice(0, 2).toUpperCase() === drive
}

async function buildSearchRoots(roots, software, needle) {
  const drive = driveFromRoots(roots)
  const searchRoots = []
  const home = os.homedir()
  if (isInsideDrive(home, drive)) {
    for (const name of ['Desktop', 'Documents', 'Downloads', 'Pictures', 'Videos']) {
      const root = path.join(home, name)
      try { if ((await fs.stat(root)).isDirectory()) searchRoots.push(root) } catch {}
    }
  }
  for (const app of software) {
    if (!`${app.name} ${app.path}`.toLowerCase().includes(needle) || !app.sizePath) continue
    if (!searchRoots.some(root => root.toLowerCase() === app.sizePath.toLowerCase())) searchRoots.push(app.sizePath)
  }
  return [...new Set(searchRoots)]
}

async function searchLocal(roots, query, signal, progress = () => {}) {
  const needle = String(query || '').trim().toLowerCase()
  if (!needle || needle.length > 200) throw new Error('请输入 1–200 字的名称或路径')
  const items = []
  const seen = new Set()
  let checked = 0
  let unreadable = 0
  const deadline = Date.now() + MAX_SEARCH_MS
  const drive = driveFromRoots(roots)
  const software = await listUserSoftware({ drive, measureDirectories: false })
  const searchRoots = await buildSearchRoots(roots, software, needle)
  const matchedSoftware = await Promise.all(software
    .filter(app => `${app.name} ${app.path}`.toLowerCase().includes(needle))
    .slice(0, 40)
    .map(async app => {
      let measuredBytes = app.bytes
      let partial = false
      if (app.sizePath) {
        const measurement = await measureSoftwareDirectory(app.sizePath)
        measuredBytes = measurement.bytes
        partial = measurement.partial
      }
      if (measuredBytes == null || measuredBytes < LARGE_SOFTWARE_BYTES) return null
      return { ...app, bytes: measuredBytes, sizePartial: partial }
    }))
  for (const app of matchedSoftware.filter(Boolean)) {
    if (signal.aborted) break
    items.push({ ...app, id: randomUUID(), kind: 'software', canDelete: false })
    seen.add(app.path.toLowerCase())
  }
  const queue = [...searchRoots]
  let cursor = 0
  let partial = false
  outer: while (cursor < queue.length) {
    if (signal.aborted || Date.now() > deadline) { partial = true; break }
    const directory = queue[cursor++]
    if (SKIPPED_DIRECTORIES.has(path.basename(directory).toLowerCase())) continue
    let entries
    try { entries = await fs.readdir(directory, { withFileTypes: true }) } catch { unreadable++; continue }
    for (const entry of entries) {
      if (signal.aborted || Date.now() > deadline || items.length >= 1000) { partial = true; break outer }
      const target = path.join(directory, entry.name)
      if (entry.isSymbolicLink()) continue
      if (entry.isDirectory()) {
        if (!SKIPPED_DIRECTORIES.has(entry.name.toLowerCase())) queue.push(target)
        continue
      }
      if (!entry.isFile()) continue
      checked++
      if (checked % 500 === 0) { progress({ checked, found: items.length }); await new Promise(resolve => setImmediate(resolve)) }
      if (!target.toLowerCase().includes(needle) || seen.has(target.toLowerCase())) continue
      try {
        const stat = await fs.lstat(target)
        if (stat.size < LARGE_FILE_BYTES) continue
        const explanation = explainAdvancedFile(target)
        const protectedPath = /[\\/](windows|program files(?: \(x86\))?|programdata|\$recycle.bin|system volume information)([\\/]|$)/i.test(target)
        items.push({ id: randomUUID(), name: entry.name, path: target, bytes: stat.size,
          mtimeMs: stat.mtimeMs, kind: 'file', ...explanation,
          canDelete: !protectedPath && explanation.risk !== 'forbidden' })
      } catch { unreadable++ }
    }
  }
  items.sort((a, b) => (b.bytes ?? -1) - (a.bytes ?? -1))
  return { items, checked, unreadable, partial: partial || unreadable > 0 }
}

async function validateSearchDeletion(item, exclusions) {
  if (!item?.canDelete || item.kind !== 'file') throw new Error('此项请通过软件卸载或保留')
  const target = path.resolve(item.path)
  if (exclusions.some(e => target.toLowerCase() === e.path.toLowerCase() || target.toLowerCase().startsWith(e.path.toLowerCase().replace(/[\\/]$/, '') + path.sep))) throw new Error('此文件已在忽略清单中')
  let current = target
  while (true) {
    if ((await fs.lstat(current)).isSymbolicLink()) throw new Error('路径已变化，请重新搜索')
    const parent = path.dirname(current)
    if (parent === current) break
    current = parent
  }
  const stat = await fs.lstat(target)
  if (!stat.isFile() || stat.size !== item.bytes || stat.mtimeMs !== item.mtimeMs) throw new Error('文件已变化，请重新搜索')
  return target
}
module.exports = { searchLocal, validateSearchDeletion }
