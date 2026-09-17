const fs = require('node:fs/promises')
const path = require('node:path')
const { explainFile } = require('./file-explainer')

async function scanCapacity(root, { signal, onProgress = () => {}, concurrency = 8 } = {}) {
  if (!path.isAbsolute(root)) throw new Error('请选择有效磁盘')
  root = path.resolve(root)
  const rootStat = await fs.lstat(root)
  if (!rootStat.isDirectory() || rootStat.isSymbolicLink()) throw new Error('扫描根目录必须是实际文件夹')
  const start = Date.now()
  const roots = new Map()
  const hardlinks = new Set()
  const largestFiles = []
  const issues = []
  const queue = [root]
  const active = new Set()
  let bytes = 0, files = 0, directories = 0, unreadable = 0, linksSkipped = 0, duplicateLinks = 0
  let lastProgress = 0
  function record(map, name, target, kind) {
    if (!map.has(name)) map.set(name, { name, path: target, kind, bytes: 0, files: 0, unreadable: 0, children: new Map() })
    return map.get(name)
  }
  function buckets(target, kind) {
    const parts = path.relative(root, target).split(path.sep).filter(Boolean)
    if (!parts.length) return []
    const rows = []
    let map = roots
    for (let index = 0; index < parts.length; index++) {
      const currentPath = path.join(root, ...parts.slice(0, index + 1))
      const row = record(map, parts[index], currentPath, index === parts.length - 1 ? kind : 'folder')
      rows.push(row)
      map = row.children
    }
    return rows
  }
  function issue(target, reason) {
    unreadable++
    for (const bucket of buckets(target, 'unknown')) bucket.unreadable++
    if (issues.length < 100) issues.push({ path: target, reason })
  }
  function progress(force = false) {
    if (!force && Date.now() - lastProgress < 250) return
    lastProgress = Date.now()
    try { onProgress({ bytes, files, directories, unreadable, linksSkipped, duplicateLinks,
      pendingDirectories: queue.length + active.size, elapsedMs: Date.now() - start }) } catch {}
  }
  async function visit(directory) {
    let stream
    try {
      const stat = await fs.lstat(directory)
      if (stat.isSymbolicLink()) { linksSkipped++; return }
      stream = await fs.opendir(directory)
      directories++
      for await (const entry of stream) {
        if (signal?.aborted) break
        const target = path.join(directory, entry.name)
        try {
          if (entry.isSymbolicLink()) { linksSkipped++; continue }
          if (entry.isDirectory()) { buckets(target, 'folder'); queue.push(target); progress(); continue }
          const stat = await fs.lstat(target, { bigint: true })
          if (stat.isSymbolicLink()) { linksSkipped++; continue }
          if (!stat.isFile()) continue
          files++
          const rows = buckets(target, 'file')
          for (const row of rows) row.files++
          const size = Number(stat.size)
          const identity = stat.ino > 0n && stat.nlink > 1n ? `${stat.dev}:${stat.ino}` : null
          if (identity && hardlinks.has(identity)) { duplicateLinks++; continue }
          if (identity) hardlinks.add(identity)
          bytes += size
          for (const row of rows) row.bytes += size
          if (largestFiles.length < 50 || size > largestFiles[largestFiles.length - 1].bytes) {
            largestFiles.push({ name: entry.name, path: target, bytes: size })
            largestFiles.sort((a, b) => b.bytes - a.bytes)
            if (largestFiles.length > 50) largestFiles.pop()
          }
        } catch (error) { issue(target, error.code || 'unreadable') }
        progress()
      }
    } catch (error) { issue(directory, error.code || 'unreadable') }
    progress()
  }
  progress(true)
  while ((queue.length || active.size) && !signal?.aborted) {
    while (queue.length && active.size < Math.max(1, Math.min(16, concurrency))) {
      const job = visit(queue.pop())
      active.add(job)
      job.finally(() => active.delete(job))
    }
    if (active.size) await Promise.race(active)
  }
  await Promise.all(active)
  progress(true)
  const describe = row => explainFile({ path: row.path, name: row.name, type: row.kind === 'folder' ? 'folder' : 'file' }).what
  const serialize = map => [...map.values()].map(row => ({ ...row, summary: describe(row), children: serialize(row.children) }))
    .sort((a, b) => b.bytes - a.bytes || a.name.localeCompare(b.name))
  return {
    root, bytes, files, directories, unreadable, linksSkipped, duplicateLinks, issues,
    roots: serialize(roots), largestFiles: largestFiles.map(row => ({ ...row, summary: describe(row) })), cancelled: signal?.aborted === true,
    partial: Boolean(signal?.aborted || unreadable), scannedAt: new Date().toISOString(), elapsedMs: Date.now() - start,
    measurement: 'logical-file-bytes-hardlinks-deduplicated'
  }
}

module.exports = { scanCapacity }
