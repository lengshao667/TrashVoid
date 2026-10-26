const fs = require('node:fs/promises')
const path = require('node:path')
const { assertLocalStoragePath } = require('./file-storage-state')

const sameDirectory = (a, b) => ['dev', 'ino', 'mtimeMs', 'ctimeMs'].every(key => a[key] === b[key])
const pause = () => new Promise(resolve => setImmediate(resolve))

async function measureFolderSize(root, { signal, onProgress = () => {} } = {}) {
  const target = path.resolve(root)
  if (!path.isAbsolute(target) || /^\\\\/.test(target)) throw new Error('只支持统计本机文件夹。')
  const shared = require('./unified-runtime').unifiedRuntime()
  if (shared?.scopeManaged) return shared.run({ label: '文件夹大小', root: target, scopes: [target], signal,
    onProgress: value => onProgress({ ...value, files: value.files || 0, folders: value.folders ?? value.directories ?? 0,
      examined: value.examined ?? (value.files || 0) + (value.directories || 0), unreadableCount: value.unreadableCount ?? value.unreadable ?? 0 }) }, async (snapshot, taskSignal, report) => {
    const indexed = await shared.filesystem(target, { signal: taskSignal })
    let measured
    try { measured = await indexed.measure(target) } finally { await indexed.close() }
    if (taskSignal.aborted) throw Object.assign(Error('文件夹统计已停止。'), { code: 'ABORT_ERR' })
    const result = { bytes: measured.bytes, files: measured.fileCount, folders: measured.folderCount,
      examined: measured.fileCount + measured.folderCount, skipped: snapshot.state.linksSkipped, unreadableCount: measured.unreadableCount || 0,
      cancelled: false, changed: false, partial: measured.partial || snapshot.state.partial, source: 'explicit-scopes' }
    report(result); return result
  })
  await assertLocalStoragePath(target)

  const before = await fs.lstat(target)
  if (!before.isDirectory() || before.isSymbolicLink()) throw new Error('目标不是普通文件夹，或属于链接目录。')
  let ancestor = target
  while (true) {
    if ((await fs.lstat(ancestor)).isSymbolicLink()) throw new Error('为避免跟随目录链接，无法统计此位置。')
    const parent = path.dirname(ancestor)
    if (parent === ancestor) break
    ancestor = parent
  }

  const directories = [target]
  let bytes = 0, files = 0, folders = 0, examined = 0, skipped = 0, unreadableCount = 0
  let partial = false, cancelled = false, lastProgressAt = Date.now()
  const progress = force => {
    const now = Date.now()
    if (!force && examined % 256 !== 0 && now - lastProgressAt < 250) return false
    lastProgressAt = now
    try { onProgress({ bytes, files, folders, examined, skipped, unreadableCount }) } catch {}
    return true
  }

  while (directories.length && !cancelled) {
    if (signal?.aborted) { cancelled = true; break }
    const directory = directories.pop()
    let handle
    try { await assertLocalStoragePath(directory); handle = await fs.opendir(directory) } catch { unreadableCount++; partial = true; continue }
    try {
      while (!cancelled) {
        if (signal?.aborted) { cancelled = true; break }
        let entry
        try { entry = await handle.read() } catch { unreadableCount++; partial = true; break }
        if (!entry) break
        examined++
        const entryPath = path.join(directory, entry.name)
        if (entry.isSymbolicLink()) {
          skipped++; partial = true
        } else if (entry.isDirectory() || entry.isFile()) {
          try {
            const stat = await fs.lstat(entryPath)
            if (stat.isSymbolicLink()) { skipped++; partial = true }
            else if (entry.isDirectory() && stat.isDirectory()) { folders++; directories.push(entryPath) }
            else if (entry.isFile() && stat.isFile()) { files++; bytes += stat.size }
            else { skipped++; partial = true }
          } catch { unreadableCount++; partial = true }
        } else {
          skipped++; partial = true
        }
        if (progress(false)) await pause()
      }
    } finally {
      await handle.close().catch(() => {})
    }
  }

  if (signal?.aborted) cancelled = true
  let changed = false
  try { changed = !sameDirectory(before, await fs.lstat(target)) } catch { changed = true }
  if (changed || cancelled) partial = true
  const result = { bytes, files, folders, examined, skipped, unreadableCount, cancelled, changed, partial }
  try { onProgress(result) } catch {}
  return result
}

module.exports = { measureFolderSize }
