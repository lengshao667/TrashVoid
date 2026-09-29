const test = require('node:test')
const assert = require('node:assert/strict')
const { planUninstall, executePlan, createApplicationUninstaller } = require('./application-uninstaller')
const { SIGNATURE_SCRIPT } = require('./uninstall-hosts')
const library = 'C:\\Program Files\\NVIDIA Corporation\\Installer2\\InstallerCore\\NVI2.DLL'
const executable = 'C:\\Windows\\SysWOW64\\rundll32.exe'
const productCode = '{B2FE1952-0186-46C3-BAEC-A80AA35AC5B8}'
const recordFor = (packageId = 'Display.Driver') => ({ id: packageId, name: 'NVIDIA ' + packageId, publisher: 'NVIDIA Corporation',
  registryKey: 'HKEY_LOCAL_MACHINE\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\' + productCode + '_' + packageId,
  location: 'C:\\Program Files\\NVIDIA Corporation\\Installer2\\' + packageId + '.' + productCode,
  uninstallAvailable: true, uninstallCommand: `"${executable}" "${library}",UninstallPackage ${packageId}` })
const signatures = () => [{ path: executable, status: 'Valid', signer: 'Microsoft Windows', sha256: 'a'.repeat(64) }, { path: library, status: 'Valid', signer: 'NVIDIA Corporation', sha256: 'b'.repeat(64) }]
const options = (hostOptions = {}) => ({ systemRoot: 'C:\\Windows', exists: async () => true, hostOptions: { programFiles: 'C:\\Program Files', verify: async () => signatures(), checkPath: async () => true, architecture: async () => '32 位', ...hostOptions } })

test('only exact registered NVIDIA packages become verified host plans', async () => {
  for (const packageId of ['Display.Driver', 'Display.NvApp', 'FrameViewSdk', 'HDAudio.Driver', 'Display.PhysX', 'USBC']) {
    const plan = await planUninstall(recordFor(packageId), options())
    assert.equal(plan.kind, 'registered-host'); assert.equal(plan.packageId, packageId)
    assert.equal(plan.library, library); assert.equal(plan.executable, executable)
  }
})
test('host adapters reject wrong registry identity, scripts, extra arguments and unfamiliar entrypoints', async () => {
  for (const record of [
    { ...recordFor(), publisher: 'Other' },
    { ...recordFor(), registryKey: recordFor().registryKey.replace('HKEY_LOCAL_MACHINE', 'HKEY_CURRENT_USER') },
    { ...recordFor(), registryKey: recordFor('Display.PhysX').registryKey },
    { ...recordFor(), uninstallCommand: recordFor().uninstallCommand + ' & calc.exe' },
    { ...recordFor(), uninstallCommand: recordFor().uninstallCommand.replace('UninstallPackage', 'OtherEntry') },
    { ...recordFor(), uninstallCommand: recordFor().uninstallCommand.replace(library, 'D:\\User\\NVI2.DLL') },
    { ...recordFor(), uninstallCommand: recordFor().uninstallCommand.replace(executable, 'C:\\Fake\\rundll32.exe') }
  ]) await assert.rejects(planUninstall(record, options()))
})
test('missing, linked, unsigned, tampered and architecture-mismatched host binaries cannot launch', async () => {
  await assert.rejects(planUninstall(recordFor(), options({ checkPath: async () => false })), /目录链接/)
  await assert.rejects(planUninstall(recordFor(), options({ architecture: async target => target === executable ? '32 位' : '64 位' })), /架构/)
  await assert.rejects(planUninstall(recordFor(), { ...options(), exists: async target => target !== library }), /缺失/)
  for (const change of [{ status: 'NotSigned' }, { signer: 'Different Corporation' }, { sha256: 'bad' }]) {
    await assert.rejects(planUninstall(recordFor(), options({ verify: async () => { const values = signatures(); Object.assign(values[1], change); return values } })), /数字签名/)
  }
})
test('native payload preserves rundll32 DLL quoting and checks hashes again before process launch', async () => {
  const plan = await planUninstall(recordFor(), options())
  await executePlan(plan, { runPowerShell: async (_file, args, configuration) => {
    const payload = JSON.parse(Buffer.from(configuration.env.TRASHVOID_UNINSTALL_PAYLOAD, 'base64').toString('utf8'))
    assert.equal(payload.arguments, `"${library}",UninstallPackage "Display.Driver"`)
    assert.equal(configuration.env.PSModulePath.toLowerCase(), 'c:\\windows\\system32\\windowspowershell\\v1.0\\modules')
    const script = Buffer.from(args.at(-1), 'base64').toString('utf16le')
    assert.ok(script.indexOf('signature-changed') < script.indexOf('Start-Process'))
    assert.ok(script.indexOf('uninstaller-changed') < script.indexOf('Start-Process'))
    assert.doesNotMatch(script, /Invoke-Expression|cmd\.exe/)
    return { stdout: '{"exitCode":0}' }
  } })
  assert.match(SIGNATURE_SCRIPT, /-LiteralPath/)
  assert.doesNotMatch(SIGNATURE_SCRIPT, /Start-Process|Remove-Item/)
})
test('changed official binary after confirmation stops the selected host uninstall', async () => {
  let changed = false, launches = 0
  const record = recordFor(), manager = createApplicationUninstaller({ listRegisteredApps: async () => [record], listWindowsAppxApps: async () => [],
    planOptions: options({ verify: async () => { const values = signatures(); if (changed) values[1].sha256 = 'c'.repeat(64); return values } }),
    launch: async () => { launches++; return { exitCode: 0 } } })
  const preview = await manager.prepare(record, 1)
  assert.match(preview.description, /影响显示/)
  changed = true
  await assert.rejects(manager.execute(preview.token, 1), /确认后发生变化/)
  assert.equal(launches, 0)
})
