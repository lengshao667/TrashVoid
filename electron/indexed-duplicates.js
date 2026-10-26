const path = require('node:path')
const { indexReader } = require('./unified-index-store')
const { analysisWriter, openAnalysis } = require('./indexed-analysis-store')
const { unifiedRuntime, volumeRoot } = require('./unified-runtime')
const { hashFileSnapshot, sampleFileSnapshot, validateFileSnapshot } = require('./file-operation-guard')
const { explainAdvancedFile } = require('./advanced-tools')
const { fileActionPolicy } = require('./file-action-policy')
const SAMPLE_MIN_BYTES = 256 * 1024

function sources(db, filename) {
  const readers = new Map()
  function file(row) {
    if (!readers.has(row.scope)) {
      const source = db.prepare('SELECT * FROM scopes WHERE id=?').get(row.scope)
      if (!source || path.dirname(source.filename) !== path.dirname(filename) || !/^snapshot-[a-f0-9-]{36}\.sqlite$/.test(path.basename(source.filename))) throw Error('重复文件清单已失效。')
      readers.set(row.scope, indexReader(source.filename))
    }
    const item = readers.get(row.scope).fileById(row.file)
    if (!item) throw Error('文件清单已变化，请重新查找。')
    return { ...item, ...explainAdvancedFile(item.path) }
  }
  return { file, close: () => { for (const reader of readers.values()) reader.close() } }
}
function hashFor(id) {
  if (!/^duplicate-[a-f0-9]{64}$/.test(id || '')) throw Error('重复文件组无效。')
  return id.slice(10)
}
function copyPage(filename, id, offset = 0) {
  const db = openAnalysis(filename), source = sources(db, filename), hash = hashFor(id)
  try {
    const total = db.prepare('SELECT count(*) AS n FROM refs WHERE grouping=?').get(hash).n
    const rows = db.prepare('SELECT * FROM refs WHERE grouping=? ORDER BY id LIMIT 50 OFFSET ?').all(hash, Math.max(0, offset))
    return { total, offset, copies: rows.map(row => ({ ...source.file(row), id: 'copy-' + row.id, canDelete: row.payload === '1' })) }
  } finally { source.close(); db.close() }
}
function groupPage(filename, offset = 0) {
  const db = openAnalysis(filename)
  try {
    const total = db.prepare('SELECT count(*) AS n FROM (SELECT grouping FROM refs GROUP BY grouping)').get().n
    const rows = db.prepare('SELECT grouping AS hash,count(*) AS n,max(bytes) AS bytes,min(CAST(payload AS INTEGER)) AS deletable FROM refs GROUP BY grouping ORDER BY (count(*)-1)*max(bytes) DESC,grouping LIMIT 50 OFFSET ?').all(Math.max(0, offset))
    const groups = rows.map(row => {
      const id = 'duplicate-' + row.hash, copies = copyPage(filename, id).copies
      return { id, hash: row.hash, name: copies[0]?.name || '重复文件', bytes: row.bytes, count: row.n, reclaimableBytes: row.bytes * (row.n - 1),
        sizeGb: row.bytes / 1024 ** 3, reclaimableGb: row.bytes * (row.n - 1) / 1024 ** 3,
        copies, files: copies.map(copy => copy.path), copiesTotal: row.n, globalCanDelete: row.deletable === 1,
        plainSummary: '这些文件内容完全相同。先选择保留的一份，确认后其余副本移入回收站。' }
    })
    return { groups, total, offset }
  } finally { db.close() }
}

async function findIndexedDuplicates(roots, { signal, context = { apps: [], exclusions: [] }, onProgress = () => {} } = {}) {
  const index = unifiedRuntime(), filename = await index.analysisFile(), writer = analysisWriter(filename, 'duplicates')
  const releases = []
  let finished = false, db, source, checked = 0, hashFailures = 0, sharedFilesSkipped = 0, unreadable = 0, partial = false
  const excludedRoots = new Set()
  const check = () => { if (signal?.aborted) throw Error('重复文件检查已停止。') }
  try {
    let scopeId = 0
    for (const target of roots) {
      const snapshot = await require('./unified-runtime').waitForIndex(index, volumeRoot(target), signal), reader = indexReader(snapshot.filename)
      releases.push(index.retain(snapshot))
      writer.scope(++scopeId, snapshot); unreadable += snapshot.state.unreadable
      partial ||= snapshot.state.partial
      for (const excluded of snapshot.state.excludedRoots || []) excludedRoots.add(excluded)
      try {
        for (const row of reader.references(target)) {
          check(); writer.add(scopeId, row.id, row.bytes, 'candidate'); checked++
          if (checked % 512 === 0) await new Promise(resolve => setImmediate(resolve))
        }
      } finally { reader.close() }
    }
    writer.finish(); finished = true
    db = openAnalysis(filename, { readOnly: false }); source = sources(db, filename)
    db.exec(`PRAGMA temp_store=FILE; PRAGMA cache_size=-4096;
      DELETE FROM refs WHERE bytes=0 OR bytes IN(SELECT bytes FROM refs GROUP BY bytes HAVING count(*)<2);
      CREATE INDEX ref_hash ON refs(grouping,id);`)
    const setHash = db.prepare('UPDATE refs SET grouping=?,payload=?,type=? WHERE id=?'), remove = db.prepare('DELETE FROM refs WHERE id=?')
    const verification = { candidates: db.prepare('SELECT count(*) AS n FROM refs').get().n, sampledFiles: 0, sampleReadBytes: 0, prefilteredFiles: 0, fullHashFiles: 0, fullReadBytes: 0 }
    db.prepare("UPDATE refs SET grouping='size:'||bytes WHERE bytes<?").run(SAMPLE_MIN_BYTES)
    let cursor = 0, prechecked = 0, hashes = 0
    while (true) {
      check()
      const rows = db.prepare('SELECT * FROM refs WHERE id>? AND bytes>=? ORDER BY id LIMIT 200').all(cursor, SAMPLE_MIN_BYTES)
      if (!rows.length) break
      db.exec('BEGIN')
      for (const row of rows) {
        cursor = row.id; check()
        const file = source.file(row)
        if (file.links > 1) { sharedFilesSkipped++; remove.run(row.id); continue }
        try {
          const result = await sampleFileSnapshot(file, context.exclusions, { signal })
          if (result.links > 1) { sharedFilesSkipped++; remove.run(row.id); continue }
          verification.sampledFiles++; verification.sampleReadBytes += result.readBytes
          setHash.run('sample:' + row.bytes + ':' + result.hash, null, 'sampled', row.id)
        } catch (error) { check(); hashFailures++; remove.run(row.id) }
        if (++prechecked % 64 === 0) { onProgress({ checked, prechecked, phase: '正在快速排除不同内容' }); await new Promise(resolve => setImmediate(resolve)) }
      }
      db.exec('COMMIT')
    }
    const beforeFilter = db.prepare('SELECT count(*) AS n FROM refs').get().n
    db.exec('DELETE FROM refs WHERE grouping IN(SELECT grouping FROM refs GROUP BY grouping HAVING count(*)<2);')
    verification.prefilteredFiles = beforeFilter - db.prepare('SELECT count(*) AS n FROM refs').get().n
    cursor = 0
    while (true) {
      check()
      const rows = db.prepare('SELECT * FROM refs WHERE id>? ORDER BY id LIMIT 200').all(cursor)
      if (!rows.length) break
      db.exec('BEGIN')
      for (const row of rows) {
        cursor = row.id; check()
        const file = source.file(row)
        if (file.links > 1) { sharedFilesSkipped++; remove.run(row.id); continue }
        try {
          const result = await hashFileSnapshot(file, context.exclusions, { signal })
          verification.fullHashFiles++; verification.fullReadBytes += result.readBytes
          if (result.links > 1) { sharedFilesSkipped++; remove.run(row.id); continue }
          setHash.run(result.hash, fileActionPolicy(file, context).canDelete ? '1' : '0', 'duplicate', row.id)
        } catch (error) { check(); hashFailures++; remove.run(row.id) }
        if (++hashes % 64 === 0) { onProgress({ checked, hashes, phase: '正在核对候选内容' }); await new Promise(resolve => setImmediate(resolve)) }
      }
      db.exec('COMMIT')
    }
    check()
    db.exec("DELETE FROM refs WHERE type<>'duplicate' OR grouping IS NULL OR grouping IN(SELECT grouping FROM refs GROUP BY grouping HAVING count(*)<2); VACUUM;")
    source.close(); source = null; db.close(); db = null
    return { ...groupPage(filename), paged: true, source: 'unified', scannedFiles: checked,
      partial: Boolean(partial || unreadable || hashFailures), excludedRoots: [...excludedRoots], hashFailures, unreadable, sharedFilesSkipped,
      verification,
      scopeLabel: index.scopeManaged ? roots.join('、') : '所选磁盘完整文件清单', resultLimited: false,
      sourceNote: '使用统一完整清单，先快速排除不同内容，再完整核对仍可能相同的文件。只展示全文核对一致的副本，所有结果均可翻页查看。移入回收站后仍占空间。',
      loadPage: offset => groupPage(filename, offset), loadCopies: (id, offset) => copyPage(filename, id, offset),
      execute: (id, keepPath, trashItem, options) => executeIndexedGroup(filename, id, keepPath, trashItem, options),
      dispose: () => index.removeAnalysis(filename) }
  } catch (error) {
    source?.close(); try { db?.close() } catch {}
    if (!finished) { try { writer.close() } catch {} }
    await index.removeAnalysis(filename).catch(() => {}); throw error
  } finally { for (const release of releases) release() }
}

async function executeIndexedGroup(filename, id, keepPath, trashItem, { apps, exclusions = [], signal } = {}) {
  const db = openAnalysis(filename, { readOnly: false }), source = sources(db, filename), hash = hashFor(id)
  const context = await require('./file-action-context').canonicalActionContext({ apps, exclusions })
  let keeper, count = 0, bytes = 0, failed = 0, checked = 0
  const results = []
  try {
    db.exec('PRAGMA temp_store=FILE; CREATE TEMP TABLE identities(k TEXT PRIMARY KEY); CREATE TEMP TABLE moved(id INTEGER PRIMARY KEY);')
    const identity = db.prepare('INSERT INTO identities VALUES(?)')
    const members = () => db.prepare('SELECT * FROM refs WHERE grouping=? ORDER BY id').iterate(hash)
    // Preserve the existing safety invariant: every member is hashed before any move.
    for (const row of members()) {
      if (signal?.aborted) throw Error('副本处理已停止。')
      const copy = source.file(row)
      if (copy.path !== keepPath && !fileActionPolicy(copy, context).canDelete) throw Error('这组包含受保护的副本，未处理任何文件。')
      const fresh = await hashFileSnapshot(copy, context.exclusions, { signal })
      if (fresh.hash !== hash || fresh.links > 1) throw Error('副本内容或路径已变化，未处理任何文件。')
      identity.run(fresh.fileIdentity.ino !== '0' ? fresh.fileIdentity.dev + ':' + fresh.fileIdentity.ino : copy.path.toLowerCase())
      if (copy.path === keepPath) keeper = copy
      checked++
    }
    if (!keeper || checked < 2) throw Error('保留文件不属于这组副本。')
    for (const row of members()) {
      const copy = source.file(row)
      if (copy.path === keepPath) continue
      try {
        if (signal?.aborted) throw Error('副本处理已停止。')
        const keepState = await validateFileSnapshot(keeper, context.exclusions), fresh = await validateFileSnapshot(copy, context.exclusions)
        if (keepState.links > 1 || fresh.links > 1 || !fileActionPolicy(copy, context).canDelete) throw Error('文件或归属发生变化，已停止处理。')
        await trashItem(fresh.target); db.prepare('INSERT INTO moved VALUES(?)').run(row.id); count++; bytes += copy.bytes
        if (results.length < 50) results.push({ path: copy.path, status: 'trashed', bytes: copy.bytes })
      } catch (error) { failed++; results.push({ path: copy.path, status: 'failed', bytes: 0, message: error.message }); break }
    }
    db.exec('DELETE FROM refs WHERE id IN(SELECT id FROM moved); DELETE FROM refs WHERE grouping IN(SELECT grouping FROM refs GROUP BY grouping HAVING count(*)<2);')
    const remainingCount = db.prepare('SELECT count(*) AS n FROM refs WHERE grouping=?').get(hash).n
    return { count, bytes, failed, results, remainingCount: remainingCount || (count ? 1 : 0), resultsLimited: count > 50, totalResults: count + failed }
  } finally { source.close(); db.close() }
}
module.exports = { findIndexedDuplicates, executeIndexedGroup }
