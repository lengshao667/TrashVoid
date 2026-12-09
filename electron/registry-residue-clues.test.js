const test = require('node:test')
const assert = require('node:assert/strict')
const { classifyRegistryClues } = require('./registry-residue-clues')
const missing = Object.assign(Error('not found'), { code: 'ENOENT' })
const directory = { isDirectory: () => true, isSymbolicLink: () => false }
const record = { name: 'Fixture Tool', location: 'D:\\OldApps\\Fixture' }
const startup = { source: 'startup', name: 'Fixture', key: 'HKEY_CURRENT_USER\\Software\\Run', target: record.location + '\\fixture.exe' }
const options = {
  registered: [], tracked: [{record}], catalogue: [],
  filesystem: { lstat: async p => { if (p.endsWith('.exe')) throw missing; return directory } },
  storageProbe: async p => p.endsWith('.exe') ? { allowed: false, code: 'ENOENT' } : { allowed: true }
}
test('only records a missing target with an owner and never offers a cleanup action', async () => {
  const snapshot = { rows: [startup, startup, {...startup, source: 'unknown'}, {...startup, target: 'D:\\Unknown\\x.exe'},
    {...startup, target: 'E:\\OldApps\\Fixture\\fixture.exe'}, {...startup, target: record.location + '\\fixture.exe --flag'}], fixedDrives: ['D:\\'] }
  const out = await classifyRegistryClues(snapshot, options)
  assert.equal(out.items.length, 1)
  assert.equal(out.items[0].owner, record.name)
  assert.equal(out.items[0].selectable, false)
  assert.equal(out.token, undefined)
})
test('registered or unreadable, linked, excluded and still-existing targets do not qualify', async () => {
  const snapshot = { rows: [startup], fixedDrives: ['D:\\'] }
  for (const extra of [
    { registered: [record] },
    { exclusions: [{ path: record.location }] },
    { storageProbe: async () => ({ allowed: false, code: 'EACCES' }) },
    { filesystem: { lstat: async p => p === record.location ? { isDirectory: () => true, isSymbolicLink: () => true } : directory } },
    { storageProbe: async () => ({ allowed: true }), filesystem: { lstat: async () => directory } }
  ]) assert.deepEqual((await classifyRegistryClues(snapshot, {...options, ...extra})).items, [])
})
test('filters by known alias, honors output limits and supports cancellation', async () => {
  const snapshot = { rows: [startup, {...startup,name:'other'}], fixedDrives: ['D:\\'] }
  const result = await classifyRegistryClues(snapshot, {...options, tracked: [], limit: 1, catalogue: [['fixture', 'Fixture Tool']]})
  assert.equal(result.items[0].owner,'Fixture Tool')
  assert.equal(result.partial,true)
  await assert.rejects(classifyRegistryClues(snapshot, {...options, signal: AbortSignal.abort()}), { name: 'AbortError' })
})
