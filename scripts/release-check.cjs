const fs = require('node:fs/promises')
const { createWriteStream } = require('node:fs')
const { spawn } = require('node:child_process')
const { once } = require('node:events')
const path = require('node:path')
const { createArtifact, retireArtifacts, sweepStaleWorkspaces } = require('./temp-artifacts.cjs')
const root = path.resolve(__dirname, '..')
const bin = (name, filename) => path.join(path.dirname(require.resolve(name + '/package.json')), filename)
const CHECK_STEPS = ['backend', 'dependency-proxy', 'build', 'unified-scan-ui', 'unified-index-performance', 'readable-lists', 'drive-state', 'update-state', 'file-menus', 'file-workflows', 'scan-progress-ui', 'cleanup-confirmation', 'audit-review', 'audit-cleanup-ipc', 'scheduled-audit', 'record-maintenance', 'cleanup-gaps', 'residue-pagination',
  'understand-flow', 'inspector-delete', 'search-groups', 'disk-monitor-ui', 'onboarding', 'guide-capacity', 'storage-tips-ui', 'ai-flow', 'product-identity-ui', 'residue-workspace', 'duplicate-actions', 
  'native-uninstall-recovery', 'desktop-ipc', 'capacity-performance', 'package', 'package-content', 'packaged-runtime-integrity', 'packaged-cache-version',
  'packaged-unified-ipc', 'packaged-capacity-ipc', 'packaged-residue-ipc', 'packaged-operation-ipc', 'packaged-disk-monitor-ipc', 'packaged-cleanup-ignore-ipc']
const RUNNER_CHECK_STEPS = ['runner-backend', 'build', 'loading-runner-ui', 'unified-scan-ui', 'scan-progress-ui', 'onboarding', 'package', 'package-content', 'packaged-runtime-integrity', 'packaged-cache-version']
function requiredCheckSteps(profile = 'full') {
  if (profile === 'full') return CHECK_STEPS
  if (profile === 'loading-runner') return RUNNER_CHECK_STEPS
  throw Error('未知交付检查范围：' + profile)
}
async function sweep(root) {
  try {
    const swept = await sweepStaleWorkspaces(root)
    if (swept.removed.length) console.log('已清理 ' + swept.removed.length + ' 个过期临时验收目录（约 ' + Math.round(swept.bytes / 1024 / 1024) + ' MB）。')
  } catch (error) { console.warn('未能清理过期临时验收目录：' + error.message) }
}

async function runReleaseChecks({ assertCurrent = async () => {}, assertHeld, profile = 'full', createInstaller = false } = {}) {
  requiredCheckSteps(profile)
  await assertCurrent()
  if (assertHeld) {
    try {
      const retired = await retireArtifacts(root, { assertHeld })
      for (const item of retired) console.log(item.recycled ? '旧验收产物已移入回收站：' + item.output : '旧验收产物已保留：' + item.error)
    } catch (error) { console.warn('未回收旧验收产物：' + error.message) }
  }
  await sweep(root)
  const artifact = await createArtifact(root), { output } = artifact
  const report = { startedAt: new Date().toISOString(), output, profile, passed: false, steps: [] }
  console.log('验证目录：' + output)
  async function run(name, args, timeoutMs = 180000) {
    await assertCurrent()
    const log = path.join(output, name + '.log'), stream = createWriteStream(log)
    const started = Date.now()
    console.log('开始：' + name)
    const child = spawn(process.execPath, args, { cwd: root, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], env: artifact.env })
    child.stdout.pipe(stream, { end: false }); child.stderr.pipe(stream, { end: false })
    let timedOut = false
    const timer = setTimeout(() => {
      timedOut = true
      // Only this verification subprocess and its own test browsers are stopped.
      if (process.platform === 'win32' && child.pid) spawn('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' }).on('error', () => child.kill())
      else child.kill()
    }, timeoutMs)
    let code
    try { [code] = await once(child, 'close') }
    finally { clearTimeout(timer); stream.end(); await once(stream, 'finish') }
    const step = { name, passed: code === 0 && !timedOut, exitCode: code, timedOut, elapsedMs: Date.now() - started, log }
    report.steps.push(step)
    await fs.writeFile(path.join(output, 'report.json'), JSON.stringify(report, null, 2))
    if (!step.passed) throw Error(name + '未通过；已停止后续打包。查看 ' + log)
    await assertCurrent()
    console.log('通过：' + name)
  }
  try {
    // The suite now takes close to nine minutes on this machine; a 10 minute cap
    // killed it mid-run and looked like a failure.
    if (profile === 'full') await run('backend', ['--test', '--test-concurrency=1', '--test-reporter=spec', 'electron/**/*.test.js'], 1200000)
    else await run('runner-backend', ['--test', '--test-concurrency=1', '--test-reporter=spec', 'electron/loading-runner.test.js', 'electron/waiting-game-preference.test.js', 'electron/onboarding.test.js', 'electron/delivery-workflow.test.js', 'electron/source-version.test.js', 'electron/desktop-security.test.js'])
    if (profile === 'full') await run('dependency-proxy', ['scripts/verify-dependency-proxy.cjs'])
    await run('build', [bin('vite', 'bin/vite.js'), 'build'])
    if (profile === 'loading-runner') {
      await run('loading-runner-ui', ['scripts/verify-loading-runner.cjs'])
      await run('unified-scan-ui', ['scripts/verify-unified-scan-ui.cjs'])
      await run('scan-progress-ui', ['scripts/verify-scan-progress.cjs'])
      await run('onboarding', ['scripts/verify-onboarding.cjs'])
    } else {
    await run('unified-scan-ui', ['scripts/verify-unified-scan-ui.cjs'])
    await run('unified-index-performance', ['scripts/benchmark-unified-index.cjs', '1000000'])
    await run('readable-lists', ['scripts/verify-readable-lists.cjs'])
    await run('drive-state', ['scripts/verify-drive-state.cjs'])
    await run('update-state', ['scripts/verify-update-state.cjs'])
    await run('file-menus', ['scripts/verify-file-menus.cjs'])
    await run('file-workflows', ['scripts/verify-file-workflows.cjs'])
    await run('scan-progress-ui', ['scripts/verify-scan-progress.cjs'])
    await run('cleanup-confirmation', ['scripts/verify-cleanup-confirmation.cjs'])
    await run('audit-review', ['scripts/verify-audit-review.cjs'])
    await run('audit-cleanup-ipc', ['scripts/verify-audit-cleanup-ipc.cjs'])
    await run('scheduled-audit', ['scripts/verify-scheduled-audit.cjs'])
    await run('record-maintenance', ['scripts/verify-record-maintenance.cjs'])
    await run('cleanup-gaps', ['scripts/verify-cleanup-gaps.cjs'])
    await run('residue-pagination', ['scripts/verify-residue-pagination.cjs'])
    await run('understand-flow', ['scripts/verify-understand-flow.cjs'])
    await run('inspector-delete', ['scripts/verify-inspector-delete.cjs'])
    await run('search-groups', ['scripts/verify-search-groups.cjs'])
    await run('disk-monitor-ui', ['scripts/verify-disk-monitor.cjs'])
    await run('onboarding', ['scripts/verify-onboarding.cjs'])
    await run('guide-capacity', ['scripts/verify-guide-capacity.cjs'])
    await run('storage-tips-ui', ['scripts/verify-storage-tips.cjs'])
    await run('ai-flow', ['scripts/verify-ai-flow.cjs'])
    await run('product-identity-ui', ['scripts/verify-product-ui.cjs'])
    await run('residue-workspace', ['scripts/verify-residue-workspace.cjs'])
    await run('duplicate-actions', ['scripts/verify-duplicate-actions.cjs'])
    await run('native-uninstall-recovery', ['scripts/verify-native-uninstall.cjs'], 300000)
    await run('desktop-ipc', ['scripts/verify-uninstall-ipc.cjs', '--production'], 240000)
    await run('capacity-performance', ['--expose-gc', 'scripts/benchmark-capacity.cjs', '--worker'])
    }
    // NSIS 装配在这台机器上会超过 4 分钟；只放宽打包时间预算，不少跑任何检查。
    await run('package', [bin('electron-builder', 'cli.js'), ...(createInstaller ? [] : ['--dir']), '--win', '--x64', '--publish', 'never', '--config.directories.output=' + path.join(output, 'package')], 720000)
    report.archive = path.join(output, 'package/win-unpacked/resources/app.asar')
    if (createInstaller) report.installer = path.join(output, 'package', 'TrashVoid Setup ' + require('../package.json').version + '.exe')
    const deliveryState = require('./delivery-state.cjs')
    report.archiveHash = await deliveryState.hashFile(report.archive)
    if (createInstaller) report.installerHash = await deliveryState.hashFile(report.installer)
    report.runtimeFiles = await deliveryState.directoryManifest(path.dirname(path.dirname(report.archive)))
    await run('package-content', ['scripts/verify-package-content.cjs', report.archive])
    await run('packaged-runtime-integrity', ['scripts/verify-runtime-integrity.cjs', path.dirname(path.dirname(report.archive))])
    await run('packaged-cache-version', ['scripts/verify-cache-production.cjs', report.archive], 120000)
    if (profile === 'full') {
    await run('packaged-unified-ipc', ['scripts/verify-unified-ipc.cjs', report.archive], 180000)
    await run('packaged-capacity-ipc', ['scripts/verify-capacity-ipc.cjs', report.archive], 120000)
    await run('packaged-residue-ipc', ['scripts/verify-residue-workspace-ipc.cjs', report.archive], 120000)
    await run('packaged-operation-ipc', ['scripts/verify-operation-ipc.cjs', report.archive], 120000)
    await run('packaged-disk-monitor-ipc', ['scripts/verify-disk-monitor-ipc.cjs', report.archive], 120000)
    await run('packaged-cleanup-ignore-ipc', ['scripts/verify-cleanup-ignore-ipc.cjs', report.archive], 120000)
    }
    await assertCurrent()
    if (createInstaller) await require('./deliver.cjs').assertVerifiedRuntime(report)
    else if (await deliveryState.hashFile(report.archive) !== report.archiveHash || JSON.stringify(await deliveryState.directoryManifest(path.dirname(path.dirname(report.archive)))) !== JSON.stringify(report.runtimeFiles)) throw Error('验收期间运行组件发生变化。')
    report.passed = true
    console.log('交付检查通过（' + profile + '）；尚未替换安装版。报告：' + path.join(output, 'report.json'))
  } finally {
    report.completedAt = new Date().toISOString()
    await fs.writeFile(path.join(output, 'report.json'), JSON.stringify(report, null, 2))
    try { await artifact.seal(report.passed) }
    catch (error) { console.warn('验收临时产物未完成归属核验，保持原样：' + error.message) }
    await sweep(root)
  }
  return report
}
module.exports = { runReleaseChecks, CHECK_STEPS, requiredCheckSteps }
if (require.main === module) require('./deliver.cjs').main(['--check-only']).catch(error => { console.error(error.message); process.exitCode = 1 })
