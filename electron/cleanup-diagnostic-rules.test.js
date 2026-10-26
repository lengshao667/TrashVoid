const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const path = require('node:path')
const os = require('node:os')
const { explainFile } = require('./file-explainer')
const { localReviewReason, reviewCleanupCandidates } = require('./cleanup-semantic-guard')
const { loadCleanupRules, buildCleanupRuleCandidates, validateRule } = require('./cleanup-rule-engine')
const { ruleAllowsFile, collectCleanupEntries } = require('./scanner')
const { trashSafeItems } = require('./cleanup-engine')
const { createUnifiedIndex } = require('./unified-index')
const { buildIndex } = require('./unified-index-scan')
const { configureUnifiedRuntime } = require('./unified-runtime')
const { buildIndexedCleanup, cleanupPage } = require('./indexed-cleanup')
const ids = ['windows.cbs-history', 'windows.wer-report-archive']
const explanation = filename => explainFile({ path: filename, name: path.win32.basename(filename), type: 'cache' })
const reviewReason = filename => localReviewReason({ path: filename, explanationKind: explanation(filename).kind })

test('Precise CBS history and WER report roles are usable without granting a generic system-data exception', async () => {
  const cases = [
    ['C:\\Windows\\Logs\\CBS\\CbsPersist_20260901010203.log', 'log-file'],
    ['C:\\Windows\\Logs\\CBS\\CbsPersist_20260901010203.cab', 'log-file'],
    ['C:\\ProgramData\\Microsoft\\Windows\\WER\\ReportArchive\\AppCrash_example\\Report.wer', 'log-file'],
    ['C:\\ProgramData\\Microsoft\\Windows\\WER\\ReportArchive\\AppCrash_example\\memory.hdmp', 'crash-dump'],
    ['C:\\ProgramData\\Microsoft\\Windows\\WER\\ReportArchive\\Critical_example\\memory.mdmp', 'crash-dump'],
    ['C:\\ProgramData\\Microsoft\\Windows\\WER\\ReportArchive\\BEX_example\\Report.wer', 'log-file']
  ]
  const items = cases.map(([filename, kind], index) => {
    const value = explanation(filename)
    assert.equal(value.kind, kind, filename)
    assert.match(value.result, /旧故障|故障/)
    assert.equal(reviewReason(filename), '')
    return { id: String(index), path: filename, itemKind: 'file', risk: 'caution', explanationKind: value.kind }
  })
  const result = await reviewCleanupCandidates(items, { lstat: async () => ({ isFile: () => true, isSymbolicLink: () => false }) })
  assert.deepEqual(result.allowedIds, items.map(item => item.id))
})
test('Personal files, program files, queued reports and imitations remain protected', () => {
  for (const filename of [
    'C:\\ProgramData\\Microsoft\\Windows\\WER\\ReportArchive\\AppCrash_example\\app.exe',
    'C:\\ProgramData\\Microsoft\\Windows\\WER\\ReportArchive\\AppCrash_example\\library.dll',
    'C:\\ProgramData\\Microsoft\\Windows\\WER\\ReportArchive\\AppCrash_example\\notes.docx',
    'C:\\ProgramData\\Microsoft\\Windows\\WER\\ReportArchive\\.ssh\\Report.wer',
    'C:\\ProgramData\\Microsoft\\Windows\\WER\\ReportQueue\\AppCrash_example\\Report.wer',
    'C:\\Users\\tester\\Downloads\\CbsPersist_20260901010203.cab',
    'C:\\Windows\\Logs\\CBS-old\\CbsPersist_20260901010203.cab',
    'C:\\Windows\\Logs\\CBS\\personal.cab',
    'C:\\Windows\\Logs\\CBS\\CbsPersist_20260901010203.cab.exe',
    'C:\\Windows\\Logs\\CBS\\nested\\CbsPersist_20260901010203.cab',
    'C:\\Windows\\System32\\important.log'
  ]) assert.ok(reviewReason(filename), filename)
  assert.ok(localReviewReason({ path: 'C:\\Windows\\System32\\unknown', explanationKind: 'system-data' }))
  assert.notEqual(explainFile({ path: 'C:\\Windows\\Logs\\CBS\\CbsPersist_20260901010203.cab', type: 'folder' }).kind, 'log-file')
})
test('Narrow filename rules exclude active CBS logs and unrelated WER contents', () => {
  const rules = loadCleanupRules()
  const cbs = rules.find(rule => rule.id === ids[0]), wer = rules.find(rule => rule.id === ids[1])
  const measurement = rule => ({ cleanupOperation: rule.target.operation, includePatterns: rule.target.includePatterns, ruleRecursive: rule.target.recursive, profilePattern: rule.profilePattern })
  for (const name of ['CbsPersist_20260901010203.log', 'CbsPersist_20260901010203.cab']) assert.equal(ruleAllowsFile(measurement(cbs), name), true)
  for (const name of ['CBS.log', 'FilterList.log', 'CbsPersist_notes.log', 'personal.cab', 'CbsPersist_20260901010203.cab.exe']) assert.equal(ruleAllowsFile(measurement(cbs), name), false)
  for (const name of ['Report.wer', 'memory.dmp', 'memory.mdmp', 'memory.hdmp']) assert.equal(ruleAllowsFile(measurement(wer), name, 'AppCrash_example\\' + name), true)
  for (const name of ['app.exe', 'settings.json', 'notes.docx', 'private.zip', 'Report.wer.exe']) assert.equal(ruleAllowsFile(measurement(wer), name), false)
  assert.equal(wer.revision, 2)
  assert.equal(ruleAllowsFile(measurement(cbs), 'CbsPersist_20260901010203.log', 'nested\\CbsPersist_20260901010203.log'), false)
  for (const relative of ['Personal\\memory.dmp', 'AppCrash_example\\nested\\Report.wer', 'Report.wer']) assert.equal(ruleAllowsFile(measurement(wer), path.win32.basename(relative), relative), false)
  for (const changed of [
    { ...wer, risk: 'safe' }, { ...wer, minAgeHours: 1 },
    { ...wer, profilePattern: '^.*$' }, { ...wer, target: { ...wer.target, includePatterns: ['*.exe'] } },
    { ...cbs, target: { ...cbs.target, recursive: true }, profilePattern: wer.profilePattern }
  ]) assert.throws(() => validateRule(changed), /Recursive|unsupported category/)
})

async function fixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'tv-diagnostic-rules-'))
  t.after(async () => { assert.equal(path.dirname(root), os.tmpdir()); await fs.rm(root, { recursive: true, force: true }) })
  const environment = { WINDIR: path.join(root, 'Windows'), PROGRAMDATA: path.join(root, 'ProgramData'),
    LOCALAPPDATA: path.join(root, 'Local'), APPDATA: path.join(root, 'Roaming'), PROFILE: path.join(root, 'Profile'), TEMP: path.join(root, 'Temp') }
  const targets = [
    ['old-cbs', 'WINDIR', 'Logs/CBS/CbsPersist_20260901010203.log', 10],
    ['new-cbs', 'WINDIR', 'Logs/CBS/CbsPersist_20260901010204.log', 1],
    ['active-cbs', 'WINDIR', 'Logs/CBS/CBS.log', 40],
    ['other-cab', 'WINDIR', 'Logs/CBS/personal.cab', 40],
    ['nested-cbs', 'WINDIR', 'Logs/CBS/private/CbsPersist_20260901010203.log', 40],
    ['old-dump', 'PROGRAMDATA', 'Microsoft/Windows/WER/ReportArchive/AppCrash_example/memory.dmp', 40],
    ['new-dump', 'PROGRAMDATA', 'Microsoft/Windows/WER/ReportArchive/AppCrash_example/new.dmp', 1],
    ['private-exe', 'PROGRAMDATA', 'Microsoft/Windows/WER/ReportArchive/AppCrash_example/private.exe', 40],
    ['private-doc', 'PROGRAMDATA', 'Microsoft/Windows/WER/ReportArchive/AppCrash_example/notes.docx', 40],
    ['nested-dump', 'PROGRAMDATA', 'Microsoft/Windows/WER/ReportArchive/AppCrash_example/private/memory.dmp', 40],
    ['unrelated-dump', 'PROGRAMDATA', 'Microsoft/Windows/WER/ReportArchive/Personal/memory.dmp', 40],
    ['queued-dump', 'PROGRAMDATA', 'Microsoft/Windows/WER/ReportQueue/AppCrash_example/memory.dmp', 40]
  ]
  const files = new Map()
  for (const [id, base, relative, days] of targets) {
    const filename = path.join(environment[base], ...relative.split('/')), when = new Date(Date.now() - days * 86400000)
    await fs.mkdir(path.dirname(filename), { recursive: true }); await fs.writeFile(filename, 'public synthetic diagnostic sample')
    await fs.utimes(filename, when, when); files.set(id, filename)
  }
  const build = await buildCleanupRuleCandidates({ environment, detectedVersions: Object.fromEntries(ids.map(id => [id, '10.0.26200'])) })
  const candidates = build.candidates.filter(rule => ids.includes(rule.ruleId))
  return { root, files, candidates }
}
test('Real fixture discovery respects the age and filename filters without changing any file', async t => {
  const { root, files, candidates } = await fixture(t)
  const result = await collectCleanupEntries(candidates, { safeRoots: [root], protectedRoots: [] })
  const rows = result.entries.map(row => ({ ...row, path: row.root }))
  assert.deepEqual(rows.map(row => row.path).sort(), [files.get('old-cbs'), files.get('old-dump')].sort())
  assert.ok(rows.every(row => row.risk === 'caution'))
  const review = await reviewCleanupCandidates(rows)
  assert.equal(review.allowedIds.length, 2)
  for (const filename of files.values()) assert.equal(await fs.readFile(filename, 'utf8'), 'public synthetic diagnostic sample')
})
test('Indexed cleanup uses the same restricted diagnostic rules and never auto-selects caution files', async t => {
  const { root, files, candidates } = await fixture(t)
  const index = createUnifiedIndex({ directory: path.join(root, 'records'), scan: (target, filename) => buildIndex(target, filename, { probe: async () => ({ allowed: true }) }) })
  configureUnifiedRuntime(index)
  t.after(async () => { configureUnifiedRuntime(null); await index.dispose() })
  const indexed = await index.filesystem(root)
  let plan
  try { plan = await buildIndexedCleanup(candidates, indexed) } finally { indexed.close() }
  assert.equal(plan.summary.groups.reduce((sum, group) => sum + group.count, 0), 2)
  assert.ok(plan.summary.groups.every(group => group.risk === 'caution'))
  assert.equal(plan.summary.total, 0)
  const actual = []
  for (const group of plan.summary.groups) for (const item of cleanupPage(plan.filename, plan.rules, group.key, 0, { groups: [], included: [], excluded: [] }, false).items) {
    assert.equal(item.selected, false); actual.push(item.path)
  }
  assert.deepEqual(actual.sort(), [files.get('old-cbs'), files.get('old-dump')].sort())
})
test('Execution requires confirmation and blocks active or unknown servicing processes and services', async t => {
  const { root, candidates } = await fixture(t)
  const result = await collectCleanupEntries(candidates, { safeRoots: [root], protectedRoots: [] })
  const row = result.entries.find(item => item.ruleId === ids[0]), item = { ...row, path: row.root }
  let moves = 0
  const clean = options => trashSafeItems([item], async () => { moves++ }, () => {}, { exclusions: [], ...options })
  const idle = { allowCaution: true, runningProcessNames: new Set(), runningServiceNames: new Set() }
  for (const [options, status] of [
    [{ ...idle, allowCaution: false }, 'blocked'],
    [{ ...idle, runningProcessNames: new Set(['tiworker.exe']) }, 'software-running'],
    [{ ...idle, runningProcessNames: null }, 'software-running'],
    [{ ...idle, runningServiceNames: new Set(['trustedinstaller']) }, 'service-running'],
    [{ ...idle, runningServiceNames: null }, 'service-running']
  ]) assert.equal((await clean(options)).results[0].status, status)
  assert.equal(moves, 0)
  assert.equal((await clean(idle)).results[0].status, 'trashed')
  assert.equal(moves, 1, 'only a mock recycle callback is used')
})
test('Deletion-time validation rejects a nested path, a recent modification and an ignored folder', async t => {
  const { root, files, candidates } = await fixture(t)
  const result = await collectCleanupEntries(candidates, { safeRoots: [root], protectedRoots: [] })
  const original = result.entries.find(item => item.ruleId === ids[0])
  let moves = 0
  const idle = { allowCaution: true, runningProcessNames: new Set(), runningServiceNames: new Set() }
  const attempt = (item, options = {}) => trashSafeItems([item], async () => { moves++ }, () => {}, { ...idle, ...options })
  // Remove the snapshot only for this constructed invalid-path probe: the rule
  // itself must reject the subdirectory even before considering a saved identity.
  const nested = { ...original, path: files.get('nested-cbs'), fileIdentity: undefined }
  assert.equal((await attempt(nested)).count, 0)
  const item = { ...original, path: original.root }
  assert.equal((await attempt(item, { exclusions: [{ path: root }] })).count, 0)
  const now = new Date(); await fs.utimes(item.path, now, now)
  assert.equal((await attempt({ ...item, fileIdentity: undefined })).results[0].status, 'too-new')
  assert.equal(moves, 0)
  assert.equal(await fs.readFile(item.path, 'utf8'), 'public synthetic diagnostic sample')
})
