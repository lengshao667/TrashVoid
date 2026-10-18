const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const path = require('node:path')
const os = require('node:os')
const { collectCleanupEntries } = require('./scanner')
const { loadCleanupRules, validateRule, expandRuleTargets, ruleMatchesSample, evaluateRuleCompatibility } = require('./cleanup-rule-engine')
const { trashReviewedItems } = require('./cleanup-orchestrator')

async function fixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'trashvoid-cleanup-complete-'))
  t.after(async () => {
    assert.ok(root.startsWith(path.join(os.tmpdir(), 'trashvoid-cleanup-complete-')))
    await fs.rm(root, { recursive: true, force: true })
  })
  return root
}
function measurement(root, extra = {}) {
  return { id: 'fixture', name: '测试缓存', root, type: 'cache', cleanupCandidate: true,
    safeCleanup: true, risk: 'safe', ruleRisk: 'safe', ruleId: 'fixture.cache',
    cleanupOperation: 'delete-children', ...extra }
}

test('Unreadable subdirectories and disappearing files do not hide later siblings', async t => {
  const root = await fixture(t)
  await fs.mkdir(path.join(root, '0-denied'))
  await fs.mkdir(path.join(root, '1-readable'))
  await fs.writeFile(path.join(root, 'vanished.tmp'), 'gone')
  await fs.writeFile(path.join(root, '1-readable', 'kept.tmp'), 'visible')
  const io = {
    readdir: async (target, options) => {
      if (path.basename(target) === '0-denied') throw Object.assign(new Error('denied'), { code: 'EACCES' })
      return fs.readdir(target, options)
    },
    lstat: async (target, options) => {
      if (path.basename(target) === 'vanished.tmp') throw Object.assign(new Error('gone'), { code: 'ENOENT' })
      return fs.lstat(target, options)
    }
  }
  const result = await collectCleanupEntries([measurement(root)], { protectedRoots: [], safeRoots: [root] }, null, null, { fs: io })
  assert.deepEqual(result.entries.map(item => item.name), ['kept.tmp'])
  assert.equal(result.truncations[0].reason, 'unreadable')
  assert.equal(result.truncations[0].unreadableCount, 1)
})

test('Result-memory protection still traverses and counts omitted files and can cancel', async t => {
  const root = await fixture(t)
  await Promise.all(Array.from({ length: 12 }, (_, i) => fs.writeFile(path.join(root, i + '.tmp'), 'cache')))
  const result = await collectCleanupEntries([measurement(root)], { protectedRoots: [], safeRoots: [root] }, null, null, { maxEntries: 3 })
  assert.equal(result.entries.length, 3)
  assert.equal(result.statistics[0].matchedFiles, 12)
  assert.equal(result.statistics[0].matchedBytes, 60)
  assert.equal(result.truncations[0].omitted, 9)
  assert.equal(result.truncations[0].reason, 'result-limit')
  const controller = new AbortController()
  let count = 0
  await assert.rejects(collectCleanupEntries([measurement(root)], { protectedRoots: [], safeRoots: [root] }, controller.signal, null, {
    fs: { readdir: fs.readdir, lstat: async (...args) => { if (++count === 4) controller.abort(); return fs.lstat(...args) } }
  }), /cancelled/)
  assert.equal(count, 4)
})

test('System dump cleanup accepts only the exact aged diagnostic file', async t => {
  const root = await fixture(t), target = path.join(root, 'MEMORY.DMP')
  await fs.writeFile(target, 'dump')
  await fs.writeFile(path.join(root, 'MEMORY.DMP.bak'), 'backup')
  const old = new Date(Date.now() - 72 * 3600000)
  await fs.utimes(target, old, old)
  const rule = loadCleanupRules().find(r => r.id === 'windows.system-memory-dump')
  assert.equal(rule.risk, 'caution')
  assert.equal(validateRule(rule).id, rule.id)
  assert.deepEqual(await expandRuleTargets(rule, { WINDIR: root }), [target])
  assert.ok(ruleMatchesSample(rule, '%WINDIR%\\MEMORY.DMP'))
  assert.ok(!ruleMatchesSample(rule, '%WINDIR%\\MEMORY.DMP\\child.dmp'))
  for (const changed of [
    { ...rule, risk: 'safe' },
    { ...rule, minAgeHours: 1 },
    { ...rule, target: { ...rule.target, template: '%WINDIR%\\System32\\kernel32.dll' } }
  ]) assert.throws(() => validateRule(changed))
  const result = await collectCleanupEntries([measurement(target, { ruleId: rule.id, ruleRisk: 'caution', risk: 'caution',
    ruleMinAgeHours: 48, cleanupOperation: 'delete-file' })], { protectedRoots: [root], safeRoots: [] })
  assert.deepEqual(result.entries.map(item => item.name), ['MEMORY.DMP'])
  assert.equal(result.entries[0].risk, 'caution')
  await fs.utimes(target, new Date(), new Date())
  const recent = await collectCleanupEntries([measurement(target, { ruleMinAgeHours: 48, cleanupOperation: 'delete-file' })], { protectedRoots: [], safeRoots: [root] })
  assert.equal(recent.entries.length, 0)
})

test('Edge 155 cache compatibility keeps later versions and personal-data paths excluded', () => {
  const rules = loadCleanupRules().filter(r => r.id.startsWith('edge.'))
  assert.equal(rules.length, 4)
  for (const rule of rules) {
    assert.equal(evaluateRuleCompatibility(rule, '155.0.4283.45').status, 'supported')
    assert.equal(evaluateRuleCompatibility(rule, '156.0.0.1').status, 'out-of-range')
    assert.ok(rule.requiresSoftwareClosed && rule.processNames.includes('msedge.exe'))
    assert.ok(!ruleMatchesSample(rule, '%LOCALAPPDATA%\\Microsoft\\Edge\\User Data\\Default\\Cookies'))
  }
})

test('Cleanup reviews every safe item beyond 2000 and preserves private-file checks', async () => {
  const items = Array.from({ length: 2501 }, (_, i) => ({ id: String(i), name: i + '.tmp', path: 'C:\\Cache\\' + i + '.tmp',
    risk: 'safe', type: 'cache', itemKind: 'file', explanationKind: 'temporary-file' }))
  items.push({ id: 'private', name: 'wallet.dat', path: 'C:\\Cache\\wallet.dat', risk: 'safe', explanationKind: 'unknown' })
  let inspected = 0, engineCount = 0
  const deps = {
    lstat: async () => { inspected++; return { isFile: () => true, isSymbolicLink: () => false } },
    trashItem: async () => assert.fail('This test must not delete real files'),
    trashSafeItems: async rows => { engineCount = rows.length; return { count: rows.length, bytes: 0, failed: 0, results: [] } },
    listRunningProcessNames: async () => new Set(), listRunningServiceNames: async () => new Set()
  }
  const result = await trashReviewedItems(items, deps)
  assert.equal(engineCount, 2501)
  assert.equal(inspected, 2501)
  assert.equal(result.failed, 1)
  assert.equal(result.results[0].id, 'private')
  let gates = 0
  engineCount = 0
  const cancelled = await trashReviewedItems(items, deps, { shouldContinue: async () => ++gates < 2 })
  assert.equal(cancelled.status, 'cancelled')
  assert.equal(engineCount, 0)
})
