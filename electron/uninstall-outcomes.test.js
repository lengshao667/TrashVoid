const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { createApplicationUninstaller } = require('./application-uninstaller')
const record = { id: 'fixture', name: 'Fixture', registryKey: 'HKCU\\Fixture', location: 'D:\\Fixture', uninstallCommand: '"D:\\Fixture\\remove.exe"' }
const tick = () => new Promise(resolve => setImmediate(resolve))
test('Disappearing registration cannot turn a failed or cancelled uninstall into a successful removal', async () => {
  for (const execution of [{ exitCode: 1603 }, { exitCode: 1602 }, { launchError: true, cancelled: true }, {}]) {
    let records = [record]
    const service = createApplicationUninstaller({ listRegisteredApps: async () => records, listWindowsAppxApps: async () => [],
      inspectExecutable: async () => null, planOptions: { exists: async () => true },
      launch: async () => { records = []; return execution } })
    const preview = await service.prepare(record, 1), job = await service.execute(preview.token, 1)
    await tick()
    const result = await service.status(job.id, 1)
    assert.equal(result.state, 'unconfirmed')
    assert.equal(result.canInspectRemainder, false)
    await assert.rejects(service.remainder(job.id, 1), /确认卸载/)
  }
})
test('A partial display catalog is not proof of removal and restart requirements survive a lookup failure', async () => {
  const service = createApplicationUninstaller({ listRegisteredApps: async () => [record], listRegisteredIdentities: async () => { throw Error('source unavailable') },
    listWindowsAppxApps: async () => [], inspectExecutable: async () => null, planOptions: { exists: async () => true }, launch: async () => ({ exitCode: 3010 }) })
  const preview = await service.prepare(record, 1), job = await service.execute(preview.token, 1)
  await tick()
  const result = await service.status(job.id, 1)
  assert.equal(result.state, 'unconfirmed'); assert.equal(result.restartRequired, true)
  assert.match(result.message, /无法读取安装登记/)
})
test('Native uninstaller replacement after confirmation is rejected before process launch', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'tv-uninstall-stamp-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  const executable = path.join(root, 'remove.exe'); await fs.writeFile(executable, 'original fixture')
  const app = { ...record, location: root, uninstallCommand: '"' + executable + '"' }
  let launches = 0
  const service = createApplicationUninstaller({ listRegisteredApps: async () => [app], listWindowsAppxApps: async () => [], launch: async () => { launches++; return { exitCode: 0 } } })
  const preview = await service.prepare(app, 1)
  await fs.writeFile(executable, 'replaced fixture')
  await assert.rejects(service.execute(preview.token, 1), /卸载程序.*变化/)
  assert.equal(launches, 0)
})
