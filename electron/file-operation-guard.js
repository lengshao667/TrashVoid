const fs = require('node:fs/promises')
const path = require('node:path')
const { createHash } = require('node:crypto')
const { assertLocalStoragePath } = require('./file-storage-state')

const normalized = target => path.resolve(target).replace(/[\\/]$/, '').toLowerCase()
const preparedExclusions = new WeakMap()
function isIgnored(target, exclusions = []) {
  const matcher = preparedExclusions.get(exclusions)
  if (matcher) return matcher(target)
  const value = normalized(target)
  return exclusions.some(rule => rule?.path && (value === normalized(rule.path) || value.startsWith(normalized(rule.path) + path.sep)))
}
function hasIgnoredAncestor(value, keys) {
  let position = value.indexOf(path.sep)
  while (position !== -1) {
    if (keys.has(value.slice(0, position))) return true
    position = value.indexOf(path.sep, position + 1)
  }
  return false
}
function createIgnoredMatcher(exclusions) {
  const keys = new Set(exclusions.filter(rule => rule?.path).map(rule => normalized(rule.path)))
  return target => { const value = normalized(target); return keys.has(value) || hasIgnoredAncestor(value, keys) }
}
function prepareIgnoredExclusions(exclusions) {
  if (!Array.isArray(exclusions)) throw new TypeError('忽略清单无效。')
  if (preparedExclusions.has(exclusions)) return exclusions
  const snapshot = exclusions.map(rule => rule && typeof rule === 'object' ? Object.freeze({ ...rule }) : rule)
  Object.freeze(snapshot)
  preparedExclusions.set(snapshot, createIgnoredMatcher(snapshot))
  return snapshot
}
const isPreparedIgnoredExclusions = exclusions => preparedExclusions.has(exclusions)
function minimalIgnoredDirectories(exclusions, root) {
  const keys = new Set(exclusions.map(rule => normalized(rule.path))), seen = new Set()
  return exclusions.filter(rule => {
    if (!isIgnored(rule.path, [{ path: root }])) return false
    const value = normalized(rule.path)
    if (seen.has(value)) return false
    seen.add(value)
    return !hasIgnoredAncestor(value, keys)
  })
}
function fileIdentity(stat) {
  return { dev: String(stat.dev), ino: String(stat.ino), ctimeMs: statTimeMs(stat, 'ctime'), ...(typeof stat.ino === 'bigint' ? { exact: true } : {}) }
}
function statTimeMs(stat, prefix = 'mtime') {
  const ns = stat[prefix + 'Ns']
  return typeof ns === 'bigint' ? Number(ns / 1000000000n) * 1000 + Number(ns % 1000000000n) / 1000000 : Number(stat[prefix + 'Ms'])
}
function sameIdentity(stat, identity) {
  const id = value => identity?.exact ? String(value) : String(Number(value))
  return !identity || (id(stat.dev) === identity.dev && id(stat.ino) === identity.ino && Math.abs(statTimeMs(stat, 'ctime') - identity.ctimeMs) <= 1)
}
async function inspectPlainPath(target, exclusions = []) {
  if (typeof target !== 'string' || !path.isAbsolute(target) || target.includes('\0')) throw new Error('文件路径无效。')
  target = path.resolve(target)
  await assertLocalStoragePath(target)
  if (isIgnored(target, exclusions)) throw new Error('此文件已在忽略清单中。')
  const original = target
  async function plainAncestors(value) {
    let current = value, result
    while (true) {
      const stat = await fs.lstat(current)
      if (stat.isSymbolicLink()) throw new Error('路径已经变化或包含目录链接，请重新扫描。')
      if (current === value) result = stat
      else if (!stat.isDirectory()) throw new Error('父目录已经变化，请重新扫描。')
      const parent = path.dirname(current)
      if (parent === current) return result
      current = parent
    }
  }
  let result = await plainAncestors(original)
  const identity = fileIdentity(await fs.lstat(original, { bigint: true }))
  const canonical = await fs.realpath(original)
  await assertLocalStoragePath(canonical)
  if (isIgnored(canonical, exclusions)) throw new Error('此文件已在忽略清单中。')
  if (normalized(canonical) !== normalized(original)) {
    result = await plainAncestors(canonical)
    await assertLocalStoragePath(original)
    await plainAncestors(original)
    if (!sameIdentity(await fs.lstat(canonical, { bigint: true }), identity) || !sameIdentity(await fs.lstat(original, { bigint: true }), identity)) {
      throw Object.assign(new Error('文件路径已经变化，请重新扫描。'), { code: 'ESTALE' })
    }
  }
  if (!sameIdentity(await fs.lstat(canonical, { bigint: true }), identity)) throw Object.assign(new Error('文件路径已经变化，请重新扫描。'), { code: 'ESTALE' })
  target = canonical
  return { target, stat: result, fileIdentity: identity }
}
async function validateFileSnapshot(item, exclusions = [], { mtimeToleranceMs = 0 } = {}) {
  if (!Number.isFinite(item?.bytes) || !Number.isFinite(item?.mtimeMs)) throw new Error('文件快照不完整，请重新扫描。')
  if (item.fileIdentity?.exact && typeof item.fileIdentity.ino === 'string' && /^\d{1,39}$/.test(item.fileIdentity.ino) && BigInt(item.fileIdentity.ino) > 0xffffffffffffffffn) {
    throw new Error('这个文件的身份暂时无法完整核对，未处理。')
  }
  const { target, stat } = await inspectPlainPath(item?.path, exclusions)
  const exactStat = await fs.lstat(target, { bigint: true })
  const preciseMismatch = item.mtimeNs && String(exactStat.mtimeNs) !== item.mtimeNs || item.ctimeNs && String(exactStat.ctimeNs) !== item.ctimeNs
  if (preciseMismatch || !stat.isFile() || !exactStat.isFile() || Number(exactStat.size) !== item.bytes || Math.abs(statTimeMs(exactStat) - item.mtimeMs) > Math.max(mtimeToleranceMs, 0.001) || !sameIdentity(exactStat, item.fileIdentity)) {
    throw Object.assign(new Error('文件已经变化，请重新扫描。'), { code: 'ESTALE', storageMessage: '文件已经变化，请重新扫描。' })
  }
  return { target, stat, fileIdentity: fileIdentity(exactStat), links: Number(exactStat.nlink) }
}
async function readSnapshotHash(item, exclusions, { signal } = {}, sample = false) {
  const check = () => { if (signal?.aborted) throw Object.assign(new Error('已停止文件检查。'), { code: 'ABORT_ERR' }) }
  check()
  const { target, fileIdentity: identity } = await validateFileSnapshot(item, exclusions)
  check()
  const handle = await fs.open(target, 'r')
  try {
    const opened = await handle.stat({ bigint: true })
    const exactTime = stat => (!item.mtimeNs || String(stat.mtimeNs) === item.mtimeNs) && (!item.ctimeNs || String(stat.ctimeNs) === item.ctimeNs)
    if (!exactTime(opened) || !sameIdentity(opened, identity) || Number(opened.size) !== item.bytes || Math.abs(statTimeMs(opened) - item.mtimeMs) > 0.001) throw new Error('文件已经变化，请重新扫描。')
    // Small files use only their own size; larger sequential reads use 1 MiB.
    const hash = createHash('sha256'), buffer = Buffer.alloc(sample ? 4096 : Math.min(item.bytes, 1024 * 1024))
    let readBytes = 0
    if (sample) hash.update('TV-duplicate-sample-v1\0' + item.bytes + '\0')
    const prefix = Math.min(4096, item.bytes)
    // A midpoint sample filters equal headers and trailers without weakening the
    // complete hash still required before a duplicate group is returned.
    const ranges = sample ? [[0, prefix], ...(item.bytes >= 12288 ? [[Math.floor((item.bytes - 4096) / 2), 4096]] : []),
      ...(item.bytes > prefix ? [[Math.max(prefix, item.bytes - 4096), Math.min(4096, item.bytes - prefix)]] : [])] : [[0, item.bytes]]
    for (const [start, length] of ranges) {
      let position = start
      while (position < start + length) {
        check()
        const { bytesRead } = await handle.read(buffer, 0, Math.min(buffer.length, start + length - position), position)
        if (!bytesRead) throw new Error('文件未能完整读取，请重新扫描。')
        hash.update(buffer.subarray(0, bytesRead)); position += bytesRead; readBytes += bytesRead
      }
    }
    check()
    const after = await handle.stat({ bigint: true })
    if (!exactTime(after) || !sameIdentity(after, identity) || Number(after.size) !== item.bytes || Math.abs(statTimeMs(after) - item.mtimeMs) > 0.001) throw new Error('文件在读取期间发生变化，请重新扫描。')
    const final = await validateFileSnapshot({ ...item, fileIdentity: identity }, exclusions)
    return { target, hash: hash.digest('hex'), fileIdentity: identity, links: final.links, readBytes }
  } finally { await handle.close() }
}
function hashFileSnapshot(item, exclusions = [], options) { return readSnapshotHash(item, exclusions, options, false) }
// A sample can only exclude non-matches. Never use it to authorize a duplicate
// group or deletion; callers must still perform complete SHA-256 verification.
function sampleFileSnapshot(item, exclusions = [], options) { return readSnapshotHash(item, exclusions, options, true) }

module.exports = { inspectPlainPath, validateFileSnapshot, hashFileSnapshot, sampleFileSnapshot, fileIdentity, sameIdentity, isIgnored, createIgnoredMatcher, prepareIgnoredExclusions, isPreparedIgnoredExclusions, minimalIgnoredDirectories, statTimeMs }
