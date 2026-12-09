const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { loadAlertSettings, saveAlertSettings, spaceAlertStatus, normalizeDrive, loginStartupSettings, migrateLoginStartup, LOGIN_TRAY_ARGUMENT } = require('./space-alert')

test('Login startup is opt-in and registers the tray argument for the installed executable', () => {
  const executable = 'D:\\Download\\TrashVoid\\TrashVoid.exe'
  let entry, writes = 0
  const app = {
    getLoginItemSettings(options) {
      assert.deepEqual(options, { path: executable, args: [LOGIN_TRAY_ARGUMENT] })
      return { launchItems: entry ? [entry] : [] }
    },
    setLoginItemSettings(options) {
      assert.equal(options.path, executable)
      assert.deepEqual(options.args, [LOGIN_TRAY_ARGUMENT])
      assert.equal(options.name, 'com.trashvoid.app')
      entry = options.openAtLogin ? { ...options, scope: 'user', enabled: options.enabled ?? true } : null
      writes++
    }
  }
  const installed = { available: true, executable }
  assert.deepEqual(loginStartupSettings(app, installed), { available: true, enabled: false })
  migrateLoginStartup(app, installed)
  assert.throws(() => loginStartupSettings(app, { ...installed, available: false }, true), /已安装/)
  assert.throws(() => loginStartupSettings(app, installed, undefined), /无效/)
  assert.equal(writes, 0)
  assert.equal(loginStartupSettings(app, installed, true).enabled, true)
  assert.equal(loginStartupSettings(app, installed, false).enabled, false)
  assert.equal(writes, 2)

  for (const enabled of [false, true]) {
    entry = { name: 'com.trashvoid.app', path: executable.toLowerCase(), scope: 'user', args: [], enabled }
    migrateLoginStartup(app, installed)
    assert.deepEqual(entry.args, [LOGIN_TRAY_ARGUMENT])
    assert.equal(loginStartupSettings(app, installed).enabled, enabled)
    migrateLoginStartup(app, installed)
  }
  assert.equal(writes, 4, 'each legacy entry is rewritten once without changing activation')

  entry = { name: 'Other startup entry', path: executable, scope: 'user', args: [], enabled: true }
  migrateLoginStartup(app, installed)
  assert.equal(loginStartupSettings(app, installed).enabled, false)
  assert.equal(writes, 4, 'an independently managed startup entry is left alone')
})

test('Space alerts default to on at 20 GB and survive a round trip', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'tv-alert-'))
  assert.deepEqual(await loadAlertSettings(dir), { enabled: true, thresholdGb: 20, drive: 'C:' })
  assert.deepEqual(await saveAlertSettings(dir, { enabled: false, thresholdGb: 5, drive: 'd:' }), { enabled: false, thresholdGb: 5, drive: 'D:' })
  assert.deepEqual(await loadAlertSettings(dir), { enabled: false, thresholdGb: 5, drive: 'D:' })
  assert.deepEqual(await saveAlertSettings(dir, { thresholdGb: -3, drive: 'not-a-drive' }), { enabled: true, thresholdGb: 20, drive: 'C:' })
})

test('The reminder fires only when free space falls below the threshold', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'tv-alert-'))
  await saveAlertSettings(dir, { enabled: true, thresholdGb: 10 })
  const statfs = (bytes) => async () => ({ bavail: bytes / 4096, bsize: 4096 })
  const low = await spaceAlertStatus({ directory: dir, statfs: statfs(6 * 1024 ** 3) })
  assert.equal(low.triggered, true)
  const plenty = await spaceAlertStatus({ directory: dir, statfs: statfs(60 * 1024 ** 3) })
  assert.equal(plenty.triggered, false)
  await saveAlertSettings(dir, { enabled: false, thresholdGb: 10 })
  const off = await spaceAlertStatus({ directory: dir, statfs: statfs(1 * 1024 ** 3) })
  assert.equal(off.triggered, false)
})

test('The reminder follows the chosen drive and rejects junk letters', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'tv-alert-'))
  assert.equal(normalizeDrive('d'), 'D:')
  assert.equal(normalizeDrive(' E: '), 'E:')
  assert.equal(normalizeDrive(''), 'C:')
  assert.equal(normalizeDrive('Z:\Windows'), 'C:')
  await saveAlertSettings(dir, { enabled: true, thresholdGb: 10, drive: 'D:' })
  const seen = []
  const statfs = async (drive) => { seen.push(drive); return { bavail: 2 * 1024, bsize: 1024 } }
  const status = await spaceAlertStatus({ directory: dir, statfs: statfs })
  assert.equal(status.drive, 'D:')
  assert.deepEqual(seen, ['D:'])
  const explicit = await spaceAlertStatus({ directory: dir, drivePath: 'E:', statfs: statfs })
  assert.equal(explicit.drive, 'E:')
})
