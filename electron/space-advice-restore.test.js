const test = require('node:test')
const assert = require('node:assert/strict')
const { createAdviceRestorer } = require('./space-advice-restorer')
const { advicePreferenceKey } = require('./space-advice-preferences')
const { fileIdentity } = require('./file-operation-guard')

function fixture({ record, existing = [], apps = [] } = {}) {
  const now = Date.UTC(2026, 9, 10), target = 'C:\\Users\\Tester\\Downloads\\video.mp4'
  record ||= { name: 'video.mp4', path: target, itemType: 'file' }
  record = { ...record, key: advicePreferenceKey(record) }
  const state = { records: [record], reads: 0, clock: now, failure: null,
    context: { apps: [], exclusions: [] }, apps, enrich: async rows => rows,
    stat: { size: 500 * 1024 ** 2, mtimeMs: now - 90 * 86400000, ctimeMs: now - 86400000, dev: 1, ino: 33, nlink: 1, isFile: () => true } }
  const manifest = { ownerId: 7, drive: 'C:', expiresAt: now + 1800000, items: existing }
  const manifests = new Map([['scan-token', manifest]])
  const restore = createAdviceRestorer({ manifests, now: () => state.clock,
    preferences: { list: async () => structuredClone(state.records), restore: async key => { state.records = state.records.filter(item => item.key !== key); return structuredClone(state.records) } },
    loadApps: async () => state.apps, loadContext: async () => state.context, enrich: rows => state.enrich(rows),
    inspect: async file => { assert.equal(file, record.path); state.reads++; if (state.failure) throw state.failure; return { stat: state.stat } } })
  return { record, state, manifest, manifests, restore: (token = 'scan-token', owner = 7) => restore(record.key, token, owner), invoke: restore }
}

test('a kept file omitted by the last scan is immediately rechecked and added to its current manifest', async () => {
  const f = fixture(), reply = await f.restore(), rows = reply.groups.flatMap(group => group.items)
  assert.equal(reply.status, 'restored'); assert.deepEqual(reply.records, []); assert.equal(f.state.reads, 1)
  assert.equal(rows.length, 1); assert.equal(rows[0].path, f.record.path); assert.equal(rows[0].preferenceKey, f.record.key)
  assert.equal(f.manifest.items[0].id, rows[0].id); assert.equal(f.manifest.items[0].canTrash, true)
  assert.equal(f.manifest.items[0].mtimeMs, f.state.stat.mtimeMs)
  assert.deepEqual(f.manifest.items[0].fileIdentity, fileIdentity(f.state.stat))
})
test('an existing recommendation keeps its ID but never reuses old size or metadata', async () => {
  const f = fixture()
  f.manifest.items.push({ id: 'original-id', preferenceKey: f.record.key, path: f.record.path, bytes: 1, mtimeMs: 1, kept: true })
  const reply = await f.restore(), row = reply.groups.flatMap(group => group.items)[0]
  assert.equal(row.id, 'original-id'); assert.equal(row.bytes, f.state.stat.size)
  assert.equal(f.manifest.items.length, 1); assert.equal(f.manifest.items[0].kept, false)
})
test('missing, shrunken, app-owned and newly protected files are not revived from stale recommendation data', async () => {
  for (const mode of ['missing', 'small', 'owned', 'excluded', 'directory', 'incomplete', 'enriched-protection']) {
    const f = fixture()
    f.manifest.items.push({ id: 'stale-id', preferenceKey: f.record.key, path: f.record.path, kept: true, canTrash: true })
    if (mode === 'missing') f.state.failure = Object.assign(Error('missing'), { code: 'ENOENT' })
    if (mode === 'small') f.state.stat.size = 100
    if (mode === 'owned') { f.state.apps = [{ location: 'C:\\Users\\Tester\\Downloads' }]; f.state.context.apps = f.state.apps }
    if (mode === 'excluded') f.state.context.exclusions = [{ path: f.record.path }]
    if (mode === 'directory') f.state.stat.isFile = () => false
    if (mode === 'incomplete') f.state.context.apps = null
    if (mode === 'enriched-protection') f.state.enrich = async rows => rows.map(row => ({ ...row, preserve: true, explanationKind: 'game-save', roleKind: 'game-save' }))
    const reply = await f.restore()
    assert.equal(reply.status, 'not-recommended', mode); assert.deepEqual(reply.groups, [], mode)
    assert.deepEqual(f.manifest.items, [], mode); assert.deepEqual(f.state.records, [], mode)
    if (mode === 'missing') assert.match(reply.message, /已不存在/)
  }
})
test('a restored app is looked up by current identity and excluded if it becomes a managed component', async () => {
  const app = { id: 'editor', name: 'Editor', location: 'C:\\Apps\\Editor', bytes: 600 * 1024 ** 2, uninstallAvailable: true }
  const f = fixture({ record: { ...app, path: app.location, itemType: 'app' }, apps: [app] })
  const reply = await f.restore()
  assert.equal(reply.status, 'restored'); assert.equal(reply.groups[0].items[0].action, 'uninstall'); assert.equal(f.state.reads, 0)
  const managed = fixture({ record: { ...app, path: app.location, itemType: 'app' }, apps: [{ ...app, systemComponent: true }] })
  assert.equal((await managed.restore()).status, 'not-recommended')
})
test('expired snapshots do not acquire new permissions and foreign snapshots cannot change preferences', async () => {
  const expired = fixture(); expired.manifest.expiresAt = expired.state.clock
  assert.equal((await expired.restore()).status, 'needs-scan'); assert.equal(expired.state.reads, 0)
  const foreign = fixture()
  await assert.rejects(foreign.restore('scan-token', 8), /其他页面/)
  assert.equal(foreign.state.records.length, 1); assert.equal(foreign.state.reads, 0)
  await assert.rejects(foreign.invoke('../file', 'scan-token', 7), /无效/)
})
test('a scan replacement during lookup cannot inject restored rows into the newer scan', async () => {
  const f = fixture(), next = { ownerId: 7, drive: 'C:', expiresAt: f.state.clock + 1800000, items: [] }
  f.state.enrich = async rows => { f.manifests.set('scan-token', next); return rows }
  assert.equal((await f.restore()).status, 'needs-scan'); assert.deepEqual(next.items, [])
})
test('restoring records from another disk and older callers remains explicit and does not read unrelated files', async () => {
  const f = fixture({ record: { name: 'other.mp4', path: 'D:\\Downloads\\other.mp4', itemType: 'file' } })
  assert.equal((await f.restore()).status, 'other-drive'); assert.equal(f.state.reads, 0)
  const legacy = fixture(); assert.deepEqual(await legacy.restore(null), []); assert.equal(legacy.state.reads, 0)
})
test('restored UI advice replaces only the matching key and preserves updated rows across navigation snapshots', async () => {
  const { mergeRestoredAdvice } = await import('../src/utils/space-advice-restore.mjs')
  const initial = { candidateNotice: 'scope', groups: [{ key: 'confirm', items: [{ id: 'old', preferenceKey: 'restored-key', bytes: 1 }, { id: 'other', preferenceKey: 'other-key', bytes: 2 }] }], keptItems: [] }
  const reply = { key: 'restored-key', records: [], groups: [{ key: 'confirm', items: [{ id: 'fresh', preferenceKey: 'restored-key', bytes: 5 }] }] }
  const next = mergeRestoredAdvice(initial, reply)
  assert.deepEqual(next.groups[0].items.map(item => item.id), ['fresh', 'other']); assert.equal(next.groups[0].bytes, 7)
  assert.equal(initial.groups[0].items[0].id, 'old'); assert.equal(next.candidateNotice, 'scope')
  const missing = mergeRestoredAdvice(next, { key: 'restored-key', groups: [], records: [] })
  assert.deepEqual(missing.groups[0].items.map(item => item.id), ['other'])
})
