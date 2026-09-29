const fs = require('node:fs/promises')
const path = require('node:path')
const os = require('node:os')
const assert = require('node:assert/strict')
const { randomUUID } = require('node:crypto')
const { execFile } = require('node:child_process')
const { promisify } = require('node:util')
const { createApplicationUninstaller } = require('../electron/application-uninstaller')
const exec = promisify(execFile)
const exists = target => fs.lstat(target).then(() => true, error => error.code === 'ENOENT' ? false : Promise.reject(error))
const specialArgument = 'literal & ; $() "quoted" tail\\'
async function main() {
  if (process.platform !== 'win32') throw Error('Native Windows verification requires Windows')
  const output = await fs.mkdtemp(path.join(os.tmpdir(), 'trashvoid-native-uninstall-'))
  const compiler = path.join(process.env.SystemRoot || 'C:\\Windows', 'Microsoft.NET/Framework64/v4.0.30319/csc.exe')
  const binary = path.join(output, 'fixture.exe')
  await exec(compiler, ['/nologo', '/target:winexe', '/out:' + binary, path.resolve('scripts/fixtures/NativeUninstaller.cs')], { windowsHide: true, timeout: 30000 })
  const results = []
  async function makeCase(name, mode = name) {
    const root = path.join(output, name); await fs.mkdir(root)
    const token = 'fixture ticket ' + randomUUID(), executable = path.join(root, 'uninstall.exe')
    await fs.copyFile(binary, executable); await fs.copyFile(binary, path.join(root, 'app.exe'))
    await fs.writeFile(path.join(root, '.fixture-token'), token)
    await fs.writeFile(path.join(root, 'registration.marker'), 'fixture-only catalog; not Windows registry')
    await fs.writeFile(path.join(root, 'engine.dll'), 'test residual engine A')
    await fs.writeFile(path.join(root, 'engine2.dll'), 'test residual engine B')
    await fs.writeFile(path.join(root, 'settings.json'), '{"keep":"personal fixture settings"}')
    const { quoteArgument } = require('../electron/application-uninstaller')
    const record = { id: token, name: 'TrashVoid Isolated Native Fixture ' + name, registryKey: 'HKCU\\TrashVoidFixture\\' + token,
      location: root, executablePath: path.join(root, 'app.exe'), uninstallCommand: [executable, mode, token, specialArgument].map(quoteArgument).join(' ') }
    return { root, token, executable, record }
  }
  for (const [mode, expected] of [['success', 'removed'], ['cancel', 'cancelled'], ['failure', 'failed'],
    ['reboot-kept', 'unconfirmed'], ['reboot-removed', 'removed'], ['cancel-removed', 'unconfirmed'], ['failure-removed', 'unconfirmed'], ['reboot-initiated', 'removed']]) {
    const sample = await makeCase(mode)
    const service = createApplicationUninstaller({ listRegisteredApps: async () => await exists(path.join(sample.root, 'registration.marker')) ? [sample.record] : [],
      listWindowsAppxApps: async () => [], inspectResidue: async (_record, _baseline, _owner, options) => options })
    const preview = await service.prepare(sample.record, 1)
    assert.equal(await exists(path.join(sample.root, 'arguments.txt')), false, 'preview never launches')
    const initial = await service.execute(preview.token, 1)
    const deadline = Date.now() + 30000
    let job = initial
    while (job.state === 'running' && Date.now() < deadline) { await new Promise(resolve => setTimeout(resolve, 25)); job = await service.status(initial.id, 1) }
    assert.equal(job.state, expected, mode)
    assert.equal(Boolean(job.restartRequired), mode.startsWith('reboot'), mode)
    const args = (await fs.readFile(path.join(sample.root, 'arguments.txt'), 'utf8')).replace(/^\uFEFF/, '').trimEnd().split(/\r?\n/)
    assert.deepEqual(args, [mode, sample.token, specialArgument], 'native argument quoting')
    assert.equal(await fs.readFile(path.join(sample.root, 'settings.json'), 'utf8'), '{"keep":"personal fixture settings"}')
    if (job.state !== 'removed') assert.equal(job.canInspectRemainder, false)
    else assert.equal((await service.remainder(job.id, 1)).restartRequired, mode.startsWith('reboot'))
    results.push({ mode, state: job.state, restartRequired: Boolean(job.restartRequired) })
  }
  const replaced = await makeCase('replaced', 'success')
  const replacementService = createApplicationUninstaller({ listRegisteredApps: async () => [replaced.record], listWindowsAppxApps: async () => [] })
  const preview = await replacementService.prepare(replaced.record, 1)
  await fs.appendFile(replaced.executable, 'fixture tampering')
  await assert.rejects(replacementService.execute(preview.token, 1), /卸载程序.*变化/)
  assert.equal(await exists(path.join(replaced.root, 'arguments.txt')), false)
  const recovery = await makeCase('isolated-app', 'success')
  await fs.writeFile(path.join(output, 'recovery-config.json'), JSON.stringify(recovery))
  const env = { ...process.env, TV_NATIVE_TEST_ROOT: output }; delete env.ELECTRON_RUN_AS_NODE
  const electron = path.resolve(require('../package.json').build.electronDist, 'electron.exe')
  for (const phase of ['clean', 'restore', 'retry-conflict']) {
    const child = await exec(electron, [path.resolve('scripts/fixtures/native-residue-main.cjs'), phase], { windowsHide: true, env, timeout: 60000, maxBuffer: 1024 * 1024 })
    const result = JSON.parse(child.stdout.trim().split(/\r?\n/).find(line => line.startsWith('{"phase"')))
    results.push(result)
  }
  const report = { passed: true, realNativeProcesses: true, realRecycleAndEncryption: true, fixtureOnlyFiles: true,
    windowsInstallationRegistryUntouched: true, rebootCodesSimulated: true, thirdPartyCompatibilityNotEstablished: true, results, output }
  await fs.writeFile(path.join(output, 'report.json'), JSON.stringify(report, null, 2))
  console.log(JSON.stringify(report))
}
main().catch(error => { console.error(error); process.exitCode = 1 })
