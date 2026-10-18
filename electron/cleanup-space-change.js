const path = require('node:path').win32

function localDrives(paths) {
  return [...new Set(paths.filter(value => typeof value === 'string' && /^[a-z]:[\\/]/i.test(value))
    .map(value => path.parse(value).root.slice(0, 2).toUpperCase()))].sort()
}

async function capture(drives, readStats) {
  return Promise.all(drives.map(async drive => {
    try {
      const stats = await readStats(drive)
      if (!Number.isSafeInteger(stats.freeBytes) || !Number.isSafeInteger(stats.totalBytes) ||
          stats.freeBytes < 0 || stats.totalBytes <= 0 || stats.freeBytes > stats.totalBytes) throw Error('Invalid disk statistics')
      return { drive, freeBytes: stats.freeBytes, totalBytes: stats.totalBytes }
    } catch { return { drive } }
  }))
}

// Measure disk availability, not logical file sizes. Other applications can change it too.
async function withDiskSpaceChange(paths, operation, readStats) {
  const drives = localDrives(paths)
  const startedAt = new Date().toISOString()
  const before = await capture(drives, readStats)
  const result = await operation()
  const after = await capture(drives, readStats)
  const rows = before.map((first, index) => {
    const last = after[index]
    const measured = Number.isSafeInteger(first.freeBytes) && Number.isSafeInteger(last.freeBytes) && first.totalBytes === last.totalBytes
    return measured ? { drive: first.drive, beforeFreeBytes: first.freeBytes, afterFreeBytes: last.freeBytes, changeBytes: last.freeBytes - first.freeBytes } : { drive: first.drive, changeBytes: null }
  })
  const measuredCount = rows.filter(row => row.changeBytes !== null).length
  return { ...result, diskSpaceChange: {
    status: !drives.length ? 'not-applicable' : !measuredCount ? 'unavailable' : measuredCount < drives.length ? 'partial' : 'measured',
    startedAt, finishedAt: new Date().toISOString(), drives: rows
  } }
}

module.exports = { localDrives, withDiskSpaceChange }
