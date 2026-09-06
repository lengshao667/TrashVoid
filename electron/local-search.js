const fs = require('node:fs/promises')
const path = require('node:path')
const { randomUUID } = require('node:crypto')
const { explainAdvancedFile } = require('./advanced-tools')
const { listUserSoftware } = require('./software-catalog')

async function searchLocal(roots, query, signal, progress = () => {}) {
  const needle = String(query || '').trim().toLowerCase()
  if (!needle || needle.length > 200) throw new Error('请输入 1–200 字的名称或路径')
  const items = []
  const seen = new Set()
  let checked = 0
  let unreadable = 0
  const deadline = Date.now() + 120000
  const software = await listUserSoftware()
  for (const app of software) {
    if (signal.aborted) break
    if (!roots.some(root => app.path.toLowerCase().startsWith(root.toLowerCase()))) continue
    if (!`${app.name} ${app.path}`.toLowerCase().includes(needle)) continue
    items.push({ ...app, id: randomUUID(), kind: 'software', canDelete: false })
    seen.add(app.path.toLowerCase())
  }
  const queue = [...roots]
  let cursor = 0
  let partial = false
  outer: while (cursor < queue.length) {
    if (signal.aborted || Date.now() > deadline) { partial = true; break }
    const directory = queue[cursor++]
    let entries
    try { entries = await fs.readdir(directory, { withFileTypes: true }) } catch { unreadable++; continue }
    for (const entry of entries) {
      if (signal.aborted || Date.now() > deadline || items.length >= 2000) { partial = true; break outer }
      const target = path.join(directory, entry.name)
      if (entry.isSymbolicLink()) continue
      if (entry.isDirectory()) { queue.push(target); continue }
      if (!entry.isFile()) continue
      checked++
      if (checked % 500 === 0) { progress({ checked, found: items.length }); await new Promise(resolve => setImmediate(resolve)) }
      if (!target.toLowerCase().includes(needle) || seen.has(target.toLowerCase())) continue
      try {
        const stat = await fs.lstat(target)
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
