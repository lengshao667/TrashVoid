const fs = require('node:fs/promises')
const path = require('node:path')
const { inspectStoragePath } = require('./file-storage-state')

const MAX_METADATA_BYTES = 256 * 1024
const cache = new Map()
function sameMetadata(a, b) {
  return ['size', 'mtimeMs', 'ctimeMs', 'ino', 'dev'].every(key => a[key] === b[key])
}
async function safeMetadataPath(target) {
  if (!(await inspectStoragePath(target)).allowed) return false
  let current = path.resolve(target)
  while (true) {
    const stat = await fs.lstat(current)
    if (stat.isSymbolicLink()) return false
    const parent = path.dirname(current)
    if (parent === current) return true
    current = parent
  }
}

// Cache projected identity fields only, not the configuration body. Every hit rechecks
// the actual file, so editing a manifest invalidates identity even if its folder mtime stays put.
async function readIdentityMetadata(target, project, { maxBytes = MAX_METADATA_BYTES, cacheTag = '' } = {}) {
  let handle
  try {
    const before = await fs.lstat(target)
    if (!before.isFile() || before.size > maxBytes || !await safeMetadataPath(target)) return null
    const key = target + ':' + cacheTag
    const previous = cache.get(key)
    if (previous && sameMetadata(before, previous.stat)) return structuredClone(previous.value)
    handle = await fs.open(target, 'r')
    if (!sameMetadata(before, await handle.stat())) return null
    const buffer = Buffer.alloc(before.size)
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0)
    if (bytesRead !== before.size || !sameMetadata(before, await handle.stat()) ||
        !sameMetadata(before, await fs.lstat(target)) || !await safeMetadataPath(target)) return null
    const value = project(buffer)
    cache.delete(key)
    if (cache.size >= 256) cache.delete(cache.keys().next().value)
    cache.set(key, { stat: before, value })
    return structuredClone(value)
  } catch { return null }
  finally { await handle?.close().catch(() => {}) }
}

module.exports = { readIdentityMetadata, safeMetadataPath, sameMetadata, MAX_METADATA_BYTES }
