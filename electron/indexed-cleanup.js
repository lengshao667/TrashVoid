const path = require('node:path')
const { indexReader } = require('./unified-index-store')
const { analysisWriter, openAnalysis } = require('./indexed-analysis-store')
const { unifiedRuntime } = require('./unified-runtime')
const { explainFile } = require('./file-explainer')
const { localReviewReason } = require('./cleanup-semantic-guard')
const { isIgnored } = require('./file-operation-guard')

function cleanupItem(rule, file, id) {
  const explanation = explainFile({ name: file.name, path: file.path, type: rule.type, parentWhat: rule.what, parentResult: rule.result })
  let risk = require('./scanner').adjustRiskForExplanation(rule.ruleRisk || rule.risk, explanation)
  if (risk === 'safe' && (rule.softwareRunning || rule.servicesRunning)) risk = 'caution'
  return { ...rule, id: String(id), name: file.name, path: file.path, root: file.path, ruleRoot: rule.root,
    itemKind: 'file', type: 'cache', risk, bytes: file.bytes, mtimeMs: file.mtimeMs, mtimeNs: file.mtimeNs, ctimeNs: file.ctimeNs, fileIdentity: file.fileIdentity,
    fileCount: 1, folderCount: 0, sizeGb: file.bytes / 1024 ** 3, what: undefined, result: undefined,
    plainSummary: undefined, explanationKind: explanation.kind, explanationSource: explanation.source }
}

async function buildIndexedCleanup(measurements, indexedFs, signal, exclusions = [], onProgress = () => {}) {
  const service = unifiedRuntime(), filename = await service.analysisFile(), snapshot = indexedFs.snapshot
  const writer = analysisWriter(filename, 'cleanup'), reader = indexReader(snapshot.filename)
  const rules = measurements.filter(rule => rule.cleanupCandidate && rule.risk !== 'forbidden')
  const statistics = [], truncations = []
  writer.scope(1, snapshot); writer.metadata('rules', rules)
  try {
    // Classify explicit ignored directories once from the same snapshot. Their
    // children were never inspected by ordinary discovery, so do not count them
    // as individually preserved files in the indexed path either.
    const ignoredDirectories = []
    for (const exclusion of exclusions) {
      if (!exclusion?.path || !isIgnored(exclusion.path, [{ path: snapshot.root }])) continue
      try { if (reader.stat(exclusion.path).isDirectory()) ignoredDirectories.push(exclusion) }
      catch (error) { if (error.code !== 'ENOENT') throw error }
    }
    for (let index = 0; index < rules.length; index++) {
      const rule = rules[index], stat = { ruleId: rule.ruleId, ruleLabel: rule.ruleLabel || rule.name, root: rule.root, scannedFiles: 0, matchedFiles: 0, matchedBytes: 0, eligibleFiles: 0, listedFiles: 0, omittedFiles: 0, tooNewFiles: 0, excludedByPattern: 0, preservedFiles: 0, ignoredFiles: 0, ignoredLocations: 0, unreadableCount: rule.unreadableCount || 0, softwareRunning: rule.softwareRunning, servicesRunning: rule.servicesRunning, ruleCompatibilityStatus: rule.ruleCompatibilityStatus,
        // Same wording as the rule itself, so a retained group can say what deleting it would do.
        ruleResult: rule.result || null, rulePlainSummary: rule.plainSummary || null, ruleRisk: rule.ruleRisk || rule.risk || null, ruleMinAgeHours: rule.ruleMinAgeHours ?? null }
      const rootIgnored = isIgnored(rule.root, exclusions)
      const ignored = ignoredDirectories.filter((entry, i, all) => isIgnored(entry.path, [{ path: rule.root }])
        && !all.some((parent, j) => j !== i && isIgnored(entry.path, [parent]) && (!isIgnored(parent.path, [entry]) || j < i)))
      stat.ignoredLocations = rootIgnored ? 1 : ignored.length
      let visited = 0
      for (const ref of rootIgnored ? [] : reader.references(rule.root)) {
        if (signal?.aborted) throw Error('扫描已停止。')
        // Still yield when most references belong to an ignored subtree.
        if (++visited % 256 === 0) { onProgress({ progress: 72 + Math.round(index / Math.max(1, rules.length) * 25), phase: '正在核对清理规则：' + (rule.ruleLabel || rule.name), cleanupItems: stat.eligibleFiles }); await new Promise(resolve => setImmediate(resolve)) }
        const file = reader.fileById(ref.id)
        if (isIgnored(file.path, ignored)) continue
        stat.scannedFiles++
        if (isIgnored(file.path, exclusions)) { stat.preservedFiles++; stat.ignoredFiles++; continue }
        if (!require('./scanner').ruleAllowsFile(rule, file.name, path.relative(rule.root, file.path))) { stat.excludedByPattern++; continue }
        if (rule.ruleMinAgeHours && Date.now() - file.mtimeMs < rule.ruleMinAgeHours * 3600000) { stat.tooNewFiles++; continue }
        stat.matchedFiles++; stat.matchedBytes += file.bytes
        const item = cleanupItem(rule, file, ref.id)
        if (!['safe', 'caution'].includes(item.risk) || localReviewReason(item)) { stat.preservedFiles++; continue }
        writer.add(1, ref.id, file.bytes, item.risk, index, index + ':' + item.risk)
        stat.eligibleFiles++; stat.listedFiles++
      }
      statistics.push(stat)
      if (stat.unreadableCount) truncations.push({ id: rule.id, ruleLabel: rule.ruleLabel || rule.name, ruleRoot: rule.root, reason: 'unreadable', unreadableCount: stat.unreadableCount })
    }
    writer.finish()
    const summary = cleanupSummary(filename, rules)
    return { filename, rules, statistics, truncations, summary }
  } catch (error) { try { writer.close() } catch {}; await service.removeAnalysis(filename).catch(() => {}); throw error }
  finally { reader.close() }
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
function cleanupSummary(filename, trustedRules, selection = null) {
  const db = openAnalysis(filename)
  try {
    const filter = setupSelection(db, selection)
    const all = db.prepare('SELECT grouping,type,count(*) AS count,sum(bytes) AS bytes FROM refs GROUP BY grouping,type').all()
    const chosen = new Map(db.prepare(`SELECT grouping,count(*) AS count,sum(bytes) AS bytes FROM refs r WHERE ${filter} GROUP BY grouping`).all().map(row => [row.grouping, row]))
    const groups = all.map(row => ({ key: row.grouping, risk: row.type, label: trustedRules[Number(row.grouping.split(':')[0])].ruleLabel || trustedRules[Number(row.grouping.split(':')[0])].name,
      count: row.count, bytes: row.bytes, selectedCount: chosen.get(row.grouping)?.count || 0, selectedBytes: chosen.get(row.grouping)?.bytes || 0 }))
    return { groups, total: groups.reduce((n, row) => n + row.selectedCount, 0), bytes: groups.reduce((n, row) => n + row.selectedBytes, 0), cautionCount: groups.filter(row => row.risk === 'caution').reduce((n, row) => n + row.selectedCount, 0) }
  } finally { db.close() }
}
function planSource(db, filename) {
  const source = db.prepare('SELECT * FROM scopes WHERE id=1').get()
  if (!source || path.dirname(source.filename) !== path.dirname(filename) || !/^snapshot-[a-f0-9-]{36}\.sqlite$/.test(path.basename(source.filename))) throw Error('清理清单已失效。')
  return indexReader(source.filename)
}
function cleanupPage(filename, rules, group, offset = 0, selection = null, selectedOnly = true) {
  const db = openAnalysis(filename), reader = planSource(db, filename)
  try {
    const filter = setupSelection(db, selection), where = 'r.grouping=?' + (selectedOnly ? ' AND ' + filter : '')
    const total = db.prepare(`SELECT count(*) AS n FROM refs r WHERE ${where}`).get(group).n
    const refs = db.prepare(`SELECT r.*,CASE WHEN ${filter} THEN 1 ELSE 0 END AS selected FROM refs r WHERE ${where} ORDER BY r.bytes DESC,r.id LIMIT 40 OFFSET ?`).all(group, Math.max(0, offset))
    return { total, items: refs.map(ref => ({ ...cleanupItem(rules[Number(ref.payload)], reader.fileById(ref.file), ref.id), bucket: ref.grouping, selected: ref.selected === 1 })) }
  } finally { reader.close(); db.close() }
}

async function executeCleanupPlan(filename, rules, selection, allowCaution, { clean, onProgress = () => {} }) {
  const db = openAnalysis(filename, { readOnly: false }), reader = planSource(db, filename)
  let count = 0, bytes = 0, failed = 0, completed = 0, total = 0, saved = 0
  let unsavedResults = [], warning = '', cancelled = false
  const firstResults = []
  try {
    const filter = setupSelection(db, selection)
    total = db.prepare(`SELECT count(*) AS n FROM refs r WHERE ${filter}`).get().n
    db.exec('CREATE TABLE IF NOT EXISTS results(id INTEGER PRIMARY KEY,payload TEXT NOT NULL); DELETE FROM results;')
    const save = db.prepare('INSERT INTO results(payload) VALUES(?)')
    let cursor = 0
    while (true) {
      const refs = db.prepare(`SELECT r.* FROM refs r WHERE r.id>? AND ${filter} ORDER BY r.id LIMIT 200`).all(cursor)
      if (!refs.length) break
      cursor = refs.at(-1).id
      const items = refs.map(ref => {
        const file = reader.fileById(ref.file)
        if (!file) throw Error('清理清单中的文件已经变化，已停止后续处理。')
        return cleanupItem(rules[Number(ref.payload)], file, ref.id)
      })
      const result = await clean(items, { allowCaution, onProgress: row => onProgress({ ...row, completed: completed + row.completed, total }) })
      // OS moves already happened. Never hide their real counts if result storage fails.
      count += result.count || 0; bytes += result.bytes || 0; failed += result.failed || 0; completed += result.results.length
      unsavedResults = result.results
      firstResults.push(...result.results.slice(0, 50 - firstResults.length))
      db.exec('BEGIN')
      for (const row of result.results) save.run(JSON.stringify(row))
      db.exec('COMMIT')
      saved += result.results.length; unsavedResults = []
      if (result.status === 'cancelled') { cancelled = true; break }
      await new Promise(resolve => setImmediate(resolve))
    }
  } catch (error) {
    try { db.exec('ROLLBACK') } catch {}
    if (!completed) { reader.close(); db.close(); throw error }
    warning = '处理已停止。' + error.message + ' 已完成的数量按实际移动记录显示，未继续处理的文件仍保留。已移入回收站的文件可以在系统回收站查看。'
  }
  try {
    let stored
    try { stored = cleanupResultPage(filename, 0).items }
    catch { stored = firstResults; warning ||= '文件处理已经结束，但完整结果清单未能读取。显示的数量是实际已移动数量，需要恢复时请到系统回收站查看。' }
    return { count, bytes, failed: failed + Math.max(0, total - completed), results: warning ? [...stored, ...unsavedResults].slice(0, 50) : stored,
      totalResults: warning ? Math.min(50, saved + unsavedResults.length) : saved, status: cancelled ? 'cancelled' : warning ? 'partial' : 'done', warning, persistenceFailed: Boolean(warning), unsavedResults }
  } finally { reader.close(); db.close() }
}
function cleanupResultPage(filename, offset = 0) {
  const db = openAnalysis(filename)
  try {
    const total = db.prepare('SELECT count(*) AS n FROM results').get().n
    return { total, items: db.prepare('SELECT payload FROM results ORDER BY id LIMIT 50 OFFSET ?').all(Math.max(0, offset)).map(row => JSON.parse(row.payload)) }
  } finally { db.close() }
}
module.exports = { buildIndexedCleanup, cleanupSummary, cleanupPage, executeCleanupPlan, cleanupResultPage }
