const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { auditGroups, auditSummary, buildAuditResult, publicAudit, ignoredBy, MIN_ITEM_BYTES } = require('./quick-audit')
const { collectCleanupEntries } = require('./scanner')
const MB = 1024 * 1024
const candidate = overrides => ({ id: 'same-rule-id', root: 'C:/cache/a', ruleId: 'test.cache', ruleLabel: '缓存',
  type: 'cache', cleanupCandidate: true, ruleRisk: 'safe', safeCleanup: true, cleanupOperation: 'delete-children', ...overrides })
const entry = (rule, overrides = {}) => ({ root: path.join(rule.root, 'old.tmp'), ruleId: rule.ruleId, ruleRoot: rule.root,
  risk: 'safe', bytes: 3 * MB, explanationKind: 'temporary-file', fileIdentity: { ino: '1', dev: '1' }, ...overrides })

test('Visible totals agree with the displayed groups and exclude hidden tiny rows', () => {
  const measured = [{ ...candidate(), bytes: 20 * MB }, { ...candidate(), bytes: MIN_ITEM_BYTES - 1 },
    { ...candidate(), bytes: 40 * MB, safeCleanup: false }]
  const groups = auditGroups(measured), summary = auditSummary(measured)
  assert.equal(summary.safeBytes, groups[0].totalBytes)
  assert.equal(summary.cautionBytes, groups[1].totalBytes)
  assert.equal(summary.safeCount, 1)
})

test('Audit sizes count only matched files and keep personal or unknown files out', () => {
  const rule = candidate()
  const result = buildAuditResult([rule], { entries: [entry(rule), entry(rule, { root: 'C:/cache/a/private.docx', bytes: 100 * MB, explanationKind: 'document' }),
    entry(rule, { root: 'C:/cache/a/unknown.bin', explanationKind: 'unknown' })], truncations: [] })
  assert.equal(result.summary.safeBytes, 3 * MB)
  assert.equal(result.entries.length, 1)
  assert.equal(result.groups[0].items[0].fileCount, 1)
  assert.equal(publicAudit(result).entries, undefined)
  assert.equal(publicAudit({ groups: [] }), null)
})

test('Profiles with identical old rule ids retain distinct audit ids and file identities', () => {
  const a = candidate(), b = candidate({ root: 'C:/cache/b' })
  const result = buildAuditResult([a, b], { entries: [entry(a), entry(b)], truncations: [] })
  assert.equal(new Set(result.items.map(item => item.id)).size, 2)
  assert.equal(new Set(result.entries.map(item => item.id)).size, 2)
  assert.ok(result.entries.every(item => item.fileIdentity))
})

test('Overlapping rules cannot count the same file twice or promote a cautious file', () => {
  const a = candidate(), b = candidate({ ruleId: 'test.other', safeCleanup: false })
  const result = buildAuditResult([a, b], { entries: [entry(a), entry(b)], truncations: [] })
  assert.equal(result.entries.length, 1)
  assert.equal(result.summary.safeBytes, 0)
  assert.equal(result.summary.cautionBytes, 3 * MB)
})

test('One folder split across both buckets is named once as the cautious half', () => {
  const rule = candidate()
  const result = buildAuditResult([rule], { entries: [entry(rule), entry(rule, { root: path.join(rule.root, 'busy.tmp'), risk: 'caution' })], truncations: [] })
  const safe = result.groups.find(group => group.key === 'safe').items
  const caution = result.groups.find(group => group.key === 'caution').items
  assert.equal(safe.length, 1)
  assert.equal(caution.length, 1)
  assert.equal(safe[0].name, '缓存')
  assert.equal(caution[0].name, '缓存（部分需确认）')
})

test('Partial scans remain explicit on both the result and the affected row', () => {
  const rule = candidate()
  const result = buildAuditResult([rule], { entries: [entry(rule)], truncations: [{ ruleId: rule.ruleId, ruleRoot: rule.root }] })
  assert.equal(result.partial, true)
  assert.equal(result.groups[0].items[0].partial, true)
})

test('Audit collection applies filename, retention and ignore rules before totaling', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'tv-audit-rules-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  for (const name of ['old.tmp', 'recent.tmp', 'ignored.tmp', 'keep.txt']) await fs.writeFile(path.join(root, name), 'x')
  const old = new Date(Date.now() - 48 * 3600000)
  for (const name of ['old.tmp', 'ignored.tmp', 'keep.txt']) await fs.utimes(path.join(root, name), old, old)
  const rule = candidate({ root, cleanupOperation: 'delete-matches', includePatterns: ['*.tmp'], ruleMinAgeHours: 24 })
  const result = await collectCleanupEntries([rule], {}, null, null, { exclusions: [{ path: path.join(root, 'ignored.tmp') }] })
  assert.deepEqual(result.entries.map(row => path.basename(row.root)), ['old.tmp'])
  assert.equal(result.statistics[0].matchedBytes, 1)
  assert.equal(result.statistics[0].tooNewFiles, 1)
  assert.equal(result.statistics[0].excludedByPattern, 1)
})

test('The audit deadline stops traversal and reports incomplete coverage', async () => {
  const result = await collectCleanupEntries([candidate()], {}, null, null,
    { deadline: Date.now() - 1, fs: { readdir: () => assert.fail('expired work must not start') } })
  assert.equal(result.entries.length, 0)
  assert.equal(result.truncations[0].reason, 'time-limit')
})

test('Ignore matching respects directory boundaries', () => {
  const ignored = ignoredBy(['C:/cache/a'])
  assert.equal(ignored('C:/cache/a/sub/file.tmp'), true)
  assert.equal(ignored('C:/cache/ab/file.tmp'), false)
  assert.equal(ignored(''), false)
})

test('A file another program holds open is reported as skipped, not as a partial read', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'tv-audit-busy-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  await fs.writeFile(path.join(root, 'a.tmp'), 'x')
  const rule = candidate({ root, cleanupOperation: 'delete-matches', includePatterns: ['*.tmp'] })
  const fake = {
    readdir: async () => [{ name: 'a.tmp', isFile: () => true, isDirectory: () => false }],
    lstat: async () => { throw Object.assign(new Error('busy'), { code: 'EBUSY' }) }
  }
  const result = await collectCleanupEntries([rule], {}, null, null, { fs: fake })
  assert.equal(result.truncations.filter(item => item.reason === 'busy').length, 1)
  assert.equal(result.truncations.some(item => item.reason === 'unreadable'), false)
})
