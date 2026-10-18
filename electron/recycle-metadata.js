const path = require('node:path')
const { readIdentityMetadata } = require('./identity-metadata')
const WINDOWS_FILETIME_EPOCH_MS = 11644473600000n

function parseRecycleMetadataBuffer(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 24) return null
  const version = buffer.readBigInt64LE(0), originalBytes = buffer.readBigInt64LE(8), fileTime = buffer.readBigInt64LE(16)
  if (![1n, 2n].includes(version) || originalBytes < 0n || originalBytes > BigInt(Number.MAX_SAFE_INTEGER) ||
      fileTime <= WINDOWS_FILETIME_EPOCH_MS * 10000n) return null
  const deletedAtMs = Number(fileTime / 10000n - WINDOWS_FILETIME_EPOCH_MS)
  if (!Number.isSafeInteger(deletedAtMs) || deletedAtMs <= 0 || deletedAtMs > Date.now() + 86400000) return null
  let originalPath = ''
  if (version === 1n && buffer.length > 24) originalPath = buffer.subarray(24, Math.min(buffer.length, 544)).toString('utf16le').split('\0')[0]
  else if (version === 2n && buffer.length >= 28) {
    const count = buffer.readUInt32LE(24), end = 28 + count * 2
    if (count < 1 || count > 32768 || end > buffer.length) return null
    originalPath = buffer.subarray(28, end).toString('utf16le').replace(/\0+$/g, '')
  }
  if (originalPath.includes('\0')) return null
  return { bytes: Number(originalBytes), deletedAtMs, originalPath }
}

async function readRecycleMetadata(target) {
  return readIdentityMetadata(target, parseRecycleMetadataBuffer, { maxBytes: 64 * 1024, cacheTag: 'recycle' })
}

async function recycleIdentity(target, stat) {
  // Pair only a top-level $R payload with its matching $I in the same SID directory.
  if (!/^\$R[^\\/]+$/i.test(path.basename(target)) ||
      !/[\\/]\$recycle\.bin[\\/]S-1-\d+(?:-\d+)+[\\/]\$R[^\\/]+$/i.test(target)) return null
  const metadata = await readRecycleMetadata(path.join(path.dirname(target), '$I' + path.basename(target).slice(2)))
  if (!metadata || !path.win32.isAbsolute(metadata.originalPath) || /^\\\\|^\\\?\?\\/.test(metadata.originalPath) ||
      (stat.isFile() && metadata.bytes !== stat.size)) return null
  return { originalName: path.win32.basename(metadata.originalPath), originalPath: metadata.originalPath,
    deletedAtMs: metadata.deletedAtMs, bytes: metadata.bytes }
}

module.exports = { parseRecycleMetadataBuffer, readRecycleMetadata, recycleIdentity }
