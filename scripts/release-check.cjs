const fs = require('node:fs/promises')
const { createWriteStream } = require('node:fs')
const { spawn } = require('node:child_process')
const { once } = require('node:events')
const path = require('node:path')
const os = require('node:os')
const root = path.resolve(__dirname, '..')
const bin = (name, filename) => path.join(path.dirname(require.resolve(name + '/package.json')), filename)
async function main() {
  const output = await fs.mkdtemp(path.join(os.tmpdir(), 'trashvoid-release-check-'))
  const report = { startedAt: new Date().toISOString(), output, passed: false, steps: [] }
  console.log('验证目录：' + output)
  async function run(name, args, timeoutMs = 180000) {
    const log = path.join(output, name + '.log'), stream = createWriteStream(log)
    const started = Date.now()
    console.log('开始：' + name)
    const child = spawn(process.execPath, args, { cwd: root, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], env: process.env })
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
    console.log('通过：' + name)
  }
  try {
    await run('backend', ['--test', '--test-concurrency=1', '--test-reporter=spec', 'electron/**/*.test.js'])
    await run('build', [bin('vite', 'bin/vite.js'), 'build'])
    await run('readable-lists', ['scripts/verify-readable-lists.cjs'])
    await run('drive-state', ['scripts/verify-drive-state.cjs'])
    await run('native-uninstall-recovery', ['scripts/verify-native-uninstall.cjs'], 300000)
    await run('desktop-ipc', ['scripts/verify-uninstall-ipc.cjs', '--production'], 240000)
    await run('capacity-performance', ['--expose-gc', 'scripts/benchmark-capacity.cjs', '--worker'])
    await run('package', [bin('electron-builder', 'cli.js'), '--dir', '--win', '--x64', '--config.directories.output=' + path.join(output, 'package')], 240000)
    report.archive = path.join(output, 'package/win-unpacked/resources/app.asar')
    await run('package-content', ['scripts/verify-package-content.cjs', report.archive])
    await run('packaged-capacity-ipc', ['scripts/verify-capacity-ipc.cjs', report.archive], 120000)
    report.passed = true
    console.log('发布检查全部通过；尚未替换安装版。报告：' + path.join(output, 'report.json'))
  } finally {
    report.completedAt = new Date().toISOString()
    await fs.writeFile(path.join(output, 'report.json'), JSON.stringify(report, null, 2))
  }
}
main().catch(error => { console.error(error.message); process.exitCode = 1 })
