const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const path = require('node:path')
const { execFile } = require('node:child_process')
const { promisify } = require('node:util')
const { expectedRuntime, assertRuntime } = require('../scripts/verify-runtime-integrity.cjs')
const { applyFusesToBuffer } = require('../scripts/after-pack-fuses.cjs')
const { requiredCheckSteps } = require('../scripts/release-check.cjs')

test('Packaged Electron starts with intact ASAR and rejects altered header or payload', { skip: process.platform !== 'win32', timeout: 90000 }, async () => {
  const { stdout } = await promisify(execFile)(process.execPath, [path.join(__dirname, '../scripts/verify-asar-integrity-fixture.cjs')], { windowsHide: true, timeout: 60000 })
  const result = JSON.parse(stdout.trim())
  assert.equal(result.passed, true); assert.equal(result.alteredPayloadBlocked, true); assert.equal(result.alteredHeaderBlocked, true)
})

test('Runtime verification accepts only the exact trusted Electron plus current ASAR integrity bytes', async () => {
  const original = await fs.readFile(path.join(__dirname, '../node_modules/electron/dist/electron.exe'))
  const headers = { 'resources\\app.asar': 'a'.repeat(64), 'resources\\default_app.asar': 'b'.repeat(64) }
  const expected = await applyFusesToBuffer(expectedRuntime(original, headers))
  assert.doesNotThrow(() => assertRuntime(expected, expected))
  assert.throws(() => assertRuntime(expected, original), /停止更新/)
  const modified = Buffer.from(expected)
  const pe = modified.readUInt32LE(0x3c)
  const sections = pe + 24 + modified.readUInt16LE(pe + 20)
  const code = modified.readUInt32LE(sections + 20)
  modified[code] ^= 1
  assert.throws(() => assertRuntime(expected, modified), /停止更新/)
  modified[code] ^= 1
  const integrity = modified.indexOf(Buffer.from('a'.repeat(64)))
  assert.ok(integrity > 0)
  modified[integrity] = 99
  assert.throws(() => assertRuntime(expected, modified), /停止更新/)
  modified[integrity] = 97
  modified[pe + 8] ^= 1
  assert.throws(() => assertRuntime(expected, modified), /停止更新/)
  assert.throws(() => assertRuntime(expected, Buffer.concat([expected, Buffer.from('unexpected overlay')])), /停止更新/)
  assert.throws(() => assertRuntime(expected, expected.subarray(0, expected.length - 1)), /停止更新/)
})

test('Both delivery profiles, final setup and updater require exact runtime verification', async () => {
  for (const profile of ['full', 'loading-runner']) assert.ok(requiredCheckSteps(profile).includes('packaged-runtime-integrity'))
  const delivery = await fs.readFile(path.join(__dirname, '../scripts/deliver.cjs'), 'utf8')
  const updater = await fs.readFile(path.join(__dirname, '../scripts/update-complete-install.ps1'), 'utf8')
  assert.match(delivery, /verify-runtime-integrity\.cjs/)
  assert.match(updater, /verify-runtime-integrity\.cjs/)
  assert.match(updater, /Assert-PlainPath \$runtimeSource/)
})
