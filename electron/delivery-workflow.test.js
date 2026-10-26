const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const path = require('node:path')
const os = require('node:os')
const { spawn } = require('node:child_process')
const { inputFingerprint, directoryManifest, validateReceipt, writeState, receiptPath, activePath, hashFile, withDeliveryLock, withInstallLock, validateActiveUpdate } = require('../scripts/delivery-state.cjs')
const { optionsFrom, assertSnapshot, installerPlan, assertVerifiedRuntime, prepareDelivery } = require('../scripts/deliver.cjs')
const { CHECK_STEPS, requiredCheckSteps } = require('../scripts/release-check.cjs')

async function fixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'trashvoid-delivery-test-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  for (const filename of ['package.json', 'pnpm-lock.yaml', 'pnpm-workspace.yaml', 'vite.config.js', 'build/installer.nsh', 'build/trashvoid.ico',
    'src/App.vue', 'electron/main.js', 'scripts/run.cjs']) {
    await fs.mkdir(path.dirname(path.join(root, filename)), { recursive: true }); await fs.writeFile(path.join(root, filename), 'fixture')
  }
  return root
}
async function verifiedFixture(root) {
  const directory = path.join(root, 'release/win-unpacked')
  await fs.mkdir(path.join(directory, 'resources'), { recursive: true })
  await fs.writeFile(path.join(directory, 'TrashVoid.exe'), 'fixture runtime')
  const archive = path.join(directory, 'resources/app.asar'), installer = path.join(root, 'release/setup.exe'), report = path.join(root, 'report.json')
  await fs.writeFile(archive, 'fixture archive'); await fs.writeFile(installer, 'fixture installer')
  await fs.writeFile(report, JSON.stringify({ passed: true, steps: CHECK_STEPS.map(name => ({ name, passed: true })) }))
  const value = { kind: 'TV-verified-delivery-v1', id: 'fixture', archive, installer, report, sourceHash: await inputFingerprint(root),
    files: await directoryManifest(directory), archiveHash: await hashFile(archive), installerHash: await hashFile(installer), reportHash: await hashFile(report) }
  await writeState(receiptPath(root), value, value.kind)
  return value
}

test('Delivery commands have explicit local destinations and no unvalidated update shortcut', () => {
  assert.equal(optionsFrom([]).resume, undefined)
  assert.equal(optionsFrom(['--check-only'])['check-only'], true)
  assert.equal(optionsFrom(['--profile', 'loading-runner']).profile, 'loading-runner')
  assert.throws(() => optionsFrom(['--profile', 'skip']), /未知/)
  assert.throws(() => optionsFrom(['--profile']), /未知/)
  assert.throws(() => optionsFrom(['--skip-tests']), /未知/)
  assert.throws(() => optionsFrom(['--resume']), /指定/)
  assert.throws(() => optionsFrom(['--install-dir', 'relative']), /完整路径/)
  assert.throws(() => optionsFrom(['--install-dir', path.parse(os.tmpdir()).root]), /根目录/)
  assert.throws(() => optionsFrom(['--check-only', '--resume', '--install-dir', os.tmpdir()]), /不执行更新/)
})

test('The delivery fingerprint covers backend, renderer, tooling, dependency lock and installer inputs', async t => {
  const root = await fixture(t), original = await inputFingerprint(root)
  for (const filename of ['electron/main.js', 'src/App.vue', 'scripts/run.cjs', 'pnpm-lock.yaml', 'build/installer.nsh']) {
    await fs.writeFile(path.join(root, filename), 'changed')
    assert.notEqual(await inputFingerprint(root), original)
    await fs.writeFile(path.join(root, filename), 'fixture')
  }
  await fs.mkdir(path.join(root, 'release')); await fs.writeFile(path.join(root, 'release/output.log'), 'generated')
  assert.equal(await inputFingerprint(root), original)
})

test('A verified complete candidate can be resumed only while its inputs and artifacts stay unchanged', async t => {
  const root = await fixture(t), receipt = await verifiedFixture(root)
  assert.equal((await validateReceipt(root, receipt.archive)).id, 'fixture')
  await fs.writeFile(path.join(root, 'electron/main.js'), 'new code')
  await assert.rejects(validateReceipt(root), /源码已变化/)
})

test('An overwritten installer, a changed runtime or an additional runtime file invalidates the receipt', async t => {
  const root = await fixture(t), receipt = await verifiedFixture(root)
  await fs.writeFile(receipt.installer, 'another build')
  await assert.rejects(validateReceipt(root), /覆盖/)
  await fs.writeFile(receipt.installer, 'fixture installer')
  await fs.writeFile(path.join(root, 'release/win-unpacked/TrashVoid.exe'), 'another runtime')
  await assert.rejects(validateReceipt(root), /程序内容/)
  await fs.writeFile(path.join(root, 'release/win-unpacked/TrashVoid.exe'), 'fixture runtime')
  await fs.writeFile(path.join(root, 'release/win-unpacked/unknown.txt'), 'not verified')
  await assert.rejects(validateReceipt(root), /程序内容/)
})

test('A foreign candidate or a rewritten or incomplete verification report cannot authorize installation', async t => {
  const root = await fixture(t), receipt = await verifiedFixture(root)
  await assert.rejects(validateReceipt(root, path.join(root, 'old/app.asar')), /不是本轮/)
  await fs.writeFile(receipt.report, JSON.stringify({ passed: true, steps: [] }))
  await assert.rejects(validateReceipt(root), /报告已变化/)
  receipt.reportHash = await hashFile(receipt.report)
  await writeState(receiptPath(root), receipt, receipt.kind)
  await assert.rejects(validateReceipt(root), /完整验收/)
})

test('An unknown receipt file is preserved instead of being overwritten', async t => {
  const root = await fixture(t), file = receiptPath(root)
  await fs.mkdir(path.dirname(file)); await fs.writeFile(file, '{"kind":"user-document"}')
  await assert.rejects(writeState(file, { kind: 'TV-verified-delivery-v1' }, 'TV-verified-delivery-v1'), /归属不明/)
  assert.equal(await fs.readFile(file, 'utf8'), '{"kind":"user-document"}')
})

test('A targeted receipt still requires its exact tests, unchanged inputs, runtime and installer', async t => {
  assert.ok(requiredCheckSteps('loading-runner').includes('onboarding'), 'waiting-game settings and their guide are part of targeted delivery')
  assert.ok(requiredCheckSteps('loading-runner').includes('unified-scan-ui'), 'the blocking scan still validates its stop, retry and exit workflow')
  assert.ok(requiredCheckSteps('loading-runner').includes('scan-dialog-game-ui'), 'compact gameplay and preference checks are required for delivery')
  const root = await fixture(t), receipt = await verifiedFixture(root)
  receipt.verificationProfile = 'loading-runner'
  const report = { profile: 'loading-runner', passed: true, steps: requiredCheckSteps('loading-runner').map(name => ({ name, passed: true })) }
  await fs.writeFile(receipt.report, JSON.stringify(report)); receipt.reportHash = await hashFile(receipt.report)
  await writeState(receiptPath(root), receipt, receipt.kind)
  assert.equal((await validateReceipt(root)).verificationProfile, 'loading-runner')
  report.steps.pop()
  await fs.writeFile(receipt.report, JSON.stringify(report)); receipt.reportHash = await hashFile(receipt.report)
  await writeState(receiptPath(root), receipt, receipt.kind)
  await assert.rejects(validateReceipt(root), /专项交付/)
  report.steps = requiredCheckSteps('loading-runner').map(name => ({ name, passed: true })); report.profile = 'full'
  await fs.writeFile(receipt.report, JSON.stringify(report)); receipt.reportHash = await hashFile(receipt.report)
  await writeState(receiptPath(root), receipt, receipt.kind)
  await assert.rejects(validateReceipt(root), /检查范围/)
  assert.throws(() => requiredCheckSteps('none'), /未知/)
})

test('Targeted preparation uses the fixed profile without an installer in check-only mode', async () => {
  let observed, installerRequested
  const result = await prepareDelivery({ 'check-only': true, profile: 'loading-runner' }, {
    lock: task => task({ assertHeld() {} }), fingerprint: async () => 'stable', run: async () => {},
    runChecks: async options => { observed = options.profile; installerRequested = options.createInstaller; await options.assertCurrent(); return { passed: true, output: os.tmpdir() } }
  })
  assert.equal(observed, 'loading-runner'); assert.equal(result.status, 'checked')
  assert.equal(installerRequested, false)
})

test('Source changes or a lost lease stop the next delivery stage', async () => {
  await assert.rejects(assertSnapshot('before', { assertHeld() {} }, async () => 'after'), /源码/)
  await assert.rejects(assertSnapshot('before', { assertHeld() { throw Error('lost lease') } }, async () => 'before'), /lost lease/)
})

test('Check-only uses the normal gate but never creates an installer or runs the updater', async () => {
  const calls = []
  const result = await prepareDelivery({ 'check-only': true }, { lock: task => task({ assertHeld() {} }), fingerprint: async () => 'stable',
    run: async (_exe, args) => calls.push(args), runChecks: async ({ assertCurrent }) => { await assertCurrent(); return { passed: true, output: os.tmpdir() } } })
  assert.equal(result.status, 'checked'); assert.equal(calls.length, 1)
  assert.ok(calls[0].some(arg => arg.endsWith('generate-icon.ps1')))
})

test('Installer creation uses only this run’s verified runtime, never the shared release directory', async t => {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'tv-installer-plan-'))
  t.after(async () => { assert.equal(path.dirname(base), os.tmpdir()); assert.ok(path.basename(base).startsWith('tv-installer-plan-')); await fs.rm(base, { recursive: true, force: true }) })
  const archive = path.join(base, 'package/win-unpacked/resources/app.asar'), runtime = path.dirname(path.dirname(archive))
  const installer = path.join(base, 'package', 'TrashVoid Setup ' + require('../package.json').version + '.exe')
  await fs.mkdir(path.dirname(archive), { recursive: true }); await fs.writeFile(archive, 'verified candidate'); await fs.writeFile(path.join(runtime, 'TrashVoid.exe'), 'verified runtime')
  await fs.writeFile(installer, 'verified setup')
  const report = { output: base, archive, installer, archiveHash: await hashFile(archive), installerHash: await hashFile(installer), runtimeFiles: await directoryManifest(runtime) }
  const plan = await assertVerifiedRuntime(report)
  assert.equal(plan.runtime, runtime); assert.equal(plan.installer, installer)
  assert.ok(!plan.installer.includes(path.join('release', 'win-unpacked')))
  assert.throws(() => installerPlan({ ...report, archive: path.join(base, '../other/app.asar') }), /不是本轮/)
  assert.throws(() => installerPlan({ ...report, installer: path.join(base, '../other/setup.exe') }), /不是本轮/)
  assert.throws(() => installerPlan({ output: path.parse(base).root }), /根目录/)
  await assert.rejects(assertVerifiedRuntime({ ...report, runtimeFiles: undefined }), /缺少/)
  await fs.writeFile(path.join(runtime, 'unexpected.dll'), 'unexpected component')
  await assert.rejects(assertVerifiedRuntime(report), /发生变化/)
  await fs.unlink(path.join(runtime, 'unexpected.dll')); await fs.writeFile(archive, 'changed candidate')
  await assert.rejects(assertVerifiedRuntime(report), /发生变化/)
  await fs.writeFile(archive, 'verified candidate'); await fs.writeFile(installer, 'changed setup')
  await assert.rejects(assertVerifiedRuntime(report), /发生变化/)
})

test('A failed gate or code change during tests prevents the installer stage', async () => {
  let calls = 0, snapshot = 'before'
  const deps = { lock: task => task({ assertHeld() {} }), fingerprint: async () => snapshot, run: async () => { calls++ },
    runChecks: async () => { snapshot = 'after'; return { passed: true, output: os.tmpdir() } } }
  await assert.rejects(prepareDelivery({}, deps), /源码/)
  assert.equal(calls, 1)
  snapshot = 'before'; deps.runChecks = async () => ({ passed: false })
  await assert.rejects(prepareDelivery({}, deps), /未通过/)
})

test('A stale active-update record without a live protected session cannot run the low-level updater', async t => {
  const root = await fixture(t)
  await fs.mkdir(path.join(root, '.trashvoid-delivery'))
  await fs.writeFile(path.join(root, '.trashvoid-delivery/active-update.json'), JSON.stringify({ kind: 'TV-active-update-v1', session: 'old', childPid: 10 }))
  await assert.rejects(validateActiveUpdate(root, path.join(root, 'a'), path.join(root, 'b'), 10, 'new'), /不是统一/)
})

test('Independent delivery processes cannot acquire the same workspace lease', { skip: process.platform !== 'win32' }, async t => {
  const root = await fixture(t)
  await withDeliveryLock(root, async lease => {
    lease.assertHeld()
    const result = await new Promise((resolve, reject) => {
      const child = spawn(process.execPath, [path.resolve(__dirname, '../scripts/fixtures/delivery-lock-peer.cjs'), root], { windowsHide: true })
      let output = ''; child.stdout.on('data', chunk => { output += chunk }); child.on('error', reject); child.on('close', code => resolve({ code, output }))
    })
    assert.equal(result.code, 2); assert.match(result.output, /已有打包/)
  })
  await withDeliveryLock(root, async lease => lease.assertHeld())
})

test('The updater handshake requires both live Windows leases and rejects their released session', { skip: process.platform !== 'win32' }, async t => {
  const root = await fixture(t), receipt = await verifiedFixture(root), target = path.join(root, 'Program'), installed = path.join(target, 'resources/app.asar')
  await withDeliveryLock(root, async lease => withInstallLock(target, async targetLease => {
    const active = { kind: 'TV-active-update-v1', session: 'fixture-session', receiptId: receipt.id, ownerPid: process.pid,
      helperPid: lease.helperPid, targetHelperPid: targetLease.helperPid, targetLockFile: targetLease.lockFile,
      childPid: process.pid, archive: receipt.archive, installed }
    await writeState(activePath(root), active, active.kind)
    assert.equal((await validateActiveUpdate(root, receipt.archive, installed, process.pid, active.session)).id, 'fixture')
    await assert.rejects(validateActiveUpdate(root, receipt.archive, installed, process.pid + 1, active.session), /不是统一/)
  }))
  await assert.rejects(validateActiveUpdate(root, receipt.archive, installed, process.pid, 'fixture-session'), /保护|已结束/)
})
