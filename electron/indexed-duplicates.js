const path = require('node:path')
const fs = require('node:fs')
const { indexReader } = require('./unified-index-store')
const { openAnalysis } = require('./indexed-analysis-store')
const { unifiedRuntime, volumeRoot } = require('./unified-runtime')
const { hashFileSnapshot, sampleFileSnapshot, readSnapshotHashesBatch, validateFileSnapshot, prepareIgnoredExclusions } = require('./file-operation-guard')
const { explainAdvancedFile } = require('./advanced-tools')
const { fileActionPolicy } = require('./file-action-policy')
const { Worker } = require('node:worker_threads')
const SAMPLE_MIN_BYTES = 32 * 1024
// Small 4 KiB head/mid/tail samples scale well on SSDs; keep full-file reads bounded
// and large (>8 MiB) reads sequential to avoid interleaved seeks on hard disks.
const SAMPLE_CONCURRENCY = 24, HASH_CONCURRENCY = 4, LARGE_HASH_CONCURRENCY = 1, PARALLEL_HASH_MAX_BYTES = 8 * 1024 * 1024, SAMPLE_BATCH_SIZE = 512, HASH_BATCH_SIZE = 256
// 内容核对是唯一真正吃 I/O 的阶段：按体积从大到小核对，超过预算就停并如实标 partial，
// 而不是让人对着进度条等几分钟（大文件重复占的空间最多，先核对它们收益最高）。
const MAX_FULL_HASH_BYTES = 48 * 1024 * 1024 * 1024

function createDuplicateWorkerSession(filename, signal) {
  if (signal?.aborted) return null
  const worker = new Worker(path.join(__dirname, 'indexed-duplicates-worker.js'), {
    workerData: { filename, sampleMinBytes: SAMPLE_MIN_BYTES, session: true }
  })
  const pending = new Map()
  let nextId = 0, alive = true, closedError = null
  const shutdown = error => {
    if (!alive) return
    alive = false; closedError = error
    signal?.removeEventListener?.('abort', onAbort)
    for (const item of pending.values()) item.reject(error)
    pending.clear()
    worker.terminate().catch(() => {})
  }
  const onAbort = () => shutdown(Object.assign(Error('重复文件检查已停止。'), { code: 'ABORT_ERR' }))
  signal?.addEventListener?.('abort', onAbort, { once: true })
  worker.on('message', value => {
    const item = pending.get(value.id)
    if (!item) return
    pending.delete(value.id)
    if (value.error) item.reject(Error(value.error))
    else item.resolve(value.result)
  })
  worker.on('error', error => shutdown(error))
  worker.on('exit', code => {
    if (alive) shutdown(Error(code === 0 ? '重复文件记录整理已结束。' : '重复文件记录整理未完成。'))
  })
  return {
    run(stage, { offset = 0, scopes } = {}) {
      if (signal?.aborted) return Promise.reject(Object.assign(Error('重复文件检查已停止。'), { code: 'ABORT_ERR' }))
      if (!alive) return Promise.reject(closedError || Error('重复文件记录整理未完成。'))
      return new Promise((resolve, reject) => {
        const id = ++nextId
        const recognition = stage === 'groups' ? { installedSoftware: require('./installed-software-index').installedSoftwareLocations(), storageRoots: require('./cloud-storage').storageRoots() } : {}
        pending.set(id, { resolve, reject })
        try { worker.postMessage({ id, stage, offset, scopes, ...recognition }) }
        catch (error) { pending.delete(id); reject(error) }
      })
    },
    close() { shutdown(Error('重复文件记录整理已结束。')) }
  }
}

function prepareDuplicateRecords(filename, stage, signal, offset = 0, scopes) {
  if (signal?.aborted) return Promise.reject(Object.assign(Error('重复文件检查已停止。'), { code: 'ABORT_ERR' }))
  return new Promise((resolve, reject) => {
    const recognition = stage === 'groups' ? { installedSoftware: require('./installed-software-index').installedSoftwareLocations(), storageRoots: require('./cloud-storage').storageRoots() } : {}
    const worker = new Worker(path.join(__dirname, 'indexed-duplicates-worker.js'), { workerData: { filename, stage, sampleMinBytes: SAMPLE_MIN_BYTES, offset, scopes, ...recognition } })
    let result, error, aborted = false
    const abort = () => { aborted = true; worker.terminate().catch(() => {}) }
    signal?.addEventListener?.('abort', abort, { once: true })
    if (signal?.aborted) abort()
    worker.on('message', value => { if (value.error) error = Error(value.error); else result = value.result })
    worker.on('error', value => { error = value })
    worker.on('exit', code => {
      signal?.removeEventListener?.('abort', abort)
      if (aborted) reject(Object.assign(Error('重复文件检查已停止。'), { code: 'ABORT_ERR' }))
      else if (error || code !== 0 || !result) reject(error || Error('重复文件记录整理未完成。'))
      else resolve(result)
    })
  })
}

function sameFile(filename, initial) {
  const current = fs.lstatSync(filename, { bigint: true })
  return current.isFile() && !current.isSymbolicLink() && current.dev === initial.dev && current.ino === initial.ino && current.birthtimeNs === initial.birthtimeNs
}
function sources(db, filename, verify = false) {
  const readers = new Map()
  const identities = new Map()
  function readerFor(scope) {
    if (!readers.has(scope)) {
      const source = db.prepare('SELECT * FROM scopes WHERE id=?').get(scope)
      if (!source || path.dirname(source.filename) !== path.dirname(filename) || !/^snapshot-[a-f0-9-]{36}\.sqlite$/.test(path.basename(source.filename))) throw Error('重复文件清单已失效。')
      const initial = verify ? fs.lstatSync(source.filename, { bigint: true }) : null
      if (verify && (!initial.isFile() || initial.isSymbolicLink())) throw Error('扫描记录已变化，请重新查找。')
      const reader = indexReader(source.filename)
      try {
        if (verify && !sameFile(source.filename, initial)) throw Error('扫描记录已变化，请重新查找。')
        if (verify) identities.set(scope, { filename: source.filename, initial, version: reader.dataVersion() })
        readers.set(scope, reader)
      } catch (error) { reader.close(); throw error }
    }
    return readers.get(scope)
  }
  function rawFile(row) {
    const item = readerFor(row.scope).fileById(row.file)
    if (!item) throw Error('文件清单已变化，请重新查找。')
    return item
  }
  function rawFiles(rows) {
    const scopes = new Map(), found = new Map()
    for (const row of rows) {
      if (!scopes.has(row.scope)) scopes.set(row.scope, new Set())
      scopes.get(row.scope).add(row.file)
    }
    for (const [scope, ids] of scopes) {
      const reader = readerFor(scope), files = new Map(), values = [...ids]
      for (let offset = 0; offset < values.length; offset += 256) {
        for (const [id, file] of reader.filesByIds(values.slice(offset, offset + 256))) files.set(id, file)
      }
      found.set(scope, files)
    }
    return rows.map(row => {
      const file = found.get(row.scope).get(row.file)
      if (!file) throw Error('文件清单已变化，请重新查找。')
      return file
    })
  }
  return { rawFile, rawFiles, file: row => { const item = rawFile(row); return { ...item, ...explainAdvancedFile(item.path) } },
    verify: () => { for (const [scope, { filename, initial, version }] of identities) if (!sameFile(filename, initial) || readers.get(scope).dataVersion() !== version) throw Error('扫描记录已变化，请重新查找。') },
    close: () => { for (const reader of readers.values()) reader.close() } }
}
function hashFor(id) {
  if (!/^duplicate-[a-f0-9]{64}$/.test(id || '')) throw Error('重复文件组无效。')
  return id.slice(10)
}
function copyRows(db, source, id, offset = 0, limit = 50) {
  const rows = db.prepare('SELECT * FROM refs WHERE grouping=? ORDER BY id LIMIT ? OFFSET ?').all(hashFor(id), limit, Math.max(0, offset))
  return source.rawFiles(rows).map((item, index) => ({ ...item, ...explainAdvancedFile(item.path), id: 'copy-' + rows[index].id, canDelete: rows[index].payload === '1' }))
}
function copyPage(filename, id, offset = 0) {
  const db = openAnalysis(filename), source = sources(db, filename), hash = hashFor(id)
  try {
    const total = db.prepare('SELECT count(*) AS n FROM refs WHERE grouping=?').get(hash).n
    return { total, offset, copies: copyRows(db, source, id, offset) }
  } finally { source.close(); db.close() }
}
function reportCopyPage(filename, id, offset = 0) {
  const db = openAnalysis(filename), source = sources(db, filename), hash = hashFor(id)
  try {
    const total = db.prepare('SELECT count(*) AS n FROM refs WHERE grouping=?').get(hash).n
    const rows = db.prepare('SELECT * FROM refs WHERE grouping=? ORDER BY id LIMIT 50 OFFSET ?').all(hash, Math.max(0, offset))
    return { total, offset, copies: source.rawFiles(rows).map((item, index) => ({ id: 'copy-' + rows[index].id, path: item.path })) }
  } finally { source.close(); db.close() }
}
function openReportCopies(filename) {
  const initial = fs.lstatSync(filename, { bigint: true })
  if (!initial.isFile() || initial.isSymbolicLink()) throw Error('分析记录已变化，请重新查找。')
  const db = openAnalysis(filename), source = sources(db, filename, true)
  try {
    if (!sameFile(filename, initial)) throw Error('分析记录已变化，请重新查找。')
    const versionQuery = db.prepare('PRAGMA data_version'), version = versionQuery.get().data_version
    const counts = db.prepare('SELECT count(*) AS n FROM refs WHERE grouping=?')
    const refs = db.prepare('SELECT * FROM refs WHERE grouping=? ORDER BY id LIMIT 50 OFFSET ?')
    const check = () => { if (!sameFile(filename, initial) || versionQuery.get().data_version !== version) throw Error('分析记录已变化，请重新查找。'); source.verify() }
    return { page(id, offset = 0) {
      check()
      const hash = hashFor(id), total = counts.get(hash).n
      const rows = refs.all(hash, Math.max(0, offset))
      const copies = source.rawFiles(rows).map((item, index) => ({ id: 'copy-' + rows[index].id, path: item.path }))
      check()
      return { total, offset, copies }
    }, close() { try { source.close() } finally { db.close() } } }
  } catch (error) { try { source.close() } finally { db.close() }; throw error }
}
async function groupPage(filename, offset = 0, signal) {
  return prepareDuplicateRecords(filename, 'groups', signal, Math.max(0, offset))
}

async function findIndexedDuplicates(roots, { signal, context = { apps: [], exclusions: [] }, onProgress = () => {} } = {}) {
  const exclusions = Array.isArray(context.exclusions) ? prepareIgnoredExclusions(context.exclusions) : context.exclusions
  const appsPromise = context.appsPromise ? Promise.resolve(context.appsPromise) : Promise.resolve(context.apps || [])
  require('./file-storage-state').warmupStorageProbe()
  const index = unifiedRuntime(), filename = await index.analysisFile()
  const cacheDir = typeof index.derivedCacheDir === 'function' ? index.derivedCacheDir() : ''
  const hashCache = cacheDir ? require('./duplicate-hash-cache').openDuplicateHashCache(cacheDir) : null
  const releases = []
  let db, source, workerSession, checked = 0, hashFailures = 0, sharedFilesSkipped = 0, unreadable = 0, partial = false
  const excludedRoots = new Set()
  const check = () => { if (signal?.aborted) throw Error('重复文件检查已停止。') }
  try {
    const scopes = []
    for (const target of roots) {
      const snapshot = await require('./unified-runtime').waitForIndex(index, volumeRoot(target), signal)
      releases.push(index.retain(snapshot))
      scopes.push({ target, snapshot }); unreadable += snapshot.state.unreadable
      partial ||= snapshot.state.partial
      for (const excluded of snapshot.state.excludedRoots || []) excludedRoots.add(excluded)
    }
    workerSession = createDuplicateWorkerSession(filename, signal)
    const runWorkerStage = (stage, opts) => workerSession ? workerSession.run(stage, opts) : prepareDuplicateRecords(filename, stage, signal, opts?.offset || 0, opts?.scopes)
    const prepared = await runWorkerStage('collect-prepare', { scopes })
    checked = prepared.checked
    sharedFilesSkipped += prepared.sharedFilesSkipped || 0
    db = openAnalysis(filename, { readOnly: false }); source = sources(db, filename)
    const setHash = db.prepare('UPDATE refs SET grouping=?,payload=?,type=? WHERE id=?'), remove = db.prepare('DELETE FROM refs WHERE id=?')
    const nextSampleRows = db.prepare(`SELECT * FROM refs WHERE id>? AND bytes>=? ORDER BY id LIMIT ${SAMPLE_BATCH_SIZE}`)
    const verification = { candidates: prepared.candidates, sampledFiles: 0, sampleReadBytes: 0, prefilteredFiles: 0, fullHashFiles: 0, fullReadBytes: 0 }
    let cursor = 0, prechecked = 0, hashes = 0
    while (true) {
      check()
      const rows = nextSampleRows.all(cursor, SAMPLE_MIN_BYTES)
      if (!rows.length) break
      const rawFiles = source.rawFiles(rows)
      const batch = await readSnapshotHashesBatch(rawFiles, exclusions, { signal, sample: true, concurrency: SAMPLE_CONCURRENCY, hashCache })
      check()
      db.exec('BEGIN')
      for (let i = 0; i < rows.length; i++) {
        check()
        const row = rows[i], outcome = batch[i]
        cursor = row.id
        if (outcome.shared || outcome.result?.links > 1) { sharedFilesSkipped++; remove.run(row.id); continue }
        if (!outcome.ok) { hashFailures++; remove.run(row.id) }
        else if (outcome.result.fullHash) {
          verification.sampledFiles++
          setHash.run('sample:' + row.bytes + ':' + outcome.result.hash, outcome.result.fullHash, 'cached-full', row.id)
        } else { verification.sampledFiles++; verification.sampleReadBytes += outcome.result.readBytes; setHash.run('sample:' + row.bytes + ':' + outcome.result.hash, null, 'sampled', row.id) }
        if (++prechecked % 64 === 0) { onProgress({ checked, prechecked, phase: '正在快速排除不同内容' }); await new Promise(resolve => setImmediate(resolve)) }
      }
      db.exec('COMMIT')
    }
    if (prechecked > 0 && prechecked % 64 !== 0) onProgress({ checked, prechecked, phase: '正在快速排除不同内容' })
    verification.prefilteredFiles = (await runWorkerStage('prefilter')).removed
    const promoted = db.prepare("UPDATE refs SET grouping=payload,payload=NULL,type='duplicate' WHERE type='cached-full' AND payload IS NOT NULL").run().changes
    verification.fullHashFiles += promoted
    const resolvedApps = await appsPromise
    const resolvedContext = { apps: Array.isArray(resolvedApps) && !Object.isFrozen(resolvedApps) ? Object.freeze([...resolvedApps]) : resolvedApps, exclusions }
    // A snapshot table keeps paging stable: rows dropped after a failed hash no longer
    // shift the window, which used to skip one candidate per removed row.
    db.exec('DROP TABLE IF EXISTS candidates')
    db.exec("CREATE TEMP TABLE candidates AS SELECT rowid AS rid, bytes AS bytes FROM refs WHERE type<>'duplicate' ORDER BY bytes DESC, rowid")
    const nextHashRows = db.prepare('SELECT candidates.rowid AS cid, refs.* FROM candidates JOIN refs ON refs.rowid = candidates.rid WHERE candidates.rowid>? ORDER BY candidates.rowid LIMIT 512')
    let hashedBytes = 0, budgetReached = false, lastCid = 0
    while (!budgetReached) {
      check()
      const rows = nextHashRows.all(lastCid)
      if (!rows.length) break
      lastCid = rows[rows.length - 1].cid
      db.exec('BEGIN')
      for (let offset = 0; offset < rows.length;) {
        check()
        if (hashedBytes + rows[offset].bytes > MAX_FULL_HASH_BYTES) { budgetReached = true; break }
        const parallel = rows[offset].bytes <= PARALLEL_HASH_MAX_BYTES
        const maxChunk = parallel ? HASH_BATCH_SIZE : 16
        let end = offset + 1, planned = rows[offset].bytes
        while (end < rows.length && end - offset < maxChunk && (rows[end].bytes <= PARALLEL_HASH_MAX_BYTES) === parallel && hashedBytes + planned + rows[end].bytes <= MAX_FULL_HASH_BYTES) {
          planned += rows[end].bytes
          end++
        }
        const chunkRows = rows.slice(offset, end)
        offset = end
        const raw = source.rawFiles(chunkRows)
        const batch = await readSnapshotHashesBatch(raw, resolvedContext.exclusions, { signal, sample: false, concurrency: parallel ? HASH_CONCURRENCY : LARGE_HASH_CONCURRENCY, hashCache })
        check()
        for (let i = 0; i < chunkRows.length; i++) {
          check()
          const row = chunkRows[i], outcome = batch[i]
          cursor = row.id
          if (outcome.shared) { sharedFilesSkipped++; remove.run(row.id); continue }
          if (!outcome.ok) { hashFailures++; remove.run(row.id) }
          else {
            const result = outcome.result
            hashedBytes += result.readBytes
            verification.fullHashFiles++; verification.fullReadBytes += result.readBytes
            if (result.links > 1) { sharedFilesSkipped++; remove.run(row.id); continue }
            setHash.run(result.hash, null, 'duplicate', row.id)
          }
          if (++hashes % 64 === 0) { onProgress({ checked, hashes, hashedBytes, phase: '正在核对候选内容' }); await new Promise(resolve => setImmediate(resolve)) }
        }
        if (hashedBytes > MAX_FULL_HASH_BYTES) budgetReached = true
      }
      db.exec('COMMIT')
    }
    // Prune non-duplicate hashes before evaluating explainAdvancedFile + fileActionPolicy,
    // so we only classify surviving duplicate groups instead of every hashed candidate.
    db.exec("DELETE FROM refs WHERE type<>'duplicate' OR grouping IS NULL OR grouping IN(SELECT grouping FROM refs WHERE type='duplicate' GROUP BY grouping HAVING count(*)<2);")
    const setPayload = db.prepare('UPDATE refs SET payload=? WHERE id=?')
    const nextPolicyRows = db.prepare('SELECT * FROM refs WHERE id>? ORDER BY id LIMIT 512')
    let policyCursor = 0
    while (true) {
      check()
      const policyRows = nextPolicyRows.all(policyCursor)
      if (!policyRows.length) break
      const raw = source.rawFiles(policyRows)
      db.exec('BEGIN')
      for (let i = 0; i < policyRows.length; i++) {
        const row = policyRows[i], rawFile = raw[i]
        policyCursor = row.id
        try {
          const file = { ...rawFile, ...explainAdvancedFile(rawFile.path) }
          setPayload.run(fileActionPolicy(file, resolvedContext).canDelete ? '1' : '0', row.id)
        } catch { check(); hashFailures++; remove.run(row.id) }
      }
      db.exec('COMMIT')
    }
    verification.hashedBytes = hashedBytes
    if (budgetReached) verification.budgetBytes = MAX_FULL_HASH_BYTES
    check()
    await runWorkerStage('finish')
    const firstPage = await runWorkerStage('groups', { offset: 0 })
    source.close(); source = null; db.close(); db = null
    return { ...firstPage, paged: true, source: 'unified', scannedFiles: checked,
      partial: Boolean(partial || unreadable || hashFailures || budgetReached), excludedRoots: [...excludedRoots], hashFailures, unreadable, sharedFilesSkipped, budgetReached,
      verification,
      scopeLabel: index.scopeManaged ? roots.join('、') : '所选磁盘完整文件清单', resultLimited: false,
      sourceNote: '已全文核对一致；移入回收站后仍占空间。' + (roots.some(r => /^[a-z]:\\$/i.test(String(r || '').trim())) ? ' 整盘扫描默认跳过系统/程序目录和小于 512 KB 的小文件；指定文件夹时检查全部大小。' : '') + (budgetReached ? ' 本次仅核对了最大的约 48 GB 候选，更小的重复文件请再扫描一次。' : ''),
      loadPage: offset => groupPage(filename, offset), loadCopies: (id, offset) => copyPage(filename, id, offset), loadReportCopies: (id, offset) => reportCopyPage(filename, id, offset), openReportCopies: () => openReportCopies(filename),
      execute: (id, keepPath, trashItem, options) => executeIndexedGroup(filename, id, keepPath, trashItem, options),
      dispose: () => index.removeAnalysis(filename) }
  } catch (error) {
    source?.close(); try { db?.close() } catch {}
    await index.removeAnalysis(filename).catch(() => {}); throw error
  } finally { hashCache?.close(); workerSession?.close(); for (const release of releases) release() }
}

async function executeIndexedGroup(filename, id, keepPath, trashItem, { apps, exclusions = [], signal, retireAfterSuccess = false, deletePaths = null } = {}) {
  const selectedTargets = Array.isArray(deletePaths) ? new Set(deletePaths.filter(value => typeof value === 'string' && value.length > 0)) : null
  if (selectedTargets && (!selectedTargets.size || selectedTargets.has(keepPath))) throw Error('请选择除保留文件以外的副本。')
  const db = openAnalysis(filename, { readOnly: false }), source = sources(db, filename), hash = hashFor(id)
  const context = await require('./file-action-context').canonicalActionContext({ apps, exclusions })
  if (Array.isArray(context.exclusions)) context.exclusions = prepareIgnoredExclusions(context.exclusions)
  const isTarget = copyPath => selectedTargets ? selectedTargets.has(copyPath) : copyPath !== keepPath
  let keeper, count = 0, bytes = 0, failed = 0, checked = 0, targetCount = 0
  let recordFailure = false
  const results = []
  try {
    db.exec('PRAGMA temp_store=FILE; CREATE TEMP TABLE identities(k TEXT PRIMARY KEY); CREATE TEMP TABLE moved(id INTEGER PRIMARY KEY);')
    const identity = db.prepare('INSERT INTO identities VALUES(?)')
    const members = () => db.prepare('SELECT * FROM refs WHERE grouping=? ORDER BY id').iterate(hash)
    // Preserve the existing safety invariant: keeper and every targeted member are hashed before any move.
    for (const row of members()) {
      if (signal?.aborted) throw Error('副本处理已停止。')
      const copy = source.file(row)
      const targeted = isTarget(copy.path)
      if (targeted && !fileActionPolicy(copy, context).canDelete) throw Error('这组包含受保护的副本，未处理任何文件。')
      if (!selectedTargets || copy.path === keepPath || targeted) {
        const fresh = await hashFileSnapshot(copy, context.exclusions, { signal })
        if (fresh.hash !== hash || fresh.links > 1) throw Error('副本内容或路径已变化，未处理任何文件。')
        identity.run(fresh.fileIdentity.ino !== '0' ? fresh.fileIdentity.dev + ':' + fresh.fileIdentity.ino : copy.path.toLowerCase())
      }
      if (copy.path === keepPath) keeper = copy
      if (targeted) targetCount++
      checked++
    }
    if (!keeper || checked < 2 || targetCount < 1 || targetCount >= checked) throw Error('保留文件不属于这组副本。')
    if (selectedTargets && targetCount !== selectedTargets.size) throw Error('所选副本已变化，未处理任何文件。')
    try {
      for (const row of members()) {
        const copy = source.file(row)
        if (!isTarget(copy.path)) continue
        try {
          if (signal?.aborted) throw Error('副本处理已停止。')
          const keepState = await validateFileSnapshot(keeper, context.exclusions), fresh = await validateFileSnapshot(copy, context.exclusions)
          if (keepState.links > 1 || fresh.links > 1 || !fileActionPolicy(copy, context).canDelete) throw Error('文件或归属发生变化，已停止处理。')
          await trashItem(fresh.target, fresh.fileIdentity)
          count++; bytes += copy.bytes
          if (results.length < 50) results.push({ path: copy.path, status: 'trashed', bytes: copy.bytes })
          if (!retireAfterSuccess) {
            try { db.prepare('INSERT INTO moved VALUES(?)').run(row.id) }
            catch { recordFailure = true; break }
          }
        } catch (error) { failed++; results.push({ path: copy.path, status: 'failed', bytes: 0, message: error.message }); break }
      }
    } catch (error) { if (!count) throw error; recordFailure = true }
    // The desktop caller invalidates and disposes this entire result after a move.
    if (retireAfterSuccess && count && !recordFailure) {
      if (failed) failed = Math.max(failed, targetCount - count)
      return { count, bytes, failed, results, remainingCount: checked - count, resultsLimited: count > 50, totalResults: count + failed }
    }
    let remainingCount
    if (!recordFailure) {
      try {
        db.exec('DELETE FROM refs WHERE id IN(SELECT id FROM moved); DELETE FROM refs WHERE grouping IN(SELECT grouping FROM refs GROUP BY grouping HAVING count(*)<2);')
        remainingCount = db.prepare('SELECT count(*) AS n FROM refs WHERE grouping=?').get(hash).n
      } catch { recordFailure = true }
    }
    if (recordFailure) {
      failed = Math.max(failed, targetCount - count)
      return { count, bytes, failed, results, remainingCount: checked - count, resultsLimited: count > 50, totalResults: count + failed,
        status: 'partial', needsRescan: true, warning: '文件处理数量已按实际结果显示，但清理记录未能更新。请重新查找重复文件。' }
    }
    return { count, bytes, failed, results, remainingCount: remainingCount || (count ? 1 : 0), resultsLimited: count > 50, totalResults: count + failed }
  } finally { source.close(); db.close() }
}
module.exports = { findIndexedDuplicates, executeIndexedGroup, prepareDuplicateRecords, sources, copyRows, openReportCopies }
