const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const path = require('node:path')
const os = require('node:os')
const { loadCleanupRules, buildCleanupRuleCandidates, validateRule } = require('./cleanup-rule-engine')
const { cacheFileLayoutAllows } = require('./cache-file-layout')
const { collectCleanupEntries } = require('./scanner')
const { explainFile } = require('./file-explainer')
const { localReviewReason, reviewCleanupCandidates } = require('./cleanup-semantic-guard')
const { trashSafeItems } = require('./cleanup-engine')
const { buildIndex } = require('./unified-index-scan')
const { createUnifiedIndex } = require('./unified-index')
const { configureUnifiedRuntime } = require('./unified-runtime')
const { buildIndexedCleanup, cleanupPage } = require('./indexed-cleanup')

test('Steam layouts only accept the three observed Chromium cache structures', () => {
  for (const layout of ['steam-web-cache', 'steam-gpu-cache']) {
    for (const name of ['index', 'data_0', 'data_3', 'f_000abc']) assert.equal(cacheFileLayoutAllows(layout, name), true)
    for (const name of ['Cookies', 'Login Data', 'photo.jpg', 'settings.json', 'index.lock', 'cache.bin', 'nested/data_0', 'data_9']) assert.equal(cacheFileLayoutAllows(layout, name), false)
  }
  for (const name of ['js/0123456789abcdef_0', 'wasm/0123456789abcdef_1', 'js/index', 'js/index-dir/the-real-index']) assert.equal(cacheFileLayoutAllows('steam-code-cache', name), true)
  for (const name of ['js/photo.jpg', 'private/0123456789abcdef_0', 'js/extra/0123456789abcdef_0', 'js/index-dir/private.db']) assert.equal(cacheFileLayoutAllows('steam-code-cache', name), false)
})

test('Steam rules cannot target the whole profile, disable the idle gate or lose their retention period', () => {
  const rules = loadCleanupRules().filter(rule => rule.id.startsWith('steam.'))
  assert.equal(rules.length, 3)
  for (const rule of rules) {
    assert.equal(rule.risk, 'caution'); assert.equal(rule.minAgeHours, 168)
    for (const changed of [{ ...rule, minAgeHours: undefined }, { ...rule, risk: 'safe' }, { ...rule, requiresSoftwareClosed: false },
      { ...rule, processNames: ['steam.exe'] }, { ...rule, target: { ...rule.target, template: '%LOCALAPPDATA%\\Steam\\htmlcache' } }]) assert.throws(() => validateRule(changed), /layout cleanup/)
  }
})

test('Cache role does not spread to Steam account, game, saved data or dropped personal files', () => {
  const root = 'C:\\Users\\Fixture\\AppData\\Local\\Steam\\htmlcache\\Default\\'
  for (const filename of ['Cache\\Cache_Data\\f_000001', 'Code Cache\\js\\0123456789abcdef_0', 'GPUCache\\data_0']) {
    const explanation = explainFile({ path: root + filename, type: 'cache' })
    assert.match(explanation.kind, /^browser-/)
    assert.equal(localReviewReason({ path: root + filename, explanationKind: explanation.kind }), '')
  }
  for (const filename of ['Network\\Cookies', 'Local Storage\\leveldb\\CURRENT', 'Cache\\Cache_Data\\photo.jpg', 'Code Cache\\js\\private.docx', 'GPUCache\\app.exe']) {
    const explanation = explainFile({ path: root + filename, type: 'cache' })
    assert.ok(localReviewReason({ path: root + filename, explanationKind: explanation.kind }), filename)
  }
})

async function fixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'qa-web-cache-')), local = path.join(root, 'Local'), prior = process.env.LOCALAPPDATA
  process.env.LOCALAPPDATA = local
  t.after(async () => { if (prior == null) delete process.env.LOCALAPPDATA; else process.env.LOCALAPPDATA = prior; assert.equal(path.dirname(root), os.tmpdir()); await fs.rm(root, { recursive: true, force: true }) })
  const profile = path.join(local, 'Steam/htmlcache/Default'), files = new Map()
  for (const [id, relative, days] of [
    ['web', 'Cache/Cache_Data/f_000001', 10], ['code', 'Code Cache/js/0123456789abcdef_0', 10], ['gpu', 'GPUCache/data_0', 10],
    ['fresh', 'Cache/Cache_Data/f_000002', 1], ['picture', 'Cache/Cache_Data/photo.jpg', 40], ['config', 'GPUCache/settings.json', 40],
    ['ignored', 'GPUCache/data_1', 40], ['cookies', 'Network/Cookies', 40], ['local-data', 'Local Storage/leveldb/CURRENT', 40]
  ]) {
    const filename = path.join(profile, ...relative.split('/')), when = new Date(Date.now() - days * 86400000)
    await fs.mkdir(path.dirname(filename), { recursive: true }); await fs.writeFile(filename, 'public synthetic browser cache sample'); await fs.utimes(filename, when, when); files.set(id, filename)
  }
  const environment = { LOCALAPPDATA: local, APPDATA: path.join(root, 'Roaming'), WINDIR: path.join(root, 'Windows'), TEMP: path.join(root, 'Temp'), PROFILE: path.join(root, 'Profile'), PROGRAMDATA: path.join(root, 'ProgramData') }
  const build = await buildCleanupRuleCandidates({ environment })
  const exclusions = [{ path: files.get('ignored') }]
  return { root, files, candidates: build.candidates.filter(rule => rule.id.startsWith('steam.') || rule.ruleId.startsWith('steam.')), exclusions }
}

test('Fixed samples agree across ordinary and indexed scanning, including skip reasons', async t => {
  const { root, files, candidates, exclusions } = await fixture(t)
  const normal = await collectCleanupEntries(candidates, { safeRoots: [root], protectedRoots: [] }, null, null, { exclusions })
  const rows = normal.entries.map(row => ({ ...row, path: row.root }))
  assert.deepEqual(rows.map(row => row.path).sort(), ['web', 'code', 'gpu'].map(id => files.get(id)).sort())
  assert.equal((await reviewCleanupCandidates(rows)).allowedIds.length, 3)
  const index = createUnifiedIndex({ directory: path.join(root, 'records'), scan: (target, filename) => buildIndex(target, filename, { probe: async () => ({ allowed: true }) }) })
  configureUnifiedRuntime(index); t.after(async () => { configureUnifiedRuntime(null); await index.dispose() })
  const indexed = await index.filesystem(root)
  let plan
  try { plan = await buildIndexedCleanup(candidates, indexed, null, exclusions) } finally { indexed.close() }
  assert.equal(plan.summary.total, 0, 'new Steam rules must not be auto-selected')
  const actual = []
  for (const group of plan.summary.groups) for (const row of cleanupPage(plan.filename, plan.rules, group.key, 0, { groups: [], included: [], excluded: [] }, false).items) actual.push(row.path)
  assert.deepEqual(actual.sort(), rows.map(row => row.path).sort())
  for (const stat of normal.statistics) {
    const other = plan.statistics.find(row => row.ruleId === stat.ruleId)
    for (const key of ['matchedFiles', 'eligibleFiles', 'preservedFiles', 'ignoredFiles', 'tooNewFiles', 'excludedByPattern']) assert.equal(other[key], stat[key], stat.ruleId + ' ' + key)
  }
  for (const filename of files.values()) assert.equal(await fs.readFile(filename, 'utf8'), 'public synthetic browser cache sample')
})

test('Steam must be idle and layout, age and exclusions are checked again before mock recycling', async t => {
  const { root, files, candidates } = await fixture(t), normal = await collectCleanupEntries(candidates, { safeRoots: [root], protectedRoots: [] })
  const source = normal.entries.find(item => item.root === files.get('web')), item = { ...source, path: source.root }
  let moved = 0
  const idle = { allowCaution: true, runningProcessNames: new Set() }
  const run = (row, options = {}) => trashSafeItems([row], async () => { moved++ }, () => {}, { ...idle, ...options })
  for (const name of ['steam.exe', 'steamwebhelper.exe', 'gameoverlayui.exe']) assert.equal((await run(item, { runningProcessNames: new Set([name]) })).results[0].status, 'software-running')
  assert.equal((await run(item, { runningProcessNames: null })).count, 0)
  assert.equal((await run(item, { allowCaution: false })).count, 0)
  assert.equal((await run(item, { exclusions: [{ path: root }] })).count, 0)
  assert.equal((await run({ ...item, path: files.get('picture'), fileIdentity: undefined })).count, 0)
  assert.equal(moved, 0)
  assert.equal((await run(item)).count, 1)
  const now = new Date(); await fs.utimes(item.path, now, now)
  assert.equal((await run({ ...item, fileIdentity: undefined })).results[0].status, 'too-new')
  assert.equal(moved, 1)
})
