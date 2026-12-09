const fs = require('node:fs/promises')
const path = require('node:path')
const { createHash } = require('node:crypto')
const { assertLocalStoragePath, inspectStoragePaths, readWindowsSiblingStates, stateDecision } = require('./file-storage-state')
const { storageContext } = require('./cloud-storage')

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
async function resolveCanonicalDirectory(original, exclusions, skipInitialStorageCheck = false) {
  if (!skipInitialStorageCheck) await assertLocalStoragePath(original)
  if (isIgnored(original, exclusions)) throw new Error('此文件已在忽略清单中。')
  let result = await plainAncestors(original)
  const identity = fileIdentity(await fs.lstat(original, { bigint: true }))
  const canonical = await fs.realpath(original)
  const changed = normalized(canonical) !== normalized(original)
  if (changed) await assertLocalStoragePath(canonical)
  if (isIgnored(canonical, exclusions)) throw new Error('此文件已在忽略清单中。')
  if (changed) {
    result = await plainAncestors(canonical)
    await assertLocalStoragePath(original)
    await plainAncestors(original)
    if (!sameIdentity(await fs.lstat(canonical, { bigint: true }), identity) || !sameIdentity(await fs.lstat(original, { bigint: true }), identity)) {
      throw Object.assign(new Error('文件路径已经变化，请重新扫描。'), { code: 'ESTALE' })
    }
  } else if (!sameIdentity(await fs.lstat(canonical, { bigint: true }), identity)) {
    throw Object.assign(new Error('文件路径已经变化，请重新扫描。'), { code: 'ESTALE' })
  }
  return { target: canonical, stat: result, fileIdentity: identity }
}
async function inspectPlainPath(target, exclusions = []) {
  if (typeof target !== 'string' || !path.isAbsolute(target) || target.includes('\0')) throw new Error('文件路径无效。')
  return resolveCanonicalDirectory(path.resolve(target), exclusions, false)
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
/**
 * High-throughput batch equivalent of inspectPlainPath / validateFileSnapshot for
 * file items sharing parent directories. Performs fresh per-batch ancestor and
 * canonical checks once per unique parent directory, then batches Windows
 * attribute verification via readWindowsSiblingStates (up to 128 siblings/IPC)
 * and runs concurrent single lstat(bigint) checks per file.
 */
async function validateFileSnapshotsBatch(items, exclusions = [], { mtimeToleranceMs = 0, concurrency = 64, onProgress = null } = {}) {
  const results = new Array(items.length)
  if (!items.length) return results
  const prepared = prepareIgnoredExclusions(exclusions)
  const fastWin = process.platform === 'win32'
  const directItems = []
  const byParent = new Map()
  let completed = 0

  for (let i = 0; i < items.length; i += 1) {
    const item = items[i]
    if (typeof item?.path !== 'string' || !path.isAbsolute(item.path) || item.path.includes('\0')) {
      results[i] = { ok: false, error: new Error('文件路径无效。') }
      completed++
      continue
    }
    const resolved = path.resolve(item.path)
    if (storageContext(resolved)) {
      results[i] = { ok: false, error: Object.assign(new Error(storageContext(resolved).result), { code: 'ESTORAGE', storageMessage: storageContext(resolved).result }) }
      completed++
      continue
    }
    if (isIgnored(resolved, prepared)) {
      results[i] = { ok: false, error: new Error('此文件已在忽略清单中。') }
      completed++
      continue
    }
    if (fastWin && !resolved.includes('~')) {
      directItems.push({ index: i, item, canonical: resolved })
    } else {
      const parent = path.dirname(resolved)
      const parentKey = normalized(parent)
      if (!byParent.has(parentKey)) byParent.set(parentKey, { parent, entries: [] })
      byParent.get(parentKey).entries.push({ index: i, item, resolved, base: path.basename(resolved) })
    }
  }

  // Fast Windows batch path: inspectStoragePaths checks every ancestor + target for
  // network/offline/reparse (0x400) attributes in C# Parallel.For (128 arbitrary paths/IPC)
  // instead of issuing 2 separate PowerShell IPCs per distinct parent directory.
  if (directItems.length) {
    const decisions = await inspectStoragePaths(directItems.map(entry => entry.canonical))
    let cursor = 0
    const workerCount = Math.min(Math.max(1, Number(concurrency) || 64), directItems.length, 32)
    await Promise.all(Array.from({ length: workerCount }, async () => {
      while (cursor < directItems.length) {
        const slot = cursor++
        const { index, item, canonical } = directItems[slot]
        const decision = decisions[slot]
        if (!decision?.allowed) {
          results[index] = { ok: false, error: Object.assign(new Error(decision?.message || '无法确认文件状态。'), { code: decision?.code || 'ESTORAGE', storageMessage: decision?.message }) }
          continue
        }
        try {
          if (item.fileIdentity) {
            if (!Number.isFinite(item.bytes) || !Number.isFinite(item.mtimeMs)) {
              throw new Error('文件快照不完整，请重新扫描。')
            }
            if (item.fileIdentity.exact && typeof item.fileIdentity.ino === 'string' && /^\d{1,39}$/.test(item.fileIdentity.ino) && BigInt(item.fileIdentity.ino) > 0xffffffffffffffffn) {
              throw new Error('这个文件的身份暂时无法完整核对，未处理。')
            }
          }
          const exactStat = await fs.lstat(canonical, { bigint: true })
          if (exactStat.isSymbolicLink() || !exactStat.isFile()) {
            throw Object.assign(new Error('文件已经变化，请重新扫描。'), { code: 'ESTALE', storageMessage: '文件已经变化，请重新扫描。' })
          }
          if (item.fileIdentity) {
            const preciseMismatch = (item.mtimeNs && String(exactStat.mtimeNs) !== item.mtimeNs) || (item.ctimeNs && String(exactStat.ctimeNs) !== item.ctimeNs)
            if (preciseMismatch || Number(exactStat.size) !== item.bytes || Math.abs(statTimeMs(exactStat) - item.mtimeMs) > Math.max(mtimeToleranceMs, 0.001) || !sameIdentity(exactStat, item.fileIdentity)) {
              throw Object.assign(new Error('文件已经变化，请重新扫描。'), { code: 'ESTALE', storageMessage: '文件已经变化，请重新扫描。' })
            }
          }
          results[index] = {
            ok: true,
            target: canonical,
            exactStat,
            fileIdentity: fileIdentity(exactStat),
            links: Number(exactStat.nlink)
          }
        } catch (error) {
          results[index] = { ok: false, error }
        }
      }
    }))
    completed += directItems.length
    onProgress?.(completed, items.length)
  }

  const groups = [...byParent.values()]
  const parentDecisions = groups.length ? await inspectStoragePaths(groups.map(group => group.parent)) : []
  const dirConcurrency = Math.min(16, Math.max(1, groups.length))
  const perDirFileConcurrency = Math.max(1, Math.min(Number(concurrency) || 64, dirConcurrency > 1 ? 16 : 64))
  let groupCursor = 0

  await Promise.all(Array.from({ length: dirConcurrency }, async () => {
    while (groupCursor < groups.length) {
      const groupIndex = groupCursor++
      const group = groups[groupIndex]
      const decision = parentDecisions[groupIndex]
      let canonicalParent
      try {
        if (!decision?.allowed) throw Object.assign(new Error(decision?.message || '无法确认文件状态。'), { code: decision?.code || 'ESTORAGE', storageMessage: decision?.message })
        const checkedParent = await resolveCanonicalDirectory(group.parent, prepared, true)
        if (!checkedParent.stat.isDirectory()) throw Object.assign(new Error('父目录已经变化，请重新扫描。'), { code: 'ESTALE' })
        canonicalParent = checkedParent.target
      } catch (error) {
        for (const entry of group.entries) results[entry.index] = { ok: false, error }
        completed += group.entries.length
        onProgress?.(completed, items.length)
        continue
      }

      const candidates = group.entries.map(entry => ({
        ...entry,
        canonical: path.join(canonicalParent, entry.base)
      }))

      // Verify Windows file attributes (offline/cloud/reparse) in batches of 128 siblings per IPC.
      const storageDecisions = new Array(candidates.length)
      for (let offset = 0; offset < candidates.length; offset += 128) {
        const chunk = candidates.slice(offset, offset + 128)
        const paths = chunk.map(c => c.canonical)
        let rows = null
        try { rows = await readWindowsSiblingStates(paths) } catch { rows = null }
        for (let j = 0; j < chunk.length; j += 1) {
          storageDecisions[offset + j] = stateDecision(rows?.[j] ?? null)
        }
      }

      // Concurrent single lstat(bigint) per child file to validate type, non-symlink, and snapshot identity.
      let cursor = 0
      const workerCount = Math.min(perDirFileConcurrency, candidates.length)
      await Promise.all(Array.from({ length: workerCount }, async () => {
        while (cursor < candidates.length) {
          const slot = cursor++
          const { index, item, canonical } = candidates[slot]
          const decision = storageDecisions[slot]
          if (!decision?.allowed) {
            results[index] = { ok: false, error: Object.assign(new Error(decision?.message || '无法确认文件状态。'), { code: decision?.code || 'ESTORAGE', storageMessage: decision?.message }) }
            continue
          }
          if (isIgnored(canonical, prepared)) {
            results[index] = { ok: false, error: new Error('此文件已在忽略清单中。') }
            continue
          }
          try {
            if (item.fileIdentity) {
              if (!Number.isFinite(item.bytes) || !Number.isFinite(item.mtimeMs)) {
                throw new Error('文件快照不完整，请重新扫描。')
              }
              if (item.fileIdentity.exact && typeof item.fileIdentity.ino === 'string' && /^\d{1,39}$/.test(item.fileIdentity.ino) && BigInt(item.fileIdentity.ino) > 0xffffffffffffffffn) {
                throw new Error('这个文件的身份暂时无法完整核对，未处理。')
              }
            }
            const exactStat = await fs.lstat(canonical, { bigint: true })
            if (exactStat.isSymbolicLink() || !exactStat.isFile()) {
              throw Object.assign(new Error('文件已经变化，请重新扫描。'), { code: 'ESTALE', storageMessage: '文件已经变化，请重新扫描。' })
            }
            if (item.fileIdentity) {
              const preciseMismatch = (item.mtimeNs && String(exactStat.mtimeNs) !== item.mtimeNs) || (item.ctimeNs && String(exactStat.ctimeNs) !== item.ctimeNs)
              if (preciseMismatch || Number(exactStat.size) !== item.bytes || Math.abs(statTimeMs(exactStat) - item.mtimeMs) > Math.max(mtimeToleranceMs, 0.001) || !sameIdentity(exactStat, item.fileIdentity)) {
                throw Object.assign(new Error('文件已经变化，请重新扫描。'), { code: 'ESTALE', storageMessage: '文件已经变化，请重新扫描。' })
              }
            }
            results[index] = {
              ok: true,
              target: canonical,
              exactStat,
              fileIdentity: fileIdentity(exactStat),
              links: Number(exactStat.nlink)
            }
          } catch (error) {
            results[index] = { ok: false, error }
          }
        }
      }))
      completed += group.entries.length
      onProgress?.(completed, items.length)
    }
  }))

  return results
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

async function readSnapshotHashesBatch(items, exclusions = [], { signal, sample = false, concurrency = sample ? 16 : 4, onItemDone = null, hashCache = null } = {}) {
  const check = () => { if (signal?.aborted) throw Object.assign(new Error('已停止文件检查。'), { code: 'ABORT_ERR' }) }
  const results = new Array(items.length)
  if (!items.length) return results
  check()
  const prepared = prepareIgnoredExclusions(exclusions)
  const pre = await validateFileSnapshotsBatch(items, prepared)
  check()
  const work = []
  for (let i = 0; i < items.length; i++) {
    if (items[i]?.links > 1) { results[i] = { ok: false, shared: true }; onItemDone?.(); continue }
    if (!pre[i].ok) { results[i] = { ok: false, error: pre[i].error }; onItemDone?.(); continue }
    if (pre[i].links > 1) { results[i] = { ok: false, shared: true }; onItemDone?.(); continue }
    if (hashCache && pre[i].exactStat) {
      const both = typeof hashCache.lookupBoth === 'function' ? hashCache.lookupBoth(pre[i].exactStat) : null
      if (sample && both?.sampleHash && both?.fullHash) {
        results[i] = { ok: true, result: { target: pre[i].target, hash: both.sampleHash, fullHash: both.fullHash, fileIdentity: pre[i].fileIdentity, links: pre[i].links, readBytes: 0, cached: true } }
        onItemDone?.()
        continue
      }
      const cachedHash = both ? (sample ? both.sampleHash : both.fullHash) : hashCache.lookup(pre[i].exactStat, sample)
      if (cachedHash) {
        results[i] = { ok: true, result: { target: pre[i].target, hash: cachedHash, fileIdentity: pre[i].fileIdentity, links: pre[i].links, readBytes: 0, cached: true } }
        onItemDone?.()
        continue
      }
    }
    work.push(i)
  }
  if (!work.length) return results

  const readOutcomes = new Map()
  const workerCount = Math.min(Math.max(1, Number(concurrency) || 1), work.length)
  const exactTime = (stat, item) => (!item.mtimeNs || String(stat.mtimeNs) === item.mtimeNs) && (!item.ctimeNs || String(stat.ctimeNs) === item.ctimeNs)
  let cursor = 0
  await Promise.all(Array.from({ length: workerCount }, async () => {
    const buffer = Buffer.allocUnsafe(sample ? 4096 : 1024 * 1024)
    while (cursor < work.length) {
      if (signal?.aborted) break
      const idx = work[cursor++]
      const item = items[idx], target = pre[idx].target, identity = pre[idx].fileIdentity
      try {
        check()
        const handle = await fs.open(target, 'r')
        try {
          const opened = await handle.stat({ bigint: true })
          if (!exactTime(opened, item) || !sameIdentity(opened, identity) || Number(opened.size) !== item.bytes || Math.abs(statTimeMs(opened) - item.mtimeMs) > 0.001) {
            throw new Error('文件已经变化，请重新扫描。')
          }
          const hash = createHash('sha256')
          let readBytes = 0
          if (sample) hash.update('TV-duplicate-sample-v1\0' + item.bytes + '\0')
          const prefix = Math.min(4096, item.bytes)
          const ranges = sample
            ? [[0, prefix], ...(item.bytes >= 12288 ? [[Math.floor((item.bytes - 4096) / 2), 4096]] : []), ...(item.bytes > prefix ? [[Math.max(prefix, item.bytes - 4096), Math.min(4096, item.bytes - prefix)]] : [])]
            : [[0, item.bytes]]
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
          if (!exactTime(after, item) || !sameIdentity(after, identity) || Number(after.size) !== item.bytes || Math.abs(statTimeMs(after) - item.mtimeMs) > 0.001) {
            throw new Error('文件在读取期间发生变化，请重新扫描。')
          }
          readOutcomes.set(idx, { target, hash: hash.digest('hex'), fileIdentity: identity, links: Number(after.nlink), readBytes })
        } finally { await handle.close() }
      } catch (error) {
        if (error.code === 'ABORT_ERR') break
        results[idx] = { ok: false, error }
        onItemDone?.()
      }
    }
  }))
  check()

  const postIndices = [...readOutcomes.keys()]
  if (postIndices.length) {
    const cacheWrites = []
    if (sample) {
      // Sample reads only exclude non-matches and never authorize a duplicate group or deletion;
      // pre-validation plus handle.stat(after) already verified identity and link count.
      for (const idx of postIndices) {
        const outcome = readOutcomes.get(idx)
        if (outcome.links > 1) results[idx] = { ok: false, shared: true }
        else {
          results[idx] = { ok: true, result: { target: outcome.target, hash: outcome.hash, fileIdentity: outcome.fileIdentity, links: outcome.links, readBytes: outcome.readBytes } }
          if (hashCache && pre[idx]?.exactStat) cacheWrites.push({ exactStat: pre[idx].exactStat, hash: outcome.hash })
        }
        onItemDone?.()
      }
    } else {
      const postItems = postIndices.map(idx => ({ ...items[idx], fileIdentity: readOutcomes.get(idx).fileIdentity }))
      const post = await validateFileSnapshotsBatch(postItems, prepared)
      check()
      for (let k = 0; k < postIndices.length; k++) {
        const idx = postIndices[k], outcome = readOutcomes.get(idx), checkResult = post[k]
        if (!checkResult.ok) results[idx] = { ok: false, error: checkResult.error }
        else if (checkResult.links > 1) results[idx] = { ok: false, shared: true }
        else {
          results[idx] = { ok: true, result: { target: outcome.target, hash: outcome.hash, fileIdentity: outcome.fileIdentity, links: checkResult.links, readBytes: outcome.readBytes } }
          if (hashCache && checkResult.exactStat) cacheWrites.push({ exactStat: checkResult.exactStat, hash: outcome.hash })
        }
        onItemDone?.()
      }
    }
    if (hashCache && cacheWrites.length) hashCache.recordBatch(cacheWrites, sample)
  }
  return results
}

module.exports = { inspectPlainPath, validateFileSnapshot, validateFileSnapshotsBatch, hashFileSnapshot, sampleFileSnapshot, readSnapshotHashesBatch, fileIdentity, sameIdentity, isIgnored, createIgnoredMatcher, prepareIgnoredExclusions, isPreparedIgnoredExclusions, minimalIgnoredDirectories, statTimeMs }
