const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const path = require('node:path')
const os = require('node:os')
const { cacheFileLayoutAllows } = require('./cache-file-layout')
const { explainFile } = require('./file-explainer')
const { localReviewReason, reviewCleanupCandidates } = require('./cleanup-semantic-guard')
const { loadCleanupRules, validateRule, ruleMatchesSample, buildCleanupRuleCandidates } = require('./cleanup-rule-engine')
const { ruleAllowsFile, collectCleanupEntries } = require('./scanner')
const { buildCleanupGroups } = require('./cleanup-rules')
const { trashSafeItems } = require('./cleanup-engine')
const { createUnifiedIndex } = require('./unified-index')
const { buildIndex } = require('./unified-index-scan')
const { configureUnifiedRuntime } = require('./unified-runtime')
const { buildIndexedCleanup, cleanupPage } = require('./indexed-cleanup')
const hash = '01234' + 'a'.repeat(51)
const relative = '0/1/2/3/4/' + hash
const ids = ['pip.http-cache', 'windows.dism-history']

test('npm recognizes only download cache entries at the approved root', async () => {
  const { cacheFileLayoutAllows } = require('./cache-file-layout')
  const { explainFile } = require('./file-explainer')
  const relative = 'index-v5/ab/cd/' + 'e'.repeat(60)
  assert.equal(cacheFileLayoutAllows('npm-cacache', relative), true)
  assert.equal(cacheFileLayoutAllows('npm-cacache', 'content-v2/sha512/ab/cd/' + 'e'.repeat(124)), true)
  assert.equal(cacheFileLayoutAllows('npm-cacache', 'tmp/pending.tmp'), false)
  assert.equal(cacheFileLayoutAllows('npm-cacache', 'notes.txt'), false)
  assert.equal(explainFile({ path: 'C:/fixture/npm-cache/_cacache/' + relative }).kind, 'application-cache')
})

test('pip cache layout requires the full 56-character name and matching five-directory prefix', () => {
  for (const name of [relative, relative + '.body', relative.replaceAll('/', '\\').toUpperCase()]) assert.equal(cacheFileLayoutAllows('pip-http-v2', name), true)
  for (const name of [hash + '.body', 'private.log', relative + '.lock', relative + '.body.zip', relative.slice(0, -1),
    relative.replace('0/1/2/3/4/', '0/1/2/3/5/'), '0/1/2/3/4/extra/' + hash, '../' + relative]) assert.equal(cacheFileLayoutAllows('pip-http-v2', name), false, name)
  assert.equal(cacheFileLayoutAllows('future-unreviewed-layout', relative), false)
})
test('pip and DISM rules are caution-only and cannot be widened through an imported layout declaration', () => {
  const rules = loadCleanupRules(), pip = rules.find(rule => rule.id === ids[0]), dism = rules.find(rule => rule.id === ids[1])
  assert.equal(rules.length, 167)
  for (const rule of [pip, dism]) { assert.equal(rule.risk, 'caution'); assert.equal(rule.minAgeHours, 168); assert.equal(rule.requiresSoftwareClosed, true) }
  assert.equal(dism.requiresServicesStopped, true)
  for (const changed of [{ ...pip, risk: 'safe' }, { ...pip, minAgeHours: 1 }, { ...pip, requiresSoftwareClosed: false },
    { ...pip, target: { ...pip.target, template: '%LOCALAPPDATA%\\pip' } },
    { ...pip, target: { ...pip.target, fileLayout: 'unknown' } }]) assert.throws(() => validateRule(changed), /layout cleanup/)
  const probe = { cleanupOperation: pip.target.operation, ruleFileLayout: pip.target.fileLayout }
  assert.equal(ruleAllowsFile(probe, hash + '.body', relative + '.body'), true)
  assert.equal(ruleAllowsFile(probe, 'notes.log', 'notes.log'), false)
  assert.equal(ruleMatchesSample(pip, '%LOCALAPPDATA%\\pip\\Cache\\http-v2\\' + relative.replaceAll('/', '\\') + '.body'), true)
  assert.equal(ruleMatchesSample(pip, '%LOCALAPPDATA%\\pip\\Cache\\http-v2\\notes.log'), false)
})
test('Only the supported default pip structure and exact DISM backup receive the new explanations', () => {
  const root = 'C:\\Users\\Tester\\AppData\\Local\\pip\\Cache\\http-v2\\'
  for (const suffix of ['', '.body']) {
    const filename = root + relative.replaceAll('/', '\\') + suffix, explanation = explainFile({ path: filename, type: 'cache' })
    assert.equal(explanation.kind, 'application-cache')
    assert.match(explanation.what, /下载缓存/)
    assert.match(explanation.result, /联网重新下载/)
    assert.equal(localReviewReason({ path: filename, explanationKind: explanation.kind }), '')
  }
  for (const filename of [root + relative.replace('0/1/2/3/4/', '0/1/2/3/5/').replaceAll('/', '\\') + '.body',
    root + relative.replaceAll('/', '\\') + '.body.exe',
    'C:\\Users\\Tester\\AppData\\Local\\pip\\Cache\\wheels\\package.whl',
    'C:\\Users\\Tester\\AppData\\Local\\Programs\\Python\\Lib\\site-packages\\module.py']) {
    const explanation = explainFile({ path: filename })
    assert.ok(localReviewReason({ path: filename, explanationKind: explanation.kind }), filename)
  }
  assert.equal(explainFile({ path: 'C:\\Windows\\Logs\\DISM\\dism.log.bak', type: 'cache' }).kind, 'log-file')
  assert.notEqual(explainFile({ path: 'C:\\Windows\\Logs\\DISM\\dism.log.bak', type: 'folder' }).kind, 'log-file')
})
test('Missing or invalid retention cannot bypass guarded cache, recursive-report or system-dump rules', () => {
  const rules = loadCleanupRules()
  for (const id of ['pip.http-cache', 'windows.wer-report-archive', 'windows.system-memory-dump']) {
    const rule = rules.find(candidate => candidate.id === id)
    for (const value of [undefined, null, NaN, Infinity, 0, '720']) assert.throws(() => validateRule({ ...rule, minAgeHours: value }), /layout cleanup|Recursive|Single-file/, id + ' ' + value)
  }
})

async function fixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'qa-download-cache-'))
  const local = path.join(root, 'Local'), priorLocal = process.env.LOCALAPPDATA, priorWindows = process.env.WINDIR
  process.env.LOCALAPPDATA = local
  process.env.WINDIR = path.join(root, 'Windows')
  t.after(async () => {
    if (priorLocal == null) delete process.env.LOCALAPPDATA; else process.env.LOCALAPPDATA = priorLocal
    if (priorWindows == null) delete process.env.WINDIR; else process.env.WINDIR = priorWindows
    assert.equal(path.dirname(root), os.tmpdir()); await fs.rm(root, { recursive: true, force: true })
  })
  const environment = { WINDIR: path.join(root, 'Windows'), LOCALAPPDATA: local, APPDATA: path.join(root, 'Roaming'), PROGRAMDATA: path.join(root, 'ProgramData'), PROFILE: path.join(root, 'Profile'), TEMP: path.join(root, 'Temp') }
  const pipRoot = path.join(local, 'pip/Cache/http-v2'), dismRoot = path.join(environment.WINDIR, 'Logs/DISM'), files = new Map()
  const newHash = '12345' + 'b'.repeat(51)
  for (const [id, directory, name, days] of [
    ['metadata', pipRoot, relative, 10], ['body', pipRoot, relative + '.body', 10],
    ['fresh', pipRoot, '1/2/3/4/5/' + newHash + '.body', 1],
    ['wrong-prefix', pipRoot, '0/1/2/3/5/' + hash + '.body', 40],
    ['lock', pipRoot, relative + '.lock', 40], ['unknown-log', pipRoot, 'notes.log', 40], ['private', pipRoot, 'notes.docx', 40],
    ['wheel', path.join(local, 'pip/Cache/wheels'), 'package.whl', 40],
    ['old-dism', dismRoot, 'dism.log.bak', 10], ['current-dism', dismRoot, 'dism.log', 40],
    ['personal-backup', dismRoot, 'personal.bak', 40], ['nested-dism', dismRoot, 'nested/dism.log.bak', 40]
  ]) {
    const filename = path.join(directory, ...name.split('/')), when = new Date(Date.now() - days * 86400000)
    await fs.mkdir(path.dirname(filename), { recursive: true }); await fs.writeFile(filename, 'public synthetic cache sample')
    await fs.utimes(filename, when, when); files.set(id, filename)
  }
  const build = await buildCleanupRuleCandidates({ environment, detectedVersions: { 'windows.dism-history': '10.0.26200' } })
  return { root, files, candidates: build.candidates.filter(rule => ids.includes(rule.ruleId)) }
}
test('Actual fixture discovery admits recent pip cache files and excludes locks and unrelated files', async t => {
  const { root, files, candidates } = await fixture(t), collected = await collectCleanupEntries(candidates, { safeRoots: [root], protectedRoots: [] })
  const rows = collected.entries.map(row => ({ ...row, path: row.root }))
  assert.deepEqual(rows.map(row => row.path).sort(), ['metadata', 'body', 'fresh', 'old-dism'].map(id => files.get(id)).sort())
  assert.equal((await reviewCleanupCandidates(rows)).allowedIds.length, 4)
  assert.ok(rows.every(row => row.risk === 'caution'))
  const groups = buildCleanupGroups(collected.entries)
  assert.equal(groups.flatMap(group => group.items).find(item => item.path === files.get('body')).ruleFileLayout, 'pip-http-v2')
  for (const filename of files.values()) assert.equal(await fs.readFile(filename, 'utf8'), 'public synthetic cache sample')
})
test('Indexed scanning applies the same cache layout and keeps all new candidates unselected', async t => {
  const { root, files, candidates } = await fixture(t)
  const index = createUnifiedIndex({ directory: path.join(root, 'records'), scan: (target, filename) => buildIndex(target, filename, { probe: async () => ({ allowed: true }) }) })
  configureUnifiedRuntime(index); t.after(async () => { configureUnifiedRuntime(null); await index.dispose() })
  const indexed = await index.filesystem(root)
  let plan
  try { plan = await buildIndexedCleanup(candidates, indexed) } finally { indexed.close() }
  assert.equal(plan.summary.total, 0)
  assert.equal(plan.summary.groups.reduce((sum, group) => sum + group.count, 0), 4)
  const actual = []
  for (const group of plan.summary.groups) for (const item of cleanupPage(plan.filename, plan.rules, group.key, 0, { groups: [], included: [], excluded: [] }, false).items) {
    assert.equal(item.selected, false); actual.push(item.path)
  }
  assert.deepEqual(actual.sort(), ['metadata', 'body', 'fresh', 'old-dism'].map(id => files.get(id)).sort())
})
test('Execution blocks Python or repair activity and enforces the layout again before mock recycling', async t => {
  const { root, files, candidates } = await fixture(t), collected = await collectCleanupEntries(candidates, { safeRoots: [root], protectedRoots: [] })
  const body = { ...collected.entries.find(row => row.root === files.get('body')), path: files.get('body') }
  const dism = { ...collected.entries.find(row => row.root === files.get('old-dism')), path: files.get('old-dism') }
  let moves = 0
  const idle = { allowCaution: true, runningProcessNames: new Set(), runningServiceNames: new Set() }
  const run = (item, options = {}) => trashSafeItems([item], async () => { moves++ }, () => {}, { ...idle, ...options })
  assert.equal((await run(body, { allowCaution: false })).count, 0)
  assert.equal((await run(body, { runningProcessNames: new Set(['python.exe']) })).results[0].status, 'software-running')
  assert.equal((await run(body, { runningProcessNames: null })).results[0].status, 'software-running')
  assert.equal((await run(dism, { runningProcessNames: new Set(['dismhost.exe']) })).results[0].status, 'software-running')
  assert.equal((await run(dism, { runningServiceNames: new Set(['trustedinstaller']) })).results[0].status, 'service-running')
  assert.equal((await run({ ...body, path: files.get('unknown-log'), fileIdentity: undefined })).count, 0)
  assert.equal(moves, 0)
  assert.equal((await run(body)).count, 1)
  assert.equal(moves, 1)
})
test('Ignored paths, linked files and a newly modified cache entry cannot be recycled', async t => {
  const { root, files, candidates } = await fixture(t), collected = await collectCleanupEntries(candidates, { safeRoots: [root], protectedRoots: [] })
  const body = { ...collected.entries.find(row => row.root === files.get('body')), path: files.get('body') }
  let moves = 0
  const idle = { allowCaution: true, runningProcessNames: new Set(), runningServiceNames: new Set() }
  const run = (item, options = {}) => trashSafeItems([item], async () => { moves++ }, () => {}, { ...idle, ...options })
  assert.equal((await run(body, { exclusions: [{ path: root }] })).count, 0)
  const review = await reviewCleanupCandidates([body], { lstat: async () => ({ isFile: () => true, isSymbolicLink: () => true }) })
  assert.deepEqual(review.allowedIds, [])
  const now = new Date(); await fs.utimes(body.path, now, now)
  assert.equal((await run({ ...body, fileIdentity: undefined })).results[0].status, 'unsafe-path')
  assert.equal((await run(body)).count, 0)
  assert.equal(moves, 0)
})

test('Recent shader and messaging web caches are offered only in their existing caution rules', async t => {
  const { root } = await fixture(t)
  const local = path.join(root, 'Local'), roaming = path.join(root, 'Roaming')
  const entries = [
    ['nvidia.dx-cache', path.join(local, 'NVIDIA/DXCache/fresh.nvph')],
    ['amd.dx-cache', path.join(local, 'AMD/DxCache/fresh.bin')],
    ['wechat.desktop-web-cache', path.join(roaming, 'Tencent/xwechat/radium/cache/fresh.tmp')],
    ['qq.desktop-web-cache', path.join(roaming, 'Tencent/QQ/webkit_cache/fresh.tmp')]
  ]
  const outside = path.join(roaming, 'Tencent/xwechat/radium/chat/fresh.tmp')
  for (const file of [...entries.map(([, file]) => file), outside]) {
    await fs.mkdir(path.dirname(file), { recursive: true })
    await fs.writeFile(file, 'fixture')
  }
  const build = await buildCleanupRuleCandidates({ environment: { LOCALAPPDATA: local, APPDATA: roaming } })
  const ids = new Set(entries.map(([id]) => id))
  const collected = await collectCleanupEntries(build.candidates.filter(rule => ids.has(rule.ruleId)), { safeRoots: [root], protectedRoots: [] })
  assert.deepEqual(collected.entries.map(item => item.root).sort(), entries.map(([, file]) => file).sort())
  assert.ok(collected.entries.every(item => item.risk === 'caution' && item.ruleRecentReview && item.ruleMinAgeHours === 0))
  const moves = []
  for (const [id, processName] of [['wechat.desktop-web-cache', 'wechat.exe'], ['qq.desktop-web-cache', 'qq.exe']]) {
    const item = collected.entries.find(candidate => candidate.ruleId === id)
    const result = await trashSafeItems([{ ...item, path: item.root }], file => moves.push(file), null, {
      allowCaution: true, runningProcessNames: new Set([processName])
    })
    assert.equal(result.results[0].status, 'software-running')
  }
  assert.deepEqual(moves, [])
})
