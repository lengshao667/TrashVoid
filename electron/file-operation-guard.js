const fs = require('node:fs/promises')
const path = require('node:path')
const { createHash } = require('node:crypto')

const normalized = target => path.resolve(target).replace(/[\\/]$/, '').toLowerCase()
function isIgnored(target, exclusions = []) {
  const value = normalized(target)
  return exclusions.some(rule => rule?.path && (value === normalized(rule.path) || value.startsWith(normalized(rule.path) + path.sep)))
}
function fileIdentity(stat) {
  return { dev: String(Number(stat.dev)), ino: String(Number(stat.ino)), ctimeMs: statTimeMs(stat, 'ctime') }
}
function statTimeMs(stat, prefix = 'mtime') {
  const ns = stat[prefix + 'Ns']
  return typeof ns === 'bigint' ? Number(ns / 1000000000n) * 1000 + Number(ns % 1000000000n) / 1000000 : Number(stat[prefix + 'Ms'])
}
function sameIdentity(stat, identity) {
  return !identity || (String(Number(stat.dev)) === identity.dev && String(Number(stat.ino)) === identity.ino && Math.abs(Number(stat.ctimeMs) - identity.ctimeMs) <= 1)
}
async function inspectPlainPath(target, exclusions = []) {
  if (typeof target !== 'string' || !path.isAbsolute(target) || target.includes('\0')) throw new Error('文件路径无效。')
  target = path.resolve(target)
  if (isIgnored(target, exclusions)) throw new Error('此文件已在忽略清单中。')
  let current = target, result
  while (true) {
    const stat = await fs.lstat(current)
    if (stat.isSymbolicLink()) throw new Error('路径已经变化或包含目录链接，请重新扫描。')
    if (current === target) result = stat
    else if (!stat.isDirectory()) throw new Error('父目录已经变化，请重新扫描。')
    const parent = path.dirname(current)
    if (parent === current) break
    current = parent
  }
  return { target, stat: result }
}
async function validateFileSnapshot(item, exclusions = [], { mtimeToleranceMs = 0 } = {}) {
  if (!Number.isFinite(item?.bytes) || !Number.isFinite(item?.mtimeMs)) throw new Error('文件快照不完整，请重新扫描。')
  const { target, stat } = await inspectPlainPath(item?.path, exclusions)
  if (!stat.isFile() || stat.size !== item.bytes || Math.abs(stat.mtimeMs - item.mtimeMs) > mtimeToleranceMs || !sameIdentity(stat, item.fileIdentity)) {
    throw new Error('文件已经变化，请重新扫描。')
  }
  return { target, stat }
}
async function hashFileSnapshot(item, exclusions = [], { signal } = {}) {
  const { target, stat } = await validateFileSnapshot(item, exclusions)
  const identity = fileIdentity(stat), handle = await fs.open(target, 'r')
  try {
    const opened = await handle.stat()
    if (!sameIdentity(opened, identity) || opened.size !== item.bytes || opened.mtimeMs !== item.mtimeMs) throw new Error('文件已经变化，请重新扫描。')
    const hash = createHash('sha256'), buffer = Buffer.alloc(256 * 1024)
    let position = 0
    while (true) {
      if (signal?.aborted) throw new Error('已停止文件检查。')
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, position)
      if (!bytesRead) break
      hash.update(buffer.subarray(0, bytesRead)); position += bytesRead
    }
    const after = await handle.stat()
    if (!sameIdentity(after, identity) || after.size !== item.bytes || after.mtimeMs !== item.mtimeMs) throw new Error('文件在读取期间发生变化，请重新扫描。')
    await validateFileSnapshot({ ...item, fileIdentity: identity }, exclusions)
    return { hash: hash.digest('hex'), fileIdentity: identity }
  } finally { await handle.close() }
}

module.exports = { inspectPlainPath, validateFileSnapshot, hashFileSnapshot, fileIdentity, sameIdentity, isIgnored, statTimeMs }
