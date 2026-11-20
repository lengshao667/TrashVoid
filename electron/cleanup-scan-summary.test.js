const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { collectCleanupEntries } = require('./scanner')

test('Cleanup summary separates retention, filename scope, unreadable paths and runtime gates', async () => {
  const { cleanupScanNotes } = await import('../src/utils/cleanup-scan-summary.mjs')
  assert.deepEqual(cleanupScanNotes(), [])
  assert.deepEqual(cleanupScanNotes([{ tooNewFiles: -1, excludedByPattern: NaN, unreadableCount: 'unknown' }]), [])
  const notes = cleanupScanNotes([{ tooNewFiles: 3, excludedByPattern: 2, unreadableCount: 1, matchedFiles: 10, softwareRunning: true, servicesRunning: true, ruleCompatibilityStatus: 'unknown' }])
  assert.equal(notes.length, 6)
  assert.match(notes.join(' '), /3 个文件还没达到保留期限/)
  assert.match(notes.join(' '), /2 个文件不符合/)
  assert.match(notes.join(' '), /1 个位置无法读取/)
  assert.deepEqual(cleanupScanNotes([{ matchedFiles: 0, softwareRunning: true, ruleCompatibilityStatus: 'unknown' }]), [])
})

test('Grouped scan explanation keeps reasons separate and never sums overlapping checks into file totals', async () => {
  const { cleanupScanReport } = await import('../src/utils/cleanup-scan-summary.mjs')
  const report = cleanupScanReport({ candidateCount: 4, selectedCount: 2, readStatus: { unreadable: 3, permissions: 2 },
    rows: [{ ruleLabel: '缓存甲', preservedFiles: 3, ignoredFiles: 1, ignoredLocations: 1, tooNewFiles: 2, excludedByPattern: 3, unreadableCount: 2, matchedFiles: 4, softwareRunning: true },
      { ruleLabel: '缓存乙', unreadableCount: 2, matchedFiles: 4, servicesRunning: true, ruleCompatibilityStatus: 'unknown' }],
    truncations: [{ ruleLabel: '缓存甲', reason: 'unreadable', unreadableCount: 2 }] })
  assert.equal(report.hasUnreadable, true)
  assert.deepEqual(report.sections.map(section => section.key), ['candidates', 'preserved', 'outside', 'unreadable'])
  const text = JSON.stringify(report)
  assert.match(text, /有 4 个通过规则和用途检查的候选，当前选择 2 个/)
  assert.match(text, /整个扫描范围有 3 个位置未读取，其中 2 个是权限受限/)
  assert.doesNotMatch(text, /整个扫描范围有 4 个/)
  assert.match(text, /2 个用途需要保留/)
  assert.equal(report.sections.find(section => section.key === 'unreadable').items.length, 3, 'one whole-scope message and two per-rule messages, no duplicate truncation message')
})

test('Unknown or partial scope never claims an empty disk or a complete permission scan', async () => {
  const { cleanupScanReport } = await import('../src/utils/cleanup-scan-summary.mjs')
  const report = cleanupScanReport({ partial: true, candidateCount: 0, selectedCount: 0, rows: [{ unreadableCount: -1, tooNewFiles: NaN }] })
  assert.match(JSON.stringify(report), /不代表磁盘没有其他文件/)
  assert.match(JSON.stringify(report), /未完成的读取/)
  assert.equal(report.hasUnreadable, true)
  assert.deepEqual(cleanupScanReport().sections, [])
})

test('Real traversal counts new and out-of-pattern files without adding them to the manifest', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'trashvoid-cleanup-summary-'))
  t.after(async () => {
    assert.equal(path.dirname(root), os.tmpdir())
    assert.ok(path.basename(root).startsWith('trashvoid-cleanup-summary-'))
    await fs.rm(root, { recursive: true, force: true })
  })
  for (const name of ['old.tmp', 'new.tmp', 'keep.docx']) await fs.writeFile(path.join(root, name), 'fixture')
  const oldTime = new Date(Date.now() - 2 * 86400000)
  await fs.utimes(path.join(root, 'old.tmp'), oldTime, oldTime)
  const result = await collectCleanupEntries([{ id: 'fixture', root, name: '测试缓存', type: 'cache', risk: 'safe', ruleRisk: 'safe', cleanupCandidate: true, ruleId: 'fixture', cleanupOperation: 'delete-matches', includePatterns: ['*.tmp'], ruleMinAgeHours: 24, softwareRunning: true, servicesRunning: true, ruleCompatibilityStatus: 'unknown' }], { safeRoots: [root], protectedRoots: [] })
  assert.deepEqual(result.entries.map(item => item.name), ['old.tmp'])
  assert.equal(result.statistics[0].tooNewFiles, 1)
  assert.equal(result.statistics[0].excludedByPattern, 1)
  assert.equal(result.statistics[0].scannedFiles, 3)
  assert.equal(result.statistics[0].softwareRunning, true)
  assert.equal(result.statistics[0].servicesRunning, true)
  assert.equal(result.statistics[0].ruleCompatibilityStatus, 'unknown')
})

test('Ordinary scanning records ignored locations without reading them and separates preserved files', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'qa-scan-reasons-')), ignored = path.join(root, 'ignored')
  t.after(async () => { assert.equal(path.dirname(root), os.tmpdir()); await fs.rm(root, { recursive: true, force: true }) })
  await fs.mkdir(ignored); await fs.writeFile(path.join(ignored, 'private.tmp'), 'private fixture')
  for (const name of ['old.tmp', 'photo.jpg']) { const target = path.join(root, name), old = new Date(Date.now() - 10 * 86400000); await fs.writeFile(target, 'fixture'); await fs.utimes(target, old, old) }
  const measurement = { id: 'fixture', root, name: '测试缓存', type: 'cache', cleanupCandidate: true, risk: 'safe', ruleRisk: 'safe', ruleId: 'fixture', ruleMinAgeHours: 24 }
  const result = await collectCleanupEntries([measurement], { safeRoots: [root], protectedRoots: [] }, null, null, { exclusions: [{ path: ignored }], fs: { lstat: fs.lstat, readdir: async (target, options) => { assert.notEqual(target, ignored); return fs.readdir(target, options) } } })
  assert.equal(result.statistics[0].ignoredLocations, 1)
  assert.equal(result.statistics[0].preservedFiles, 1)
  assert.equal(result.statistics[0].eligibleFiles, 1)
  const skipped = await collectCleanupEntries([measurement], {}, null, null, { exclusions: [{ path: root }], fs: { readdir: async () => { throw Error('ignored root must not be read') } } })
  assert.equal(skipped.statistics[0].ignoredLocations, 1)
  assert.equal(skipped.statistics[0].scannedFiles, 0)
})

test('Ordinary cleanup scan protects ignored files and folders without hiding similarly named siblings', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'qa-scan-ignored-index-'))
  t.after(async () => { assert.equal(path.dirname(root), os.tmpdir()); await fs.rm(root, { recursive: true, force: true }) })
  const ignoredDirectory = path.join(root, 'ignored'), ignoredFile = path.join(root, 'ignored.tmp')
  await fs.mkdir(ignoredDirectory)
  await Promise.all(['ignored.tmp', 'ignored-sibling.tmp'].map(name => fs.writeFile(path.join(root, name), 'fixture')))
  const measurement = { id: 'fixture', root, name: '缓存', type: 'cache', cleanupCandidate: true, risk: 'safe', ruleRisk: 'safe', ruleId: 'fixture', cleanupOperation: 'delete-matches', includePatterns: ['*.tmp'] }
  const result = await collectCleanupEntries([measurement], { safeRoots: [root], protectedRoots: [] }, null, null, {
    exclusions: [{ path: ignoredDirectory }, { path: ignoredFile }],
    fs: { readdir: async (target, options) => { assert.notEqual(target, ignoredDirectory); return fs.readdir(target, options) },
      lstat: async (target, options) => { assert.notEqual(target, ignoredFile); return fs.lstat(target, options) } }
  })
  assert.deepEqual(result.entries.map(item => item.name), ['ignored-sibling.tmp'])
  assert.equal(result.statistics[0].ignoredFiles, 1)
  assert.equal(result.statistics[0].ignoredLocations, 1)
})

test('Each cleanup group carries the consequence of deleting it', async () => {
  const { cleanupGroupImpact, cleanupGroupReason } = await import('../src/utils/cleanup-scan-summary.mjs')
  assert.equal(cleanupGroupImpact({ ruleResult: '不会删除收藏夹和密码，网页第一次打开会慢一点。' }), '不会删除收藏夹和密码，网页第一次打开会慢一点。')
  assert.equal(cleanupGroupImpact({ ruleResult: '   ' }), '')
  assert.equal(cleanupGroupImpact({}), '')
  // Reasons tell you why part of the group is held back; the impact says what
  // deleting it costs. One must not borrow the other's wording.
  const row = { ruleResult: '不会删除收藏夹。', tooNewFiles: 2, softwareRunning: true }
  assert.equal(cleanupGroupImpact(row), '不会删除收藏夹。')
  assert.doesNotMatch(cleanupGroupReason(row), /不会删除收藏夹/)
})
