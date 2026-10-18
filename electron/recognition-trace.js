// Local diagnostic facts, not model reasoning or authority to change a file.
// No paths, names, contents, errors, search terms or credentials belong here.
const RULES = Object.freeze({
  local: ['local-purpose', 'storage-boundary', 'path-normalization', 'recycle-pair', 'file-signature', 'folder-overview',
    'context-boundary', 'context-parent-safety', 'context-storage', 'context-agent', 'context-license',
    'context-siblings', 'context-known-product', 'context-generic-resource', 'context-resolution',
    'format-description', 'product-context', 'product-identity', 'associated-extraction',
    'folder-purpose', 'recognition-policy', 'metadata-recheck'],
  ai: ['settings-consent', 'search-term', 'local-analysis', 'answer-cache', 'local-shortcut', 'search-mode',
    'web-search', 'model-request', 'web-evidence', 'target-recheck', 'answer-selection'],
  batch: ['row-inspection']
})
const STATUSES = new Set(['matched', 'no-match', 'skipped', 'passed', 'failed', 'unknown', 'conflict', 'applied', 'limited'])
const token = value => typeof value === 'string' && /^[a-z][a-z0-9-]{0,63}$/.test(value) ? value : 'unknown'
function conclusion(explanation) {
  if (!explanation) return null
  return { role: token(explanation.kind), source: token(explanation.source), tier: token(explanation.recognitionTier),
    confidence: Math.max(0, Math.min(1, Number(explanation.recognitionConfidence) || 0)),
    conflicts: [explanation.formatConflict && 'format', explanation.identityConflict && 'identity'].filter(Boolean) }
}
function createRecognitionTrace(scope = 'local') {
  if (!Object.hasOwn(RULES, scope)) scope = 'local'
  const rules = RULES[scope], entries = new Map()
  let local = null
  function mark(rule, status, detail = {}) {
    if (!rules.includes(rule) || !STATUSES.has(status)) return
    const entry = { rule, status }
    for (const key of ['reason', 'role', 'source', 'format', 'mode']) if (detail[key]) entry[key] = token(detail[key])
    for (const key of ['readBytes', 'count']) if (Number.isFinite(detail[key])) entry[key] = Math.max(0, Math.min(1000000, Math.floor(detail[key])))
    for (const key of ['limited', 'adopted']) if (typeof detail[key] === 'boolean') entry[key] = detail[key]
    entries.set(rule, entry)
  }
  function finish(status = 'completed', explanation) {
    return { version: 1, scope, status, checks: rules.map(rule => entries.get(rule) || { rule, status: 'skipped', reason: 'not-reached' }),
      conclusion: conclusion(explanation), ...(scope === 'ai' ? { local } : {}) }
  }
  function fail(error, status = 'failed') {
    // The original exception and behaviour stay intact. Only safe, deterministic facts are attached.
    if (error && typeof error === 'object') error.recognitionTrace = finish(status)
    return error
  }
  return { mark, finish, fail, setLocal: value => { local = value || null } }
}
module.exports = { createRecognitionTrace }
