const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { loadCleanupRules, buildCleanupRuleCandidates, ruleMatchesSample } = require('./cleanup-rule-engine')
const { collectCleanupEntries } = require('./scanner')
const { buildCleanupGroups } = require('./cleanup-rules')
const { validateCleanupTarget, trashSafeItems } = require('./cleanup-engine')
const { buildIndex } = require('./unified-index-scan')
const { createUnifiedIndex } = require('./unified-index')
const { configureUnifiedRuntime } = require('./unified-runtime')
const { buildIndexedCleanup } = require('./indexed-cleanup')
const { compareManifests, tvManifest } = require('../scripts/cleanup-scan-diff.cjs')

test('Every bundled rule has validated positive/negative scope evidence and unique identity', () => {
  const rules = loadCleanupRules(), ids = new Set()
  for (const rule of rules) {
    assert.ok(!ids.has(rule.id), rule.id); ids.add(rule.id)
    assert.ok(rule.source.url && rule.tested.status && rule.tested.method, rule.id)
    assert.ok(rule.samples.positive.length && rule.samples.negative.length, rule.id)
    for (const sample of rule.samples.positive) assert.equal(ruleMatchesSample(rule, sample), true, rule.id + ' positive ' + sample)
    for (const sample of rule.samples.negative) assert.equal(ruleMatchesSample(rule, sample), false, rule.id + ' negative ' + sample)
  }
  assert.ok(rules.length >= 68)
})

test('Same synthetic files agree across discovery, indexed pagination and fresh execution guards', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'qa-cleanup-audit-'))
  const local = path.join(root, 'Local'), temp = path.join(local, 'Temp')
  const environment = { WINDIR: path.join(root, 'Windows'), LOCALAPPDATA: local, TEMP: temp,
    APPDATA: path.join(root, 'Roaming'), PROGRAMDATA: path.join(root, 'ProgramData'), PROFILE: path.join(root, 'Profile') }
  let index
  t.after(async () => {
    configureUnifiedRuntime(null); await index?.dispose()
    assert.equal(path.dirname(root), os.tmpdir()); assert.ok(path.basename(root).startsWith('qa-cleanup-audit-'))
    await fs.rm(root, { recursive: true, force: true })
  })
  const samples = [], old = new Date(Date.now() - 45 * 86400000)
  async function add(variable, relative, expected, recent = false) {
    const filename = path.join(environment[variable], ...relative.split('/')), content = 'public synthetic sample: ' + relative
    await fs.mkdir(path.dirname(filename), { recursive: true }); await fs.writeFile(filename, content)
    if (!recent) await fs.utimes(filename, old, old)
    samples.push({ path: filename, expected, content }); return filename
  }
  for (let i = 0; i < 83; i++) await add('TEMP', 'cache-' + i + '.tmp', 'candidate')
  await add('TEMP', 'nested/cache.tmp', 'candidate')
  await add('TEMP', 'fresh.tmp', 'candidate', true)
  for (const [hours, expected] of [[5, 'candidate'], [7, 'candidate']]) {
    const age = new Date(Date.now() - hours * 3600000)
    const filename = await add('TEMP', 'temp-' + hours + 'h.tmp', expected, true)
    await fs.utimes(filename, age, age)
  }
  const manualTempNames = ['fresh.tmp', 'temp-5h.tmp', 'private.docx', 'private.db', 'private.key', 'app.exe', 'bundle.zip']
  for (const name of manualTempNames.slice(2)) await add('TEMP', name, 'candidate')
  await add('TEMP', 'driver.sys', 'preserved')
  await add('TEMP', 'System32/maintenance.tmp', 'preserved')
  const ignoredFile = await add('TEMP', 'ignored.tmp', 'absent')
  await add('TEMP', 'ignored-dir/cache.tmp', 'absent')
  await add('TEMP', 'ignored-dir/nested/cache.tmp', 'absent')
  await fs.mkdir(path.join(temp, 'ignored-empty'))
  await add('WINDIR', 'Logs/CBS/CbsPersist_20260901010203.log', 'candidate')
  await add('WINDIR', 'Logs/CBS/CBS.log', 'absent')
  await add('WINDIR', 'Logs/CBS/private/CbsPersist_20260901010204.log', 'absent')
  await add('WINDIR', 'MEMORY.DMP', 'candidate')
  await add('WINDIR', 'MEMORY.DMP.bak', 'absent')
  await add('PROGRAMDATA', 'Microsoft/Windows/WER/ReportArchive/AppCrash_sample/memory.dmp', 'candidate')
  await add('PROGRAMDATA', 'Microsoft/Windows/WER/ReportArchive/Personal/memory.dmp', 'absent')
  await add('PROFILE', 'Documents/keep.tmp', 'absent')
  const exclusions = [{ path: ignoredFile }, { path: path.join(temp, 'ignored-dir/nested') },
    { path: path.join(temp, 'ignored-dir') }, { path: path.join(temp, 'ignored-dir') }, { path: path.join(temp, 'ignored-empty') }]
  const ids = ['windows.user-temp', 'windows.local-temp', 'windows.cbs-history', 'windows.system-memory-dump', 'windows.wer-report-archive']
  const build = await buildCleanupRuleCandidates({ environment, detectedVersions: Object.fromEntries(loadCleanupRules().map(rule =>
    [rule.id, rule.id === 'windows.user-temp' && os.release() === '10.0.26300' ? os.release() : rule.compatibility?.minVersion || '1.0'])) })
  const rules = build.candidates.filter(row => ids.includes(row.ruleId)).map(row => ({ ...row, risk: row.ruleRisk }))
  assert.ok(build.audit.duplicateTargets.some(row => row.skippedRuleId === 'windows.local-temp'), 'TEMP alias is explicitly audited')
  assert.equal(rules.filter(row => row.root.toLowerCase() === temp.toLowerCase()).length, 1)
  const normal = await collectCleanupEntries(rules, { safeRoots: [root], protectedRoots: [] }, null, null, { exclusions, maxEntries: Infinity })
  const normalManifest = await tvManifest({ cleanupGroups: buildCleanupGroups(normal.entries), cleanupScanStats: normal.statistics })
  const observed = new Map(normalManifest.files.map(row => [row.path, row]))
  for (const sample of samples) {
    if (sample.expected === 'absent') assert.equal(observed.has(sample.path), false, sample.path)
    else assert.equal(observed.get(sample.path)?.decision, sample.expected, sample.path)
    assert.equal(await fs.readFile(sample.path, 'utf8'), sample.content)
  }
  for (const name of manualTempNames) {
    const candidate = normal.entries.find(item => item.name === name)
    assert.equal(candidate.risk, 'caution', name)
    assert.equal(candidate.ruleMinAgeHours, 0, name)
  }
  const zip = normal.entries.find(item => item.name === 'bundle.zip')
  const reviewedZip = { ...zip, path: zip.root }
  const operations = []
  const record = async target => { operations.push(target) }
  await trashSafeItems([reviewedZip], record)
  assert.deepEqual(operations, [], 'extra Temp items require confirmation')
  await trashSafeItems([reviewedZip], record, null, { allowCaution: true, deleteMode: 'direct', deleteItem: record })
  await trashSafeItems([reviewedZip], record, null, { allowCaution: true })
  assert.deepEqual(operations, [zip.root, zip.root])
  index = createUnifiedIndex({ directory: path.join(root, 'records'), scan: (target, filename) => buildIndex(target, filename, { probe: async () => ({ allowed: true }) }) })
  configureUnifiedRuntime(index)
  const indexed = await index.filesystem(root)
  let plan
  try { plan = await buildIndexedCleanup(rules, indexed, null, exclusions) } finally { indexed.close() }
  const indexedManifest = await tvManifest({ indexedCleanup: plan, cleanupScanStats: plan.statistics })
  const unreadableStatus = { enumerationComplete: false, unreadable: 1 }
  const partialManifest = await tvManifest({ indexedCleanup: plan, cleanupScanStats: plan.statistics, cleanupReadStatus: unreadableStatus })
  assert.equal(partialManifest.source.partial, true)
  assert.deepEqual(partialManifest.source.readStatus, unreadableStatus)
  assert.equal(partialManifest.files.length, indexedManifest.files.length, 'incomplete traversal retains every available candidate page')
  const context = { scope: root, permissions: 'fixture-standard-user', options: ids, measurement: 'logical-by-path', sampleId: 'cleanup-audit-1' }
  normalManifest.context = context; indexedManifest.context = context
  const report = compareManifests(normalManifest, indexedManifest)
  assert.equal(report.summary.referenceOnly, 0); assert.equal(report.summary.tvOnly, 0)
  assert.equal(report.summary.sizeDifferences, 0); assert.equal(report.summary.changedTimes, 0)
  assert.equal(report.summary.categoryDifferences, 0); assert.equal(report.summary.tv.duplicateRows, 0)
  assert.equal(report.summary.common, samples.filter(row => row.expected === 'candidate').length)
  assert.ok(report.summary.common > 80, 'export crosses 40-row pagination, including caution groups')
  for (const row of indexedManifest.files) {
    const source = normal.entries.find(item => item.root === row.path)
    assert.ok(source); assert.equal(await validateCleanupTarget({ ...source, path: source.root }, exclusions), true)
  }
  const rootExclusions = [{ path: temp }, { path: temp }]
  const ignoredNormal = await collectCleanupEntries(rules, { safeRoots: [root], protectedRoots: [] }, null, null, { exclusions: rootExclusions })
  const ignoredPlan = await buildIndexedCleanup(rules, { snapshot: indexed.snapshot }, null, rootExclusions)
  for (const result of [ignoredNormal, ignoredPlan]) {
    const stat = result.statistics.find(row => row.ruleId === 'windows.user-temp')
    assert.equal(stat.ignoredLocations, 1); assert.equal(stat.scannedFiles, 0); assert.equal(stat.preservedFiles, 0)
  }
  const target = normal.entries.find(item => item.name === 'cache-0.tmp'), item = { ...target, path: target.root }
  await assert.rejects(validateCleanupTarget(item, [{ path: temp }]), /忽略/)
  await fs.writeFile(item.path, 'changed public synthetic file')
  await assert.rejects(validateCleanupTarget(item, exclusions), /变化|重新/)
  for (const stat of normal.statistics) {
    const other = plan.statistics.find(row => row.ruleId === stat.ruleId)
    for (const key of ['scannedFiles', 'matchedFiles', 'matchedBytes', 'eligibleFiles', 'tooNewFiles', 'excludedByPattern', 'preservedFiles', 'ignoredFiles', 'ignoredLocations']) assert.equal(other[key], stat[key], stat.ruleId + ' ' + key)
  }
  if (process.env.TV_CLEANUP_AUDIT_REPORT) await fs.writeFile(process.env.TV_CLEANUP_AUDIT_REPORT, JSON.stringify({
    ...report, evidence: 'Synthetic ordinary-vs-indexed parity, NOT a HiBit comparison', bundledRuleCount: loadCleanupRules().length,
    testedRuleIds: ids, fixtureFiles: samples.length, expectedCandidates: report.summary.common,
    aliasAudit: build.audit.duplicateTargets, freshIgnoredAndChangedFilesBlocked: true, actualUserFileMutations: 0
  }, null, 2) + '\n', { flag: 'wx' })
})
