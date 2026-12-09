const { createHash, randomUUID } = require('node:crypto')
const { buildCleanupRuleCandidates } = require('./cleanup-rule-engine')
const { collectCleanupEntries } = require('./scanner')
const { localReviewReason } = require('./cleanup-semantic-guard')
const { isDailyCleanupCandidate } = require('./daily-cleanup-policy')
const { canRecycleWhileRunning } = require('./cleanup-engine')

const AUDIT_VERSION = 2
const MIN_ITEM_BYTES = 2 * 1024 * 1024
// Per-file verification is slower than the old directory measurement and runs off
// the UI thread, so the budget has to cover a real temp folder of a few hundred
// thousand files. Truncating early shrinks the visible range without any warning.
const AUDIT_BUDGET_MS = 60000
const pathKey = value => String(value || '').replace(/[\\/]+/g, '/').toLowerCase().replace(/\/$/, '')
const ruleKey = (ruleId, root) => `${ruleId}|${pathKey(root)}`
const digest = value => createHash('sha256').update(value).digest('hex').slice(0, 24)

function auditSummary(measured) {
  const visible = measured.filter(item => item.bytes >= MIN_ITEM_BYTES)
  const safe = visible.filter(item => item.safeCleanup)
  const caution = visible.filter(item => !item.safeCleanup)
  return { safeBytes: safe.reduce((sum, item) => sum + item.bytes, 0), safeCount: safe.length,
    cautionBytes: caution.reduce((sum, item) => sum + item.bytes, 0), cautionCount: caution.length }
}

// The same folder can appear in both buckets: the files we can delete now and the
// ones still in use or too new. Naming both rows identically makes the list look
// duplicated, so the cautious half says so.
function auditGroups(measured, labelCounts = null) {
  const shared = labelCounts || measured.reduce((counts, item) => {
    const label = item.ruleLabel || item.name
    counts.set(label, (counts.get(label) || 0) + 1)
    return counts
  }, new Map())
  return [
    { key: 'safe', risk: 'safe', label: '可放心清理', note: '能重新生成，删了只是下次打开慢一点' },
    { key: 'caution', risk: 'caution', label: '看清楚再删', note: '可能影响正在用的程序，默认不处理' }
  ].map(group => {
    const rows = measured.filter(item => item.bytes >= MIN_ITEM_BYTES && Boolean(item.safeCleanup) === (group.key === 'safe'))
      .sort((a, b) => b.bytes - a.bytes)
    return { ...group, totalItems: rows.length, totalBytes: rows.reduce((sum, item) => sum + item.bytes, 0),
      items: rows.map(item => ({ id: item.id, name: displayName(item, group.key === 'caution', shared), path: item.root,
        bytes: item.bytes, fileCount: item.fileCount, partial: item.partial, ruleId: item.ruleId,
        appName: item.ruleTestedProduct || '',
        runningBlocked: Boolean((item.softwareRunning && !canRecycleWhileRunning(item.ruleId)) || item.servicesRunning),
        category: item.ruleCategory, operation: item.cleanupOperation, what: item.what || '',
        result: item.result || '', summary: item.plainSummary || '' })) }
  })
}

function displayName(item, caution, shared) {
  const label = item.ruleLabel || item.name
  return caution && (shared.get(label) || 0) > 1 ? `${label}（部分需确认）` : label
}

function ignoredBy(exclusions = []) {
  const roots = exclusions.map(entry => pathKey(typeof entry === 'string' ? entry : entry?.path)).filter(Boolean)
  return value => { const target = pathKey(value); return Boolean(target) && roots.some(root => target === root || target.startsWith(root + '/')) }
}

// Visible sizes and later cleanup both come from this exact per-file snapshot.
function buildAuditResult(candidates, collected, { startedAt = Date.now(), ruleCount = 0 } = {}) {
  const rules = new Map(candidates.map(candidate => [ruleKey(candidate.ruleId, candidate.root), candidate]))
  const unique = new Map()
  for (const entry of collected.entries) {
    const candidate = rules.get(ruleKey(entry.ruleId, entry.ruleRoot))
    if (!candidate || !['safe', 'caution'].includes(entry.risk) || localReviewReason({ ...entry, path: entry.root })) continue
    const risk = entry.risk === 'safe' && candidate.safeCleanup ? 'safe' : 'caution'
    const previous = unique.get(pathKey(entry.root))
    if (!previous || risk === 'caution') unique.set(pathKey(entry.root), { entry, candidate, risk })
  }
  const rows = new Map(), entries = []
  // Only real read failures mark a row as partially read; files another program holds
  // open are counted separately so the row can say "N in use, skipped".
  const incomplete = new Set(collected.truncations.filter(item => item.reason !== 'busy').map(item => ruleKey(item.ruleId, item.ruleRoot)))
  const busy = collected.truncations.filter(item => item.reason === 'busy').reduce((counts, item) => {
    const key = ruleKey(item.ruleId, item.ruleRoot)
    counts.set(key, (counts.get(key) || 0) + (Number(item.busyCount) || 0))
    return counts
  }, new Map())
  for (const { entry, candidate, risk } of unique.values()) {
    const id = 'audit-' + digest(`${ruleKey(candidate.ruleId, candidate.root)}|${risk}`)
    if (!rows.has(id)) rows.set(id, { ...candidate, id, bytes: 0, fileCount: 0,
      safeCleanup: risk === 'safe', partial: incomplete.has(ruleKey(candidate.ruleId, candidate.root)),
      busy: busy.get(ruleKey(candidate.ruleId, candidate.root)) || 0 })
    const row = rows.get(id)
    row.bytes += entry.bytes; row.fileCount++
    entries.push({ auditId: id, id: `${id}:${digest(pathKey(entry.root))}`, path: entry.root,
      ruleId: candidate.ruleId, ruleRoot: candidate.root, risk, bytes: entry.bytes, mtimeMs: entry.mtimeMs,
      ruleMinAgeHours: entry.ruleMinAgeHours,
      fileIdentity: entry.fileIdentity, explanationKind: entry.explanationKind })
  }
  const measured = [...rows.values()]
  const sharedLabels = measured.reduce((counts, item) => {
    const label = item.ruleLabel || item.name
    counts.set(label, (counts.get(label) || 0) + 1)
    return counts
  }, new Map())
  const groups = auditGroups(measured, sharedLabels)
  const visible = new Set(groups.flatMap(group => group.items.map(item => item.id)))
  return { version: AUDIT_VERSION, token: randomUUID(), scannedAt: new Date().toISOString(),
    elapsedMs: Date.now() - startedAt, partial: collected.truncations.length > 0,
    ruleCount, candidateCount: candidates.length, groups, summary: auditSummary(measured),
    items: measured.filter(item => visible.has(item.id)).map(item => ({ id: item.id,
      name: displayName(item, !item.safeCleanup, sharedLabels), path: item.root, ruleId: item.ruleId,
      bytes: item.bytes, safe: item.safeCleanup, partial: item.partial, busy: item.busy || 0 })),
    entries: entries.filter(entry => visible.has(entry.auditId)) }
}

async function quickAudit({ signal, onProgress, environment = process.env, drive, exclusions = [] } = {}) {
  const startedAt = Date.now()
  const { candidates, audit } = await buildCleanupRuleCandidates({ drive, environment, signal })
  const cacheCandidates = candidates.filter(candidate => candidate.type === 'cache' && isDailyCleanupCandidate(candidate))
  const collected = await collectCleanupEntries(cacheCandidates, {}, signal, onProgress,
    { exclusions, deadline: startedAt + AUDIT_BUDGET_MS })
  return buildAuditResult(cacheCandidates, collected, { startedAt, ruleCount: audit.ruleCount })
}

function publicAudit(result) {
  if (result?.version !== AUDIT_VERSION || !Array.isArray(result.entries) || !result.token) return null
  const { entries, ...view } = result
  return view
}

module.exports = { quickAudit, buildAuditResult, publicAudit, auditSummary, auditGroups, ignoredBy, pathKey, ruleKey, MIN_ITEM_BYTES, AUDIT_VERSION }
