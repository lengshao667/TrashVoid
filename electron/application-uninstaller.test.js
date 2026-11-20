const test = require('node:test')
const assert = require('node:assert/strict')
const { planUninstall, splitArguments, quoteArgument, executePlan, createApplicationUninstaller: createService, inspectRemainder , findSelectedRecord } = require('./application-uninstaller')
const createApplicationUninstaller = options => createService({ inspectExecutable: async () => null, ...options })
const { parseRegisteredApps } = require('./advanced-tools')
const { mergeInstalledSoftware } = require('./application-identity')

const productCode = '{12345678-1234-1234-1234-1234567890AB}'
const base = { id: 'app-a', registryKey: 'HKEY_LOCAL_MACHINE\\Software\\Uninstall\\Example App', name: 'Example App', publisher: 'Example', version: '1.0', location: 'C:\\Program Files\\Example', uninstallAvailable: true, uninstallCommand: '"C:\\Program Files\\Example\\uninstall.exe" /uninstall' }
const planOptions = { exists: async () => true, systemRoot: 'C:\\Windows' }
const tick = () => new Promise(resolve => setImmediate(resolve))

test('full registry identities preserve spaces, versions and standard uninstall metadata', () => {
  const text = [
    'HKEY_LOCAL_MACHINE\\Software\\Uninstall\\Example App 1',
    '    DisplayName    REG_SZ    Example App', '    DisplayVersion    REG_SZ    1.0',
    '    UninstallString    REG_SZ    "C:\\App 1\\uninstall.exe"',
    '    WindowsInstaller    REG_DWORD    0x1',
    'HKEY_LOCAL_MACHINE\\Software\\Uninstall\\Example App 2',
    '    DisplayName    REG_SZ    Example App', '    DisplayVersion    REG_SZ    2.0',
    '    NoRemove    REG_DWORD    0x1', '    UninstallString    REG_SZ    "C:\\App 2\\uninstall.exe"'
  ].join('\r\n')
  const records = parseRegisteredApps(text)
  assert.equal(records.length, 2)
  assert.notEqual(records[0].id, records[1].id)
  assert.match(records[0].registryKey, /Example App 1$/)
  assert.equal(records[0].windowsInstaller, true)
  assert.equal(records[1].uninstallAvailable, false)
  assert.equal(mergeInstalledSoftware([], records).length, 2)
})

test('native uninstall paths with spaces and special characters remain data', async () => {
  const plan = await planUninstall({ ...base, uninstallCommand: 'C:\\Program Files\\Example\\uninstall.exe /remove "name & value" "C:\\end\\\\"' }, planOptions)
  assert.equal(plan.executable, 'C:\\Program Files\\Example\\uninstall.exe')
  assert.deepEqual(plan.args, ['/remove', 'name & value', 'C:\\end\\'])
  for (const arg of ['', 'plain', 'a b', 'a"b', 'C:\\trailing\\', 'x&y;$()']) assert.deepEqual(splitArguments(quoteArgument(arg)), [arg])
})

test('MSI maintenance opens interactive removal for the registered product and never forces reboot', async () => {
  const plan = await planUninstall({ ...base, registryKey: base.registryKey + '\\' + productCode, windowsInstaller: true, uninstallCommand: 'MsiExec.exe /I' + productCode + ' /quiet /forcerestart' }, planOptions)
  assert.equal(plan.kind, 'msi')
  assert.equal(plan.executable, 'C:\\Windows\\System32\\msiexec.exe')
  assert.deepEqual(plan.args, ['/x', productCode, '/norestart'])
  await assert.rejects(planUninstall({ ...base, windowsInstaller: true, registryKey: base.registryKey + '\\{00000000-0000-0000-0000-000000000000}', uninstallCommand: 'MsiExec.exe /X' + productCode }, planOptions), /不一致/)
  await assert.rejects(planUninstall({ ...base, uninstallCommand: 'MsiExec.exe /I' + productCode + ' MSIPATCHREMOVE=abc' }, planOptions), /补丁/)
})

test('missing uninstallers, command hosts, protected packages and quiet-only records cannot launch', async () => {
  await assert.rejects(planUninstall(base, { exists: async () => false }), /不存在|找不到/)
  for (const command of ['cmd.exe /c del C:\\*', 'powershell.exe -Command anything', 'rundll32.exe setup.dll,remove']) {
    await assert.rejects(planUninstall({ ...base, uninstallCommand: command }, planOptions), /暂不支持/)
  }
  await assert.rejects(planUninstall({ ...base, uninstallCommand: '' }, planOptions), /标准卸载/)
  await assert.rejects(planUninstall({ ...base, noRemove: true }, planOptions), /不能直接卸载/)
  await assert.rejects(planUninstall({ ...base, source: 'appx', nonRemovable: true, packageFullName: 'Example.App_1.0.0.0_x64__abcd1234' }, planOptions), /不能直接卸载/)
})

test('executor carries arguments in encoded data and removes only the selected current-user package', async () => {
  let script
  const plan = await planUninstall({ ...base, source: 'appx', packageFullName: 'Example.App_1.0.0.0_x64__abcd1234' }, planOptions)
  const output = await executePlan(plan, { runPowerShell: async (_file, args, options) => {
    script = Buffer.from(args.at(-1), 'base64').toString('utf16le')
    const payload = JSON.parse(Buffer.from(options.env.TRASHVOID_UNINSTALL_PAYLOAD, 'base64').toString())
    assert.equal(payload.packageFullName, plan.packageFullName)
    assert.match(script, /Remove-AppxPackage -Package \$package\[0\].PackageFullName/)
    assert.doesNotMatch(script, /-AllUsers|Invoke-Expression|cmd.exe/)
    assert.equal(options.windowsHide, true)
    return { stdout: '{"exitCode":0}' }
  } })
  assert.deepEqual(output, { exitCode: 0 })
  if (process.platform === 'win32') {
    const { execFile } = require('node:child_process')
    const { promisify } = require('node:util')
    const path = require('node:path')
    const parser = '$tokens=$null;$errors=$null;[void][System.Management.Automation.Language.Parser]::ParseInput([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($env:TV_SCRIPT_TO_PARSE)),[ref]$tokens,[ref]$errors);if($errors.Count){$errors|ForEach-Object{$_.Message};exit 1}'
    await promisify(execFile)(path.join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'), ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(parser, 'utf16le').toString('base64')], { windowsHide: true, env: { ...process.env, TV_SCRIPT_TO_PARSE: Buffer.from(script).toString('base64') } })
  }
})

function managerFixture(execution) {
  let records = [{ ...base }], calls = 0
  const manager = createApplicationUninstaller({
    listRegisteredApps: async () => records, listWindowsAppxApps: async () => [], planOptions,
    launch: async plan => { calls++; return execution(plan, () => { records = [] }) }
  })
  return { manager, calls: () => calls, change: value => { records = value } }
}

test('preview does not execute and confirmation belongs to the original window', async () => {
  const fixture = managerFixture(async () => ({ exitCode: 0 }))
  const preview = await fixture.manager.prepare(base, 1)
  assert.equal(fixture.calls(), 0)
  assert.equal(preview.kind, 'desktop')
  assert.equal(preview.uninstallCommand, undefined)
  await assert.rejects(fixture.manager.execute(preview.token, 2), /过期/)
  assert.equal(fixture.calls(), 0)
})

test('changed installation data invalidates confirmation before execution', async () => {
  for (const change of [{ uninstallCommand: '"C:\\Other\\remove.exe"' }, { location: 'C:\\Other' }, { version: '2.0' }]) {
    const fixture = managerFixture(async () => ({ exitCode: 0 }))
    const preview = await fixture.manager.prepare(base, 1)
    fixture.change([{ ...base, ...change }])
    await assert.rejects(fixture.manager.execute(preview.token, 1), /变化/)
    assert.equal(fixture.calls(), 0)
  }
})

test('expired confirmation and overlapping uninstall jobs never launch another process', async () => {
  let clock = 0, launches = 0, finish
  const gate = new Promise(resolve => { finish = resolve })
  const manager = createApplicationUninstaller({ listRegisteredApps: async () => [base], listWindowsAppxApps: async () => [], planOptions, now: () => clock,
    launch: async () => { launches++; return gate } })
  const expired = await manager.prepare(base, 1)
  clock = 120001
  await assert.rejects(manager.execute(expired.token, 1), /过期/)
  const first = await manager.prepare(base, 1), second = await manager.prepare(base, 2)
  await manager.execute(first.token, 1)
  await assert.rejects(manager.execute(second.token, 2), /正在进行/)
  finish({ exitCode: 0 }); await tick()
  assert.equal(launches, 1)
})

test('a registered Steam uninstall URI is passed only to the platform launcher', async () => {
  const plan = await planUninstall({ ...base, uninstallCommand: 'steam://uninstall/12345' }, planOptions)
  assert.equal(plan.kind, 'platform')
  let opened = ''
  const result = await executePlan(plan, { openExternal: async uri => { opened = uri } })
  assert.equal(opened, 'steam://uninstall/12345')
  assert.equal(result.platform, true)
  await assert.rejects(planUninstall({ ...base, uninstallCommand: 'https://example.com/remove.exe' }, planOptions))
})

test('Uninstall remains busy until its completion protection has actually released', async () => {
  let finishLaunch, finishRelease, releaseCalls = 0
  const launch = new Promise(done => { finishLaunch = done })
  const release = new Promise(done => { finishRelease = done })
  const fixture = managerFixture(async (_plan, removeRecord) => { await launch; removeRecord(); return { exitCode: 0 } })
  const preview = await fixture.manager.prepare(base, 1)
  const job = await fixture.manager.execute(preview.token, 1, { onSettled: async () => { releaseCalls++; await release } })
  assert.equal(job.state, 'running'); assert.equal(fixture.manager.isBusy(), true)
  finishLaunch(); await tick()
  assert.equal(releaseCalls, 1); assert.equal(fixture.manager.isBusy(), true)
  let returned = false
  const status = fixture.manager.status(job.id, 1).then(value => { returned = true; return value })
  await tick(); assert.equal(returned, false)
  finishRelease()
  assert.equal((await status).state, 'removed'); assert.equal(fixture.manager.isBusy(), false)
})

test('process exit, cancellation and actual registration removal produce distinct results', async () => {
  for (const [exitCode, expected, remove] of [[0, 'unconfirmed', false], [1602, 'cancelled', false], [1, 'failed', false], [3010, 'unconfirmed', false], [0, 'removed', true]]) {
    const fixture = managerFixture(async (_plan, removeRecord) => { if (remove) removeRecord(); return { exitCode } })
    const preview = await fixture.manager.prepare(base, 1)
    const job = await fixture.manager.execute(preview.token, 1)
    await tick()
    const result = await fixture.manager.status(job.id, 1)
    assert.equal(result.state, expected)
    assert.equal(Boolean(result.restartRequired), exitCode === 3010)
    await assert.rejects(fixture.manager.execute(preview.token, 1), /过期/)
  }
})

test('a later platform completion is detected by rechecking without rerunning the uninstaller', async () => {
  const fixture = managerFixture(async () => ({ exitCode: 0 }))
  const preview = await fixture.manager.prepare(base, 1)
  const job = await fixture.manager.execute(preview.token, 1)
  await tick()
  fixture.change([])
  assert.equal((await fixture.manager.status(job.id, 1, true)).state, 'removed')
  assert.equal(fixture.calls(), 1)
})

test('remaining-directory inspection refuses shared roots and links', async () => {
  assert.equal((await inspectRemainder({ location: 'C:\\Program Files' }, [])).state, 'skipped')
  assert.equal((await inspectRemainder(base, [{ location: base.location + '\\AnotherApp' }])).state, 'skipped')
  const filesystem = { lstat: async () => ({ isDirectory: () => true, isSymbolicLink: () => true }) }
  assert.equal((await inspectRemainder(base, [], { filesystem })).state, 'skipped')
})

test('capture precedes uninstall launch and residue preview receives the same baseline and owner', async () => {
  let records = [base]
  const order = [], baseline = { marker: 'before' }
  const manager = createApplicationUninstaller({ listRegisteredApps: async () => records, listWindowsAppxApps: async () => [], planOptions,
    captureResidue: async () => { order.push('capture'); return baseline },
    launch: async () => { order.push('launch'); records = []; return { exitCode: 0 } },
    inspectResidue: async (record, captured, owner, options) => { assert.equal(captured, baseline); assert.equal(owner, 7); assert.equal(record.name, base.name); assert.equal(options.restartRequired, false); return { items: [] } }
  })
  const prepared = await manager.prepare(base, 7), job = await manager.execute(prepared.token, 7)
  await tick()
  assert.deepEqual(order, ['capture', 'launch'])
  assert.deepEqual(await manager.remainder(job.id, 7), { items: [] })
  await assert.rejects(manager.remainder(job.id, 8), /先确认/)
})

test('registration changes while capturing residual evidence prevent launching a stale uninstaller', async () => {
  let records = [base], launches = 0
  const manager = createApplicationUninstaller({ listRegisteredApps: async () => records, listWindowsAppxApps: async () => [], planOptions,
    captureResidue: async () => { records = [{ ...base, version: 'different' }]; return {} }, launch: async () => { launches++; return { exitCode: 0 } }
  })
  const prepared = await manager.prepare(base, 7)
  await assert.rejects(manager.execute(prepared.token, 7), /登记发生变化/)
  assert.equal(launches, 0); assert.equal(manager.isBusy(), false)
})

test('Stopping owned pre-uninstall capture prevents launch and waits for actual capture shutdown', async () => {
  const started = Promise.withResolvers(), stopped = Promise.withResolvers()
  let launches = 0
  const manager = createApplicationUninstaller({ listRegisteredApps: async () => [base], listWindowsAppxApps: async () => [], planOptions,
    captureResidue: async (_record, { signal }) => { started.resolve(); await stopped.promise; assert.equal(signal.aborted, true); throw Object.assign(Error('capture stopped'), { code: 'ABORT_ERR' }) },
    launch: async () => { launches++; return { exitCode: 0 } } })
  const prepared = await manager.prepare(base, 7), pending = manager.execute(prepared.token, 7)
  const rejected = assert.rejects(pending, { code: 'ABORT_ERR' })
  await started.promise
  assert.deepEqual(manager.cancelPreparation(8), { stopped: false })
  assert.deepEqual(manager.cancelPreparation(7), { stopped: true })
  assert.equal(manager.isBusy(), true); assert.equal(launches, 0)
  stopped.resolve(); await rejected
  assert.equal(manager.isBusy(), false); assert.equal(launches, 0)
})

test('A preparation-stop request cannot claim to stop an already launched uninstaller', async () => {
  const finished = Promise.withResolvers()
  const manager = createApplicationUninstaller({ listRegisteredApps: async () => [base], listWindowsAppxApps: async () => [], planOptions,
    captureResidue: async () => ({}), launch: async () => { await finished.promise; return { exitCode: 1602 } } })
  const prepared = await manager.prepare(base, 7), job = await manager.execute(prepared.token, 7)
  assert.equal(job.state, 'running'); assert.deepEqual(manager.cancelPreparation(7), { stopped: false })
  finished.resolve(); await tick(); assert.equal((await manager.status(job.id, 7)).state, 'cancelled')
})

test('A selected application always resolves to its own installation, never a same-named one', async () => {
  const second = { ...base, id: 'app-registry-second', registryKey: 'HKEY_LOCAL_MACHINE\\Software\\Uninstall\\Example App Pro', name: 'Example App', version: '1.0', publisher: 'Example', location: 'C:\\Program Files\\Example Pro', uninstallCommand: '"C:\\Program Files\\Example Pro\\uninstall.exe" /uninstall' }
  const records = [base, second]
  assert.equal(findSelectedRecord({ id: second.id, registryKey: second.registryKey }, records).uninstallCommand, second.uninstallCommand)
  assert.equal(findSelectedRecord({ id: base.id }, records).registryKey, base.registryKey)
  assert.equal(findSelectedRecord({ id: 'app-registry-unknown', registryKey: 'hkey_local_machine/software/uninstall/example app' }, records).id, base.id)
  await assert.rejects(async () => findSelectedRecord({ id: 'app-registry-unknown', name: 'Example App' }, records), /无法唯一对应到安装登记/)
})

test('Two registrations sharing name, version, publisher and location are never guessed between', async () => {
  const twin = { ...base, id: 'app-registry-twin' }
  await assert.rejects(async () => findSelectedRecord({ id: 'app-registry-elsewhere', name: 'Example App', path: 'C:\\Program Files\\Example' }, [base, twin]), /无法唯一对应到安装登记/)
})
