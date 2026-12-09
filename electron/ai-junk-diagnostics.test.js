const assert = require('node:assert/strict')
const test = require('node:test')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { scanDiagnosticCandidates, diagnosticPromptLines, prioritizeDiagnostics } = require('./ai-junk-diagnostics')
const { buildCacheDiscoveryPrompt, extractJsonArray, parseAndValidateAiDiscoveryReply } = require('./ai-cache-discovery')

test('finds only old diagnostics in bounded app folders, never reads or sends contents or names', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'tv-diagnostic-test-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  const now = Date.now()
  async function fixture(relative, old = true) {
    const file = path.join(root, ...relative.split('/'))
    await fs.mkdir(path.dirname(file), { recursive: true })
    await fs.writeFile(file, Buffer.alloc(2 * 1024 * 1024, 'private-fixture-content'))
    if (old) {
      const date = new Date(now - 33 * 86400000)
      await fs.utimes(file, date, date)
    }
    return file
  }
  await fixture('CrashDumps/PrivateApp.exe.8844.dmp')
  await fixture('CrashDumps/PrivateApp.exe.9922.dmp', false)
  const kept = await fixture('PrivateApp/Logs/private.log.1')
  const excluded = await fixture('PrivateApp/Logs/ignore.log.2')
  await fixture('PrivateApp/Logs/current.log')
  await fixture('PrivateApp/Logs/account.db')
  await fixture('OtherApp/Logs/unregistered.log.1')
  await fs.link(kept, path.join(root, 'PrivateApp', 'Logs', 'linked.log.9'))
  // This pair is hard-linked and skipped; a separate rotated log remains eligible.
  await fixture('PrivateApp/Logs/actual.log.3')
  const items = await scanDiagnosticCandidates({
    environment: { LOCALAPPDATA: root },
    installedApps: [{ name: 'Private App' }],
    exclusions: [{ path: excluded }],
    now
  })
  assert.deepEqual(items.map(item => [item.kind, item.fileCount]), [['crash-dump', 1], ['rotated-log', 1]])
  const prompt = buildCacheDiscoveryPrompt([], diagnosticPromptLines(items))
  assert.match(prompt, /"kind":"rotated-log"/)
  assert.match(prompt, /"kind":"crash-dump"/)
  assert.doesNotMatch(prompt, /PrivateApp|8844|actual\.log|private-fixture-content|tv-diagnostic-test-/)
  const signal = AbortSignal.abort()
  await assert.rejects(scanDiagnosticCandidates({ environment: { LOCALAPPDATA: root }, signal }), { name: 'AbortError' })
})

test('diagnostic review can only rank local rows and cannot approve a cleanup rule', () => {
  const items = [{ id: 'd1', bytes: 2 }, { id: 'd2', bytes: 1 }]
  const reply = extractJsonArray('[{"id":"d1","priority":"review"},{"id":"d1","priority":"review"},{"id":"d2","priority":"review","approve":true,"directory":"fake"},{"id":"d777","priority":"review"}]').items
  assert.deepEqual(prioritizeDiagnostics(items, reply), [{ id: 'd2', bytes: 1, priority: 'review' }, { id: 'd1', bytes: 2, priority: '' }])
  assert.deepEqual(parseAndValidateAiDiscoveryReply(JSON.stringify(reply), []), { approved: [], rejected: [] })
})
