const fs = require('node:fs/promises')
const path = require('node:path')
const { spawn } = require('node:child_process')
const { randomUUID } = require('node:crypto')
const state = require('./delivery-state.cjs')
const { retainReport } = require('./temp-artifacts.cjs')
const { runReleaseChecks, requiredCheckSteps } = require('./release-check.cjs')
const root = path.resolve(__dirname, '..')
const bin = (name, filename) => path.join(path.dirname(require.resolve(name + '/package.json')), filename)

function optionsFrom(args) {
  const options = {}
  for (let i = 0; i < args.length; i++) {
    const key = args[i]
    if (['--check-only', '--resume', '--verify-only'].includes(key)) options[key.slice(2)] = true
    else if (key === '--profile') { options.profile = args[++i]; requiredCheckSteps(options.profile || 'invalid') }
    else if (['--install-dir', '--candidate'].includes(key)) {
      const value = args[++i]
      if (!value || !path.isAbsolute(value) || value.includes('\0')) throw Error('安装目录和候选位置必须使用完整路径。')
      options[key.slice(2)] = path.resolve(value)
      if (key === '--install-dir' && (options['install-dir'] === path.parse(options['install-dir']).root || options['install-dir'] === root)) throw Error('安装目录不能是磁盘根目录或项目根目录。')
    } else throw Error('未知交付参数：' + key)
  }
  if (options['check-only'] && (options.resume || options['install-dir'] || options['verify-only'])) throw Error('只验收模式不执行更新。')
  if ((options.candidate || options['verify-only']) && !options.resume) throw Error('核对候选或仅检查更新时，请使用 --resume。')
  if (options.resume && !options['install-dir']) throw Error('继续更新需要指定 --install-dir。')
  return options
}
function runCommand(executable, args, { env = process.env, onSpawn } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(executable, args, { cwd: root, windowsHide: true, stdio: ['pipe', 'inherit', 'inherit'], env })
    child.on('error', reject)
    child.stdin.on('error', reject)
    child.on('close', code => code === 0 ? resolve() : reject(Error('交付步骤失败，未继续更新（退出码 ' + code + '）。')))
    if (onSpawn) Promise.resolve().then(() => onSpawn(child)).catch(error => { child.kill(); reject(error) })
    else child.stdin.end()
  })
}
async function assertSnapshot(expected, lease, fingerprint = () => state.inputFingerprint(root)) {
  lease.assertHeld()
  if (await fingerprint() !== expected) throw Error('源码在验收或打包期间发生变化，已停止。请完成修改后重新运行 pnpm deliver。')
}
function installerPlan(report) {
  if (!path.isAbsolute(report.output || '')) throw Error('验收产物目录无效。')
  const output = path.resolve(report.output)
  if (output === path.parse(output).root || output === root) throw Error('验收产物目录不能是磁盘或项目根目录。')
  const archive = path.join(output, 'package/win-unpacked/resources/app.asar')
  if (path.resolve(report.archive || '') !== archive) throw Error('安装包输入不是本轮已验收的运行目录。')
  const runtime = path.dirname(path.dirname(archive)), installer = path.join(output, 'package', 'TrashVoid Setup ' + require('../package.json').version + '.exe')
  if (path.resolve(report.installer || '') !== installer) throw Error('安装程序不是本轮验收产物。')
  return { archive, runtime, installer }
}
async function assertVerifiedRuntime(report) {
  const plan = installerPlan(report)
  if (!report.archiveHash || !report.installerHash || !report.runtimeFiles) throw Error('缺少已验收运行组件的校验记录，请重新完整验收。')
  if (await state.hashFile(plan.archive) !== report.archiveHash || await state.hashFile(plan.installer) !== report.installerHash || JSON.stringify(await state.directoryManifest(plan.runtime)) !== JSON.stringify(report.runtimeFiles)) throw Error('已验收运行组件发生变化，未生成或更新安装包。')
  return plan
}
async function prepareDelivery(options, { lock = task => state.withDeliveryLock(root, task),
  runChecks = runReleaseChecks, run = runCommand, fingerprint = () => state.inputFingerprint(root) } = {}) {
  const profile = options.profile || 'full'
  requiredCheckSteps(profile)
  return lock(async lease => {
    lease.assertHeld()
    const powershell = path.win32.join(process.env.SystemRoot || 'C:\\Windows', 'System32/WindowsPowerShell/v1.0/powershell.exe')
    await run(powershell, ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', path.join(root, 'scripts/generate-icon.ps1')])
    const sourceHash = await fingerprint(), assertCurrent = () => assertSnapshot(sourceHash, lease, fingerprint)
    const report = await runChecks({ assertCurrent, assertHeld: () => lease.assertHeld(), profile, createInstaller: !options['check-only'] })
    if (!report.passed) throw Error('交付检查未通过，已停止交付。')
    await assertCurrent()
    if (options['check-only']) return { status: 'checked', report: path.join(report.output, 'report.json') }
    const plan = await assertVerifiedRuntime(report)
    await assertCurrent()
    const { archive, installer } = plan
    await run(process.execPath, [path.join(root, 'scripts/verify-setup-content.cjs'), installer, plan.runtime])
    await run(process.execPath, [path.join(root, 'scripts/verify-runtime-integrity.cjs'), plan.runtime])
    await assertVerifiedRuntime(report)
    await assertCurrent()
    const receipt = { kind: 'TV-verified-delivery-v1', id: randomUUID(), createdAt: new Date().toISOString(), sourceHash,
      report: path.join(report.output, 'report.json'), archive, installer, verificationProfile: profile,
      files: await state.directoryManifest(path.dirname(path.dirname(archive))),
      archiveHash: await state.hashFile(archive), installerHash: await state.hashFile(installer) }
    receipt.reportHash = await state.hashFile(receipt.report)
    await assertCurrent()
    // Save the previous report reference before replacing the current receipt.
    await retainReport(root, receipt.report)
    await state.writeState(state.receiptPath(root), receipt, receipt.kind)
    console.log('已验收安装包：' + installer)
    return { status: 'ready', receipt }
  })
}
async function applyDelivery(options, expectedId) {
  return state.withDeliveryLock(root, async lease => {
    const receipt = await state.validateReceipt(root, options.candidate)
    if (options.profile && options.profile !== (receipt.verificationProfile || 'full')) throw Error('继续更新的检查范围与已保存记录不同，已停止。')
    if (expectedId && receipt.id !== expectedId) throw Error('其他任务已产生更新的交付版本，旧任务不再安装。')
    const installed = path.join(options['install-dir'], 'resources/app.asar')
    return state.withInstallLock(options['install-dir'], async targetLease => {
      const session = randomUUID()
      const active = { kind: 'TV-active-update-v1', session, ownerPid: process.pid, helperPid: lease.helperPid, targetHelperPid: targetLease.helperPid, targetLockFile: targetLease.lockFile,
        receiptId: receipt.id, archive: receipt.archive, installed, childPid: null }
      try {
        lease.assertHeld(); targetLease.assertHeld()
        await state.writeState(state.activePath(root), active, active.kind)
        const args = ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', path.join(root, 'scripts/update-complete-install.ps1'),
          '-InstalledArchive', installed, '-CandidateArchive', receipt.archive]
        if (options['verify-only']) args.push('-VerifyOnly')
        await runCommand(path.win32.join(process.env.SystemRoot || 'C:\\Windows', 'System32/WindowsPowerShell/v1.0/powershell.exe'), args,
          { env: { ...process.env, TV_DELIVERY_SESSION: session,
            PSModulePath: path.win32.join(process.env.SystemRoot || 'C:\\Windows', 'System32/WindowsPowerShell/v1.0/Modules') },
            onSpawn: async child => { active.childPid = child.pid; await state.writeState(state.activePath(root), active, active.kind); child.stdin.end(session + '\n') } })
        lease.assertHeld(); targetLease.assertHeld()
        if (!options['verify-only']) {
          await runCommand(process.execPath, [path.join(root, 'scripts/verify-package-content.cjs'), installed])
          const { registerManagedWorkspace } = require('../electron/managed-temp-recycle')
          try { await registerManagedWorkspace(root, process.env.APPDATA) }
          catch (error) { console.warn('未登记验收目录整组回收：' + error.message) }
        }
        return { status: options['verify-only'] ? 'verified-only' : 'updated', sourceHash: receipt.sourceHash, archiveHash: receipt.archiveHash, report: receipt.report }
      } finally {
        let current
        try { current = JSON.parse(await fs.readFile(state.activePath(root), 'utf8')) } catch (error) { if (error.code !== 'ENOENT') throw error }
        if (current?.kind === active.kind && current.session === session) await fs.unlink(state.activePath(root))
      }
    })
  })
}
async function main(args = process.argv.slice(2)) {
  const options = optionsFrom(args)
  if (options.resume) return console.log(JSON.stringify(await applyDelivery(options)))
  const result = await prepareDelivery(options)
  if (result.status === 'ready' && options['install-dir']) {
    try { console.log(JSON.stringify(await applyDelivery(options, result.receipt.id))) }
    catch (error) { console.error('安装包已保留；退出 TV 或排除问题后可使用 pnpm deliver --resume --install-dir "' + options['install-dir'] + '"。'); throw error }
  } else console.log(JSON.stringify({ status: result.status, sourceHash: result.receipt?.sourceHash, archiveHash: result.receipt?.archiveHash, report: result.receipt?.report || result.report }))
}
module.exports = { main, optionsFrom, assertSnapshot, installerPlan, assertVerifiedRuntime, prepareDelivery, applyDelivery }
if (require.main === module) main().catch(error => { console.error(error.message); process.exitCode = 1 })
