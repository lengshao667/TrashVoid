const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { createAuditCache, workerAudit } = require('./audit-cache')
const snapshot = () => ({ version: 2, token: 'test-token', entries: [], groups: [], items: [], scannedAt: new Date().toISOString() })
async function fixture(t, scan) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'tv-audit-cache-'))
  const changes = []
  const cache = createAuditCache({ directory: root, exclusions: async () => [], scan, onChanged: value => changes.push(value), gate: { run: task => task() } })
  t.after(async () => { await cache.dispose(); await fs.rm(root, { recursive: true, force: true }) })
  return { root, cache, changes }
}

test('Concurrent refreshes share one scan; only the summary reaches the UI', async t => {
  let calls = 0
  const f = await fixture(t, async () => { calls++; return snapshot() })
  await Promise.all([f.cache.refresh('C:'), f.cache.refresh('C:')])
  assert.equal(calls, 1)
  assert.equal(f.changes.length, 1)
  assert.equal(f.changes[0].entries, undefined)
  assert.equal((await f.cache.read('C:')).token, 'test-token')
  assert.equal(await f.cache.read('D:'), null)
})

test('A failed refresh preserves the preceding complete snapshot', async t => {
  let fail = false
  const f = await fixture(t, async () => { if (fail) throw Error('unreadable'); return snapshot() })
  await f.cache.refresh('C:'); fail = true
  await assert.rejects(f.cache.refresh('C:'), /unreadable/)
  assert.equal((await f.cache.read('C:')).token, 'test-token')
  assert.deepEqual(await fs.readdir(f.root), ['quick-audit.json'])
})

test('Disabled scheduled work cannot publish a new snapshot', async t => {
  const f = await fixture(t, async () => snapshot())
  assert.equal(await f.cache.refresh('C:', { shouldContinue: async () => false }), null)
  assert.equal(await f.cache.read(), null)
  assert.equal(f.changes.length, 0)
})

test('Shutdown cancels the worker, waits for it, and publishes no incomplete file', async t => {
  let started
  const ready = new Promise(resolve => { started = resolve })
  const f = await fixture(t, (_options, signal) => new Promise((_resolve, reject) => {
    signal.addEventListener('abort', () => reject(Error('cancelled')), { once: true }); started()
  }))
  const pending = f.cache.refresh('C:')
  const failure = assert.rejects(pending, /cancelled/)
  await ready; await f.cache.dispose(); await failure
  assert.equal(await f.cache.read(), null)
  assert.equal(f.cache.busy(), false)
  await assert.rejects(f.cache.refresh('C:'), /正在退出/)
})

test('Invalidation disables stale lists without dropping their visible summary', async t => {
  const f = await fixture(t, async () => snapshot())
  await f.cache.refresh('C:'); await f.cache.invalidate()
  assert.equal((await f.cache.read()).stale, true)
  assert.equal(f.changes.at(-1).stale, true)
})

test('The real audit worker returns and exits using an isolated empty environment', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'tv-audit-worker-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  const profile = path.join(root, 'user'), local = path.join(profile, 'AppData', 'Local')
  const result = await workerAudit({ environment: { LOCALAPPDATA: local, APPDATA: path.join(profile, 'AppData', 'Roaming'),
    TEMP: path.join(local, 'Temp'), USERPROFILE: profile, WINDIR: path.join(root, 'Windows') } }, new AbortController().signal)
  assert.equal(result.version, 2)
  assert.equal(result.entries.length, 0)
})
