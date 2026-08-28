const fsp = require('node:fs/promises')
const path = require('node:path')

async function trashSafeItems(items, trashItem) {
  const results = []

  for (const item of items) {
    if (item.risk !== 'safe' || item.type !== 'cache') {
      results.push({ id: item.id, status: 'blocked', count: 0, bytes: 0 })
      continue
    }

    if (item.itemKind === 'file' || item.itemKind === 'directory') {
      try {
        const stat = await fsp.stat(item.path)
        await trashItem(item.path)
        results.push({
          id: item.id,
          status: 'trashed',
          count: 1,
          bytes: stat.isFile() ? stat.size : item.bytes || 0
        })
      } catch {
        results.push({ id: item.id, status: 'unreadable', count: 0, bytes: 0 })
      }
      continue
    }

    let entries
    try {
      entries = await fsp.readdir(item.path, { withFileTypes: true })
    } catch {
      results.push({ id: item.id, status: 'unreadable', count: 0, bytes: 0 })
      continue
    }

    let count = 0
    let bytes = 0
    let failed = 0

    for (const entry of entries) {
      const childPath = path.join(item.path, entry.name)
      try {
        const stat = await fsp.stat(childPath)
        await trashItem(childPath)
        count += 1
        bytes += stat.isFile() ? stat.size : 0
      } catch {
        failed += 1
      }
    }

    results.push({
      id: item.id,
      status: failed > 0 ? 'partial' : 'trashed',
      count,
      bytes,
      failed
    })
  }

  return {
    results,
    count: results.reduce((sum, result) => sum + result.count, 0),
    bytes: results.reduce((sum, result) => sum + result.bytes, 0),
    failed: results.reduce((sum, result) => sum + (result.failed || (result.status === 'trashed' ? 0 : 1)), 0)
  }
}

async function trashExplicitFiles(filePaths, trashItem) {
  const results = []
  for (const filePath of filePaths) {
    try {
      const stat = await fsp.stat(filePath)
      await trashItem(filePath)
      results.push({ path: filePath, status: 'trashed', bytes: stat.isFile() ? stat.size : 0 })
    } catch {
      results.push({ path: filePath, status: 'failed', bytes: 0 })
    }
  }
  return {
    results,
    count: results.filter((result) => result.status === 'trashed').length,
    bytes: results.reduce((sum, result) => sum + result.bytes, 0),
    failed: results.filter((result) => result.status !== 'trashed').length
  }
}

module.exports = { trashSafeItems, trashExplicitFiles }
