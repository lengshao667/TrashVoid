const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { loadScanSettings, saveScanSettings } = require('./scan-settings')

async function directory(t) {
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'tv-scan-settings-'))
  t.after(() => fs.rm(folder, { recursive: true, force: true }))
  return folder
}

test('A fresh profile retains the default legacy preference', async t => {
  const folder = await directory(t)
  assert.deepEqual(await loadScanSettings(folder), { elevated: true })
})

test('The saved scan preference survives a restart', async t => {
  const folder = await directory(t)
  assert.deepEqual(await saveScanSettings(folder, { elevated: false }), { elevated: false })
  assert.deepEqual(await loadScanSettings(folder), { elevated: false })
  assert.deepEqual(await saveScanSettings(folder, { elevated: true }), { elevated: true })
})

test('Only an explicit false disables the stored preference', async t => {
  const folder = await directory(t)
  assert.deepEqual(await saveScanSettings(folder, { elevated: 'no' }), { elevated: true })
  assert.deepEqual(await saveScanSettings(folder, {}), { elevated: true })
})

test('Cleanup no longer stores a permission choice', async t => {
  const folder = await directory(t)
  assert.deepEqual(await saveScanSettings(folder, { elevation: 'allow' }), { elevated: true })
  assert.deepEqual(await loadScanSettings(folder), { elevated: true })
})

test('A damaged settings file falls back to the safe default', async t => {
  const folder = await directory(t)
  await fs.writeFile(path.join(folder, 'scan-settings.json'), '{not json')
  assert.deepEqual(await loadScanSettings(folder), { elevated: true })
})
