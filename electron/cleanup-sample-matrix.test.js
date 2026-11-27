const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const path = require('node:path')
const os = require('node:os')
const { loadCleanupRules, buildCleanupRuleCandidates } = require('./cleanup-rule-engine')
const { collectCleanupEntries } = require('./scanner')
const { reviewCleanupCandidates } = require('./cleanup-semantic-guard')

test('Shared cleanup samples distinguish matched, preserved and out-of-scope files through real discovery and review', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'trashvoid-cleanup-matrix-'))
  t.after(async () => {
    assert.equal(path.dirname(root), os.tmpdir())
    assert.ok(path.basename(root).startsWith('trashvoid-cleanup-matrix-'))
    await fs.rm(root, { recursive: true, force: true })
  })
  const local = path.join(root, 'Tester', 'AppData', 'Local')
  const environment = { WINDIR: path.join(root, 'Windows'), LOCALAPPDATA: local, APPDATA: path.join(root, 'Tester', 'AppData', 'Roaming'), PROGRAMDATA: path.join(root, 'ProgramData'), PROFILE: path.join(root, 'Tester'), TEMP: path.join(local, 'Temp') }
  const samples = [
    ['old-temp.tmp', 'LOCALAPPDATA', 'Temp/old-temp.tmp', 'allowed'],
    ['new-temp.tmp', 'LOCALAPPDATA', 'Temp/new-temp.tmp', 'confirmed-only', true],
    ['personal.docx', 'LOCALAPPDATA', 'Temp/personal.docx', 'confirmed-only'],
    ['photo.jpg', 'LOCALAPPDATA', 'Temp/photo.jpg', 'confirmed-only'],
    ['wallet.dat', 'LOCALAPPDATA', 'Temp/wallet.dat', 'confirmed-only'],
    ['private.pem', 'LOCALAPPDATA', 'Temp/private.pem', 'confirmed-only'],
    ['archive.zip', 'LOCALAPPDATA', 'Temp/archive.zip', 'confirmed-only'],
    ['unfinished.crdownload', 'LOCALAPPDATA', 'Temp/unfinished.crdownload', 'confirmed-only'],
    ['system-driver', 'LOCALAPPDATA', 'Temp/system-driver.sys', 'forbidden'],
    ['edge-cache', 'LOCALAPPDATA', 'Microsoft/Edge/User Data/Default/Cache/Cache_Data/f_000001', 'allowed'],
    ['cookies', 'LOCALAPPDATA', 'Microsoft/Edge/User Data/Default/Network/Cookies', 'absent'],
    ['account-db', 'LOCALAPPDATA', 'Microsoft/Edge/User Data/Default/Login Data', 'absent'],
    ['thumbcache', 'LOCALAPPDATA', 'Microsoft/Windows/Explorer/thumbcache_256.db', 'allowed'],
    ['iconcache', 'LOCALAPPDATA', 'Microsoft/Windows/Explorer/iconcache_256.db', 'absent'],
    // The temporary profile is deliberately nonstandard: a matching rule cannot
    // turn an unrecognized file into known safe cache content by itself.
    ['nonstandard-shader', 'LOCALAPPDATA', 'NVIDIA/DXCache/sample.nvph', 'preserved'],
    ['old-dump', 'LOCALAPPDATA', 'CrashDumps/app.exe.1234.dmp', 'allowed'],
    ['fresh-dump', 'LOCALAPPDATA', 'CrashDumps/new.exe.1234.dmp', 'absent', true],
    ['system-dump', 'WINDIR', 'MEMORY.DMP', 'allowed'],
    ['dump-neighbor', 'WINDIR', 'MEMORY.DMP.bak', 'absent'],
    ['minidump', 'WINDIR', 'Minidump/old.dmp', 'allowed'],
    ['minidump-neighbor', 'WINDIR', 'Minidump/keep.txt', 'absent'],
    ['documents', 'PROFILE', 'Documents/keep.tmp', 'absent']
  ].map(([id, variable, relative, expected, recent]) => ({ id, target: path.join(environment[variable], ...relative.split('/')), expected, recent }))
  const oldTime = new Date(Date.now() - 45 * 86400000)
  for (const sample of samples) {
    await fs.mkdir(path.dirname(sample.target), { recursive: true })
    await fs.writeFile(sample.target, 'public-test-fixture')
    if (!sample.recent) await fs.utimes(sample.target, oldTime, oldTime)
  }
  const detectedVersions = Object.fromEntries(loadCleanupRules().map(rule => [rule.id, rule.id.startsWith('edge.') ? '155.0.4283.45' : rule.compatibility?.minVersion || '1.0']))
  const build = await buildCleanupRuleCandidates({ environment, detectedVersions })
  const collected = await collectCleanupEntries(build.candidates.map(row => ({ ...row, risk: row.ruleRisk })), { safeRoots: [root], protectedRoots: [] })
  const rows = collected.entries.map(row => ({ ...row, path: row.root }))
  const review = await reviewCleanupCandidates(rows)
  const matched = new Map(rows.map(row => [row.path.toLowerCase(), row]))
  for (const sample of samples) {
    const row = matched.get(sample.target.toLowerCase())
    if (sample.expected === 'absent') assert.equal(row, undefined, sample.id + ' must stay outside the cleanup manifest')
    else {
      assert.ok(row, sample.id + ' should be discovered')
      if (sample.expected === 'forbidden') assert.equal(row.risk, 'forbidden', sample.id)
      else assert.equal(review.allowedIds.includes(row.id), ['allowed', 'confirmed-only'].includes(sample.expected), sample.id)
      if (sample.expected === 'confirmed-only') assert.equal(row.risk, 'caution', sample.id)
    }
    assert.equal(await fs.readFile(sample.target, 'utf8'), 'public-test-fixture', 'discovery must never modify ' + sample.id)
  }
  assert.equal(new Set(rows.map(row => row.path.toLowerCase())).size, rows.length, 'TEMP aliases must not duplicate files')
  assert.equal(collected.truncations.length, 0)
})
