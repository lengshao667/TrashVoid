const path = require('node:path')
const { indexReader, key } = require('./unified-index-store')
const { analysisWriter, openAnalysis } = require('./indexed-analysis-store')
const { unifiedRuntime } = require('./unified-runtime')
const { explainFile } = require('./file-explainer')
const { localReviewReason, isUserTempRule, tempCleanupRisk, isProtectedTempBinary } = require('./cleanup-semantic-guard')
const { isIgnored, createIgnoredMatcher, minimalIgnoredDirectories } = require('./file-operation-guard')
const { createExclusionMatcher } = require('./exclusion-manager')
const { wholeCacheRule } = require('./cache-directory-recycle')

const GENERIC_CACHE_STEM = /^(?:f_[0-9a-f]+|data_\d+|cache[-_.]?\d+|tmp[-_.]?\d+|temp[-_.]?\d+|[0-9a-f]{16,}|\d{6,})$/i

function explainFileCached(rule, file, cache) {
  if (!cache) return explainFile({ name: file.name, path: file.path, type: rule.type, parentWhat: rule.what, parentResult: rule.result })
  const ext = path.extname(file.name).toLowerCase()
  const stem = ext ? file.name.slice(0, -ext.length) : file.name
  if (!GENERIC_CACHE_STEM.test(stem)) {
    return explainFile({ name: file.name, path: file.path, type: rule.type, parentWhat: rule.what, parentResult: rule.result })
  }
  const dir = path.dirname(file.path).toLowerCase()
  const keyStr = `${dir}\0${ext}`
  let hit = cache.get(keyStr)
  if (hit === undefined) {
    hit = explainFile({ name: file.name, path: file.path, type: rule.type, parentWhat: rule.what, parentResult: rule.result })
    if (cache.size >= 4096) cache.clear()
    cache.set(keyStr, hit)
  }
  return hit
}

function cleanupItem(rule, file, id, listedRisk, adjustRisk, explainCache) {
  const explanation = explainFileCached(rule, file, explainCache)
  let risk = (adjustRisk || require('./scanner').adjustRiskForExplanation)(rule.ruleRisk || rule.risk, explanation)
  if (risk === 'safe' && (rule.softwareRunning || rule.servicesRunning)) risk = 'caution'
  risk = listedRisk || tempCleanupRisk({ ...rule, risk, path: file.path, explanationKind: explanation.kind, mtimeMs: file.mtimeMs })
  return { ...rule, id: String(id), name: file.name, path: file.path, root: file.path, ruleRoot: rule.root,
    ruleMinAgeHours: isUserTempRule(rule) && risk === 'caution' ? 0 : rule.ruleMinAgeHours,
    itemKind: 'file', type: 'cache', risk, bytes: file.bytes, mtimeMs: file.mtimeMs, mtimeNs: file.mtimeNs, ctimeNs: file.ctimeNs, fileIdentity: file.fileIdentity,
    fileCount: 1, folderCount: 0, sizeGb: file.bytes / 1024 ** 3, what: undefined, result: undefined,
    plainSummary: undefined, explanationKind: explanation.kind, explanationSource: explanation.source }
}

async function buildIndexedCleanupCore(filename, measurements, snapshot, signal, exclusions = [], onProgress = () => {}) {
  const writer = analysisWriter(filename, 'cleanup', { deferResultSizeIndex: true }), reader = indexReader(snapshot.filename)
  const rules = measurements.filter(rule => rule.cleanupCandidate && rule.risk !== 'forbidden')
  const statistics = [], truncations = []
  const excluded = createExclusionMatcher(exclusions)
  writer.scope(1, snapshot); writer.metadata('rules', rules)
  try {
    // Classify explicit ignored directories once from the same snapshot. Their
    // children were never inspected by ordinary discovery, so do not count them
    // as individually preserved files in the indexed path either.
    const ignoredDirectories = [], exclusionVersion = reader.dataVersion()
    for (let offset = 0; offset < exclusions.length; offset += 256) {
      if (signal?.aborted) throw Error('扫描已停止。')
      const candidates = exclusions.slice(offset, offset + 256).filter(exclusion => exclusion?.path && isIgnored(exclusion.path, [{ path: snapshot.root }]))
      const flags = reader.directoryFlags(candidates.map(exclusion => exclusion.path))
      for (let i = 0; i < candidates.length; i++) if (flags[i]) ignoredDirectories.push(candidates[i])
      if (offset + 256 < exclusions.length) await new Promise(resolve => setImmediate(resolve))
    }
    if (reader.dataVersion() !== exclusionVersion) throw Error('扫描记录已经变化，请重新扫描。')
    const { adjustRiskForExplanation, ruleAllowsFile } = require('./scanner')
    const hasExclusions = exclusions.length > 0
    for (let index = 0; index < rules.length; index++) {
      const rule = rules[index], stat = { ruleId: rule.ruleId, ruleLabel: rule.ruleLabel || rule.name, root: rule.root, scannedFiles: 0, matchedFiles: 0, matchedBytes: 0, eligibleFiles: 0, listedFiles: 0, omittedFiles: 0, tooNewFiles: 0, excludedByPattern: 0, preservedFiles: 0, ignoredFiles: 0, ignoredLocations: 0, unreadableCount: rule.unreadableCount || 0, softwareRunning: rule.softwareRunning, servicesRunning: rule.servicesRunning, ruleCompatibilityStatus: rule.ruleCompatibilityStatus,
        // Same wording as the rule itself, so a retained group can say what deleting it would do.
        ruleResult: rule.result || null, rulePlainSummary: rule.plainSummary || null, ruleRisk: rule.ruleRisk || rule.risk || null, ruleMinAgeHours: rule.ruleMinAgeHours ?? null }
      const rootIgnored = hasExclusions && excluded(rule.root)
      const ignored = minimalIgnoredDirectories(ignoredDirectories, rule.root), hasIgnored = ignored.length > 0, ignoredFile = hasIgnored ? createIgnoredMatcher(ignored) : null
      stat.ignoredLocations = rootIgnored ? 1 : ignored.length
      const userTemp = isUserTempRule(rule)
      const minAgeCutoff = !userTemp && rule.ruleMinAgeHours ? Date.now() - rule.ruleMinAgeHours * 3600000 : null
      const rootPrefix = rule.root.endsWith(path.sep) ? rule.root : rule.root + path.sep
      const explainCache = new Map()
      let visited = 0
      for (const file of rootIgnored ? [] : reader.files(rule.root, { folderFirst: key(rule.root) !== key(snapshot.root) })) {
        if (signal?.aborted) throw Error('扫描已停止。')
        // Still yield when most references belong to an ignored subtree.
        if (++visited === 256 || visited % 2048 === 0) { onProgress({ progress: 72 + Math.round(index / Math.max(1, rules.length) * 25), phase: '正在核对清理规则：' + (rule.ruleLabel || rule.name), cleanupItems: stat.eligibleFiles }); await new Promise(resolve => setImmediate(resolve)) }
        if (hasIgnored && ignoredFile(file.path)) continue
        stat.scannedFiles++
        if (hasExclusions && excluded(file.path)) { stat.preservedFiles++; stat.ignoredFiles++; continue }
        const rel = file.path.startsWith(rootPrefix) ? file.path.slice(rootPrefix.length) : path.relative(rule.root, file.path)
        if (!ruleAllowsFile(rule, file.name, rel)) { stat.excludedByPattern++; continue }
        if (minAgeCutoff !== null && file.mtimeMs > minAgeCutoff) { stat.tooNewFiles++; continue }
        stat.matchedFiles++; stat.matchedBytes += file.bytes
        const id = Number(file.id)
        const item = cleanupItem(rule, file, id, undefined, adjustRiskForExplanation, explainCache)
        if (!['safe', 'caution'].includes(item.risk) || localReviewReason(item) ||
            userTemp && await isProtectedTempBinary(item)) { stat.preservedFiles++; continue }
        writer.add(1, id, file.bytes, item.risk, index, index + ':' + item.risk)
        stat.eligibleFiles++; stat.listedFiles++
      }
      statistics.push(stat)
      if (stat.unreadableCount) truncations.push({ id: rule.id, ruleLabel: rule.ruleLabel || rule.name, ruleRoot: rule.root, reason: 'unreadable', unreadableCount: stat.unreadableCount })
    }
    writer.finish()
    if (signal?.aborted) throw Error('扫描已停止。')
    const db = openAnalysis(filename, { readOnly: false })
    try { db.exec('CREATE INDEX result_size ON refs(bytes,id)') } finally { db.close() }
    if (reader.dataVersion() !== exclusionVersion) throw Error('扫描记录已经变化，请重新扫描。')
    const summary = cleanupSummary(filename, rules)
    return { filename, rules, statistics, truncations, summary }
  } catch (error) { try { writer.close() } catch {}; throw error }
  finally { reader.close() }
}

async function buildIndexedCleanup(measurements, indexedFs, signal, exclusions = [], onProgress = () => {}) {
  const service = unifiedRuntime(), snapshot = indexedFs.snapshot, guard = indexReader(snapshot.filename)
  let filename, session, poll
  try {
    const version = guard.dataVersion()
    filename = await service.analysisFile()
    if (signal?.aborted) throw Error('扫描已停止。')
    const synthetic = signal && typeof signal.addEventListener !== 'function' ? new AbortController() : null
    if (synthetic) poll = setInterval(() => { if (signal.aborted) synthetic.abort() }, 20)
    const cleanupEnvironment = Object.fromEntries(['WINDIR', 'SystemRoot', 'LOCALAPPDATA'].map(name => [name, process.env[name]]))
    session = require('./file-read-session').createFileReadSession({ analysisFilename: filename, cleanupEnvironment,
      installedSoftware: require('./installed-software-index').installedSoftwareLocations(), storageRoots: require('./cloud-storage').storageRoots() },
    { signal: synthetic?.signal || signal, timeoutMs: 0, onProgress })
    const result = await session.request('analysis-build-cleanup', { measurements, snapshot, exclusions })
    if (signal?.aborted) throw Error('扫描已停止。')
    if (guard.dataVersion() !== version) throw Error('扫描记录已经变化，请重新扫描。')
    return result
  } catch (error) {
    if (session) { await session.dispose(); session = null }
    if (filename) await service.removeAnalysis(filename).catch(() => {})
    if (signal?.aborted) throw Error('扫描已停止。')
    throw error
  } finally { clearInterval(poll); if (session) await session.dispose(); guard.close() }
}

function setupSelection(db, selection = null) {
  db.exec('CREATE TEMP TABLE selected_groups(k TEXT PRIMARY KEY); CREATE TEMP TABLE included_ids(id INTEGER PRIMARY KEY); CREATE TEMP TABLE excluded_ids(id INTEGER PRIMARY KEY);')
  if (selection == null) db.exec("INSERT INTO selected_groups SELECT DISTINCT grouping FROM refs WHERE type='safe';")
  else {
    if (!Array.isArray(selection.groups) || !Array.isArray(selection.included) || !Array.isArray(selection.excluded)) throw Error('清理选择无效。')
    const group = db.prepare('INSERT OR IGNORE INTO selected_groups VALUES(?)'), include = db.prepare('INSERT OR IGNORE INTO included_ids VALUES(?)'), exclude = db.prepare('INSERT OR IGNORE INTO excluded_ids VALUES(?)')
    for (const value of selection.groups) { if (typeof value !== 'string' || !/^\d+:(safe|caution)$/.test(value)) throw Error('清理分组无效。'); group.run(value) }
    for (const [values, insert] of [[selection.included, include], [selection.excluded, exclude]]) for (const value of values) {
      if (!/^[1-9]\d*$/.test(String(value)) || !Number.isSafeInteger(Number(value))) throw Error('文件选择无效。')
      insert.run(Number(value))
    }
  }
  return "((r.grouping IN(SELECT k FROM selected_groups)) OR r.id IN(SELECT id FROM included_ids)) AND r.id NOT IN(SELECT id FROM excluded_ids)"
}
// Two segments are enough to tell sibling cache folders apart; when they still
// collide, fall back to the whole path.
function rootTail(root) {
  const parts = String(root || '').split(/[\\/]+/).filter(Boolean)
  const separator = String(root || '').includes('\\') ? '\\' : '/'
  const short = parts.slice(-2).join(separator)
  return short || String(root || '')
}

function cleanupSummary(filename, trustedRules, selection = null) {
  const db = openAnalysis(filename)
  try {
    const filter = setupSelection(db, selection)
    const all = db.prepare('SELECT grouping,type,count(*) AS count,sum(bytes) AS bytes FROM refs GROUP BY grouping,type').all()
    const chosen = new Map(db.prepare(`SELECT grouping,count(*) AS count,sum(bytes) AS bytes FROM refs r WHERE ${filter} GROUP BY grouping`).all().map(row => [row.grouping, row]))
    // Different rules can share a label (two temporary folders, two script cache
    // folders). Identical headings in one list make the user guess which one to
    // pick, so disambiguate by the last folder of the rule root only when the
    // bare label would repeat.
    const raw = all.map(row => { const rule = trustedRules[Number(row.grouping.split(':')[0])]; return { row, rule, label: rule.ruleLabel || rule.name } })
    const repeated = raw.reduce((map, entry) => map.set(entry.label, (map.get(entry.label) || 0) + 1), new Map())
    const groups = raw.map(({ row, rule, label }) => ({ key: row.grouping, root: rule.root, risk: row.type, ruleId: rule.ruleId || '', category: rule.ruleCategory || '', appName: rule.ruleTestedProduct || '', label: repeated.get(label) > 1 ? label + ' · ' + rootTail(rule.root) : label,
      count: row.count, bytes: row.bytes, selectedCount: chosen.get(row.grouping)?.count || 0, selectedBytes: chosen.get(row.grouping)?.bytes || 0 }))
    return { groups, total: groups.reduce((n, row) => n + row.selectedCount, 0), bytes: groups.reduce((n, row) => n + row.selectedBytes, 0), cautionCount: groups.filter(row => row.risk === 'caution').reduce((n, row) => n + row.selectedCount, 0) }
  } finally { db.close() }
}
function planSource(db, filename) {
  const source = db.prepare('SELECT * FROM scopes WHERE id=1').get()
  if (!source || path.dirname(source.filename) !== path.dirname(filename) || !/^snapshot-[a-f0-9-]{36}\.sqlite$/.test(path.basename(source.filename))) throw Error('清理清单已失效。')
  return indexReader(source.filename)
}
function cleanupItems(refs, reader, rules) {
  const ids = [...new Set(refs.map(ref => ref.file))]
  const files = new Map()
  for (let index = 0; index < ids.length; index += 256) {
    for (const [id, file] of reader.filesByIds(ids.slice(index, index + 256))) files.set(id, file)
  }
  return refs.map(ref => {
    const file = files.get(ref.file)
    if (!file) throw Error('清理清单中的文件已经变化，已停止后续处理。')
    const rule = rules[Number(ref.payload)]
    return cleanupItem(rule, file, ref.id, isUserTempRule(rule) ? ref.type : undefined)
  })
}
function cleanupItemForPath(filename, rules, target) {
  const db = openAnalysis(filename), reader = planSource(db, filename)
  try {
    const file = reader.file(target)
    const ref = file && db.prepare('SELECT * FROM refs WHERE file=? LIMIT 1').get(file.id)
    return ref ? cleanupItems([ref], reader, rules)[0] : null
  } finally { reader.close(); db.close() }
}
function cleanupPage(filename, rules, group, offset = 0, selection = null, selectedOnly = true) {
  const db = openAnalysis(filename), reader = planSource(db, filename)
  try {
    const filter = setupSelection(db, selection), where = 'r.grouping=?' + (selectedOnly ? ' AND ' + filter : '')
    const total = db.prepare(`SELECT count(*) AS n FROM refs r WHERE ${where}`).get(group).n
    const refs = db.prepare(`SELECT r.*,CASE WHEN ${filter} THEN 1 ELSE 0 END AS selected FROM refs r WHERE ${where} ORDER BY r.bytes DESC,r.id LIMIT 40 OFFSET ?`).all(group, Math.max(0, offset))
    return { total, items: cleanupItems(refs, reader, rules).map((item, index) => ({ ...item, bucket: refs[index].grouping, selected: refs[index].selected === 1 })) }
  } finally { reader.close(); db.close() }
}

// Resolve the current selection to concrete paths so ignoring a multi-file
// selection can be written once instead of per row.
async function selectionPaths(filename, selection = null) {
  const db = openAnalysis(filename), reader = planSource(db, filename)
  try {
    const filter = setupSelection(db, selection)
    const version = reader.dataVersion(), targets = [], batch = []
    const rows = db.prepare(`SELECT r.id, r.file, r.grouping FROM refs r WHERE ${filter} ORDER BY r.id`).iterate()
    const append = () => {
      const paths = reader.pathsByIds(batch.map(ref => ref.file))
      for (const ref of batch) {
        const target = paths.get(ref.file)
        if (!target) throw Error('清理清单中的文件已经变化，请重新扫描。')
        targets.push({ id: String(ref.id), path: target, group: ref.grouping })
      }
      batch.length = 0
    }
    for (const ref of rows) {
      batch.push(ref)
      if (batch.length === 256) { append(); await new Promise(resolve => setImmediate(resolve)) }
    }
    if (batch.length) append()
    if (reader.dataVersion() !== version) throw Error('清理清单中的文件已经变化，请重新扫描。')
    return targets
  } finally { reader.close(); db.close() }
}

async function executeCleanupPlan(filename, rules, selection, allowCaution, options = {}) {
  const { clean, onProgress = () => {}, onStageProgress = null, deleteMode = 'recycle', recycleDirectories, recycleCacheGroups, shouldContinue = () => true } = options
  const direct = deleteMode === 'direct'
  const db = openAnalysis(filename, { readOnly: false }), reader = planSource(db, filename)
  let count = 0, bytes = 0, failed = 0, completed = 0, total = 0, saved = 0
  let unsavedResults = [], warning = '', cancelled = false
  const skipped = []
  const firstResults = []
  try {
    const filter = setupSelection(db, selection)
    total = db.prepare(`SELECT count(*) AS n FROM refs r WHERE ${filter}`).get().n
    db.exec('CREATE TABLE IF NOT EXISTS results(id INTEGER PRIMARY KEY,payload TEXT NOT NULL); DELETE FROM results;')
    const save = db.prepare('INSERT INTO results(payload) VALUES(?)')
    const directories = !direct && recycleDirectories && allowCaution
      ? await recycleDirectories(await selectionPaths(filename, selection))
      : []
    const recordDirectory = directory => {
      count += directory.count; completed += directory.count; bytes += directory.bytes
      onProgress({ completed, total, name: path.basename(directory.path), status: 'trashed', count: directory.count, bytes: directory.bytes })
    }
    directories.forEach(recordDirectory)

    const cacheRuleIndexes = !direct && recycleCacheGroups
      ? rules.flatMap((rule, index) => wholeCacheRule(rule) ? [String(index)] : []) : []
    if (cacheRuleIndexes.length) {
      const values = cacheRuleIndexes.map(() => '?').join(',')
      const eligible = db.prepare(`SELECT r.payload FROM refs r WHERE r.payload IN (${values}) AND ${filter}
        GROUP BY r.payload HAVING count(*) >= 32`).all(...cacheRuleIndexes)
      const page = db.prepare(`SELECT r.* FROM refs r WHERE r.id>? AND r.payload=? AND ${filter} ORDER BY r.id LIMIT 256`)
      for (const { payload } of eligible) {
        const selected = []
        let last = 0
        while (shouldContinue()) {
          const rows = page.all(last, payload)
          if (!rows.length) break
          selected.push(...cleanupItems(rows, reader, rules))
          last = rows.at(-1).id
          await new Promise(resolve => setImmediate(resolve))
        }
        if (!shouldContinue()) break
        for (const directory of await recycleCacheGroups(selected)) {
          directories.push(directory)
          recordDirectory(directory)
        }
      }
    }
    const movedDirectoryPrefixes = directories.map(directory => path.resolve(directory.path).toLowerCase() + path.sep)
    const chunkLimit = Number.isInteger(options.batchSize) && options.batchSize > 0 ? Math.min(4000, options.batchSize) : 200
    let cursor = 0
    while (true) {
      const refs = db.prepare(`SELECT r.* FROM refs r WHERE r.id>? AND ${filter} ORDER BY r.id LIMIT ?`).all(cursor, chunkLimit)
      if (!refs.length) break
      cursor = refs.at(-1).id
      const items = cleanupItems(refs, reader, rules)
        .filter(item => !movedDirectoryPrefixes.some(prefix => path.resolve(item.path).toLowerCase().startsWith(prefix)))
      if (!items.length) continue
      const scalePercent = raw => raw == null || total <= 0 ? undefined
        : Math.min(100, Math.round(((completed + items.length * (Number(raw) / 100)) / total) * 100))
      const result = await clean(items, {
        allowCaution,
        onProgress: row => onProgress({ ...row, completed: completed + row.completed, total, ...(row.percent != null ? { percent: scalePercent(row.percent) } : {}) }),
        onStageProgress: onStageProgress ? stage => onStageProgress({
          ...stage,
          completed: completed + (stage.completed || 0),
          total,
          ...(stage.percent != null ? { percent: scalePercent(stage.percent) } : {})
        }) : undefined
      })
      // OS moves already happened. Never hide their real counts if result storage fails.
      count += result.count || 0; bytes += result.bytes || 0; failed += result.failed || 0; completed += result.results.length
      if (Array.isArray(result.skipped)) skipped.push(...result.skipped)
      // Windows owns recovery records. Keep only skipped/failed rows here.
      unsavedResults = result.results.filter(row => row.status !== 'trashed' && row.status !== 'deleted')
      firstResults.push(...unsavedResults.slice(0, 50 - firstResults.length))
      if (unsavedResults.length) {
        db.exec('BEGIN')
        for (const row of unsavedResults) save.run(JSON.stringify(row))
        db.exec('COMMIT')
      }
      saved += unsavedResults.length; unsavedResults = []
      if (result.status === 'cancelled') { cancelled = true; break }
      await new Promise(resolve => setImmediate(resolve))
    }
  } catch (error) {
    try { db.exec('ROLLBACK') } catch {}
    if (!completed) { reader.close(); db.close(); throw error }
    warning = '处理已停止。' + error.message + ' 已完成的数量按实际处理记录显示，未继续处理的文件仍保留。' + (direct ? '已永久删除的文件不能恢复。' : '已移入回收站的文件可以在系统回收站查看。')
  }
  try {
    let stored
    try { stored = cleanupResultPage(filename, 0).items }
    catch { stored = firstResults; warning ||= '文件处理已经结束，但完整结果清单未能读取。显示的数量是实际已处理的数量。' + (direct ? '永久删除的文件不能恢复。' : '需要恢复时请到系统回收站查看。') }
    return { count, bytes, failed: failed + (cancelled ? 0 : Math.max(0, total - completed)), results: warning ? [...stored, ...unsavedResults].slice(0, 50) : stored,
      totalResults: warning ? Math.min(50, saved + unsavedResults.length) : saved, status: cancelled ? 'cancelled' : warning ? 'partial' : 'done', warning, skipped, persistenceFailed: Boolean(warning), unsavedResults }
  } finally { reader.close(); db.close() }
}
function cleanupResultPage(filename, offset = 0) {
  const db = openAnalysis(filename)
  try {
    const total = db.prepare('SELECT count(*) AS n FROM results').get().n
    return { total, items: db.prepare('SELECT payload FROM results ORDER BY id LIMIT 50 OFFSET ?').all(Math.max(0, offset)).map(row => JSON.parse(row.payload)) }
  } finally { db.close() }
}
module.exports = { buildIndexedCleanup, buildIndexedCleanupCore, rootTail, cleanupSummary, cleanupPage, cleanupItemForPath, selectionPaths, executeCleanupPlan, cleanupResultPage }
