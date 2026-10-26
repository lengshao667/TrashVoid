const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { execFile } = require('node:child_process')
const { promisify } = require('node:util')
const { createServer } = require('vite')
const { _electron } = require(process.env.PLAYWRIGHT_MODULE || 'C:/Users/qsrgu/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright')

async function ownedMemory(pid) {
  if (process.platform !== 'win32' || !Number.isInteger(pid) || pid <= 0) return null
  const script = `$ErrorActionPreference='Stop';$rows=@(Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId);$ids=[Collections.Generic.HashSet[int]]::new();[void]$ids.Add(${pid});do{$changed=$false;foreach($row in $rows){if($ids.Contains([int]$row.ParentProcessId)){if($ids.Add([int]$row.ProcessId)){$changed=$true}}}}while($changed);$perf=@(Get-CimInstance Win32_PerfFormattedData_PerfProc_Process | Where-Object{$ids.Contains([int]$_.IDProcess)});$total=($perf | Measure-Object WorkingSetPrivate -Sum).Sum;[pscustomobject]@{privateWorkingSetMb=$total/1MB;processes=@($perf | Select-Object IDProcess,Name,WorkingSetPrivate)} | ConvertTo-Json -Compress -Depth 4`
  try {
    const result = await promisify(execFile)(path.win32.join(process.env.SystemRoot || 'C:\\Windows', 'System32/WindowsPowerShell/v1.0/powershell.exe'),
      ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')], { windowsHide: true, timeout: 12000, maxBuffer: 256 * 1024 })
    return JSON.parse(result.stdout)
  } catch (error) { return { unavailable: error.code || 'memory-counter-unavailable' } }
}

async function run() {
  const archive = process.argv[2]
  if (archive && (!path.isAbsolute(archive) || !archive.endsWith('.asar'))) throw Error('Pass an explicit absolute app.asar')
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'trashvoid-background-')), disk = path.join(root, 'disk-c'), profile = path.join(root, 'user-data')
  await fs.mkdir(path.join(disk, 'Downloads'), { recursive: true }); await fs.mkdir(profile)
  // Small isolated data, never a real user volume or a paid model request.
  for (let i = 0; i < 1200; i++) await fs.writeFile(path.join(disk, 'Downloads', 'sample-' + i + '.txt'), 'synthetic metadata ' + i, { flag: 'wx' })
  const server = archive ? null : await createServer({ cacheDir: path.join(root, 'vite-cache'), server: { host: '127.0.0.1', port: 0, watch: null } })
  await server?.listen()
  const source = archive || path.resolve('.'), env = { ...process.env, TV_BACKGROUND_ROOT: root, TV_BACKGROUND_SOURCE: source }
  if (archive) delete env.VITE_DEV_SERVER_URL
  else env.VITE_DEV_SERVER_URL = 'http://127.0.0.1:' + server.httpServer.address().port
  delete env.ELECTRON_RUN_AS_NODE
  let instance, page
  const errors = []
  try {
    console.log('开始：后台测试启动，production=' + Boolean(archive))
    instance = await _electron.launch({ executablePath: path.resolve(require('../package.json').build.electronDist, 'electron.exe'),
      args: [path.resolve('scripts/fixtures/background-monitor-main.cjs')], env, timeout: 30000 })
    console.log('通过：后台测试实例启动')
    let windowTimer
    try {
      page = await Promise.race([instance.firstWindow(), new Promise((_, reject) => {
        windowTimer = setTimeout(() => reject(Error('后台测试未在 30 秒内创建主窗口。')), 30000)
      })])
    } finally { clearTimeout(windowTimer) }
    console.log('通过：后台测试主窗口创建')
    page.setDefaultTimeout(15000); page.on('pageerror', error => errors.push(error.message))
    page.setDefaultNavigationTimeout(45000)
    await page.getByText('日常清理', { exact: true }).first().waitFor()
    await page.evaluate(() => localStorage.setItem('trashvoid-onboarding-v1', 'done'))
    await page.waitForTimeout(2500)
    const initial = await instance.evaluate(({ BrowserWindow }) => {
      const window = BrowserWindow.getAllWindows()[0]
      return { renderer: window.webContents.getOSProcessId(), memory: global.backgroundFixture.memory(), tray: global.backgroundFixture.background.available() }
    })
    const pid = instance.process().pid, openPhysical = await ownedMemory(pid)
    assert.equal(initial.tray, true, 'real tray exists before the window can close into background')
    await instance.evaluate(async ({ BrowserWindow }) => {
      const f = global.backgroundFixture
      await f.monitor.configure({ drive: 'C:', enabled: false, minimumMb: 0 })
      await f.monitor.check('C:')
      await f.monitor.configure({ drive: 'C:', enabled: true, minimumMb: 0 })
      BrowserWindow.getAllWindows()[0].close()
    })
    await instance.evaluate(async () => {
      const f = global.backgroundFixture
      for (let i = 0; i < 50; i++) {
        const sample = f.memory()
        if (sample.windows === 0 && !sample.metrics.some(row => row.type === 'Tab')) return
        await new Promise(resolve => setTimeout(resolve, 100))
      }
    })
    const background = await instance.evaluate(() => global.backgroundFixture.memory())
    assert.equal(background.windows, 0)
    assert.ok(!background.metrics.some(row => row.pid === initial.renderer), 'the original renderer process was released, not hidden')
    const backgroundPhysical = await ownedMemory(pid)
    await fs.appendFile(path.join(disk, 'Downloads/sample-0.txt'), ' increased')
    const noAutomatic = await instance.evaluate(async () => {
      const f = global.backgroundFixture
      await f.background.refresh()
      return { status: await f.monitor.status(), report: await f.monitor.report({ drive: 'C:' }), labels: f.menu.map(item => item.label) }
    })
    assert.equal(noAutomatic.status.automaticScanningAvailable, false)
    assert.equal(noAutomatic.report.added || 0, 0, 'saved enabled settings do not automatically read changes while the window is closed')
    assert.ok(noAutomatic.labels.includes('自动全盘监管已停用'))
    assert.ok(noAutomatic.labels.every(label => !/暂停自动检查|继续自动检查/.test(label || '')))
    const checkingPhysical = ownedMemory(pid)
    const checking = await instance.evaluate(async () => {
      const f = global.backgroundFixture, samples = []
      const sample = () => samples.push(f.memory())
      sample(); const timer = setInterval(sample, 50)
      try { await f.monitor.check('C:') } finally { clearInterval(timer); sample() }
      return { peakPrivateMb: Math.max(...samples.map(row => row.privateMb)), peakWorkingSetMb: Math.max(...samples.map(row => row.workingSetMb)), samples: samples.length,
        report: await f.monitor.report({ drive: 'C:' }) }
    })
    checking.ownedProcessesMemory = await checkingPhysical
    assert.equal(checking.report.added, Buffer.byteLength(' increased'), 'monitor still records changes with no main window')
    assert.equal((await instance.evaluate(() => global.backgroundFixture.monitor.status())).paused, noAutomatic.status.paused, 'reading status and performing one explicit check preserve pause preferences')
    const reopenedWindow = instance.waitForEvent('window')
    await instance.evaluate(async () => { const f = global.backgroundFixture; await f.monitor.setPaused(true); f.background.open() })
    const reopened = await reopenedWindow
    await reopened.waitForLoadState('domcontentloaded')
    const reopenedInfo = await instance.evaluate(({ BrowserWindow }) => {
      const w = BrowserWindow.getAllWindows()[0]
      return { windows: BrowserWindow.getAllWindows().length, renderer: w.webContents.getOSProcessId() }
    })
    assert.equal(reopenedInfo.windows, 1); assert.notEqual(reopenedInfo.renderer, initial.renderer)
    await instance.evaluate(async () => { await global.backgroundFixture.beginBusy() })
    assert.equal(await instance.evaluate(() => global.backgroundFixture.background.requestQuit()), false, 'tray exit cannot bypass a busy file operation')
    const busyClosed = await instance.evaluate(({ BrowserWindow }) => {
      const w = BrowserWindow.getAllWindows()[0]
      w.close(); return w.isDestroyed()
    })
    assert.equal(busyClosed, false, 'active file operations keep the window and protect exit')
    await instance.evaluate(async () => global.backgroundFixture.endBusy())
    const secondLaunchWindow = instance.waitForEvent('window')
    await instance.evaluate(({ app, BrowserWindow }) => {
      const window = BrowserWindow.getAllWindows()[0]
      window.once('close', () => app.emit('second-instance'))
      window.close()
    })
    const secondLaunch = await secondLaunchWindow
    await secondLaunch.waitForLoadState('domcontentloaded')
    assert.equal(await instance.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length), 1)
    assert.deepEqual(errors, [])
    const report = { passed: true, production: Boolean(archive), initial: initial.memory, idleBackground: background, checking, openPhysical, backgroundPhysical,
      datasetFiles: 1200, measurement: 'Electron process private memory and working set, MB; hidden QA windows; excludes non-Electron external helpers',
      checks: ['real tray', 'main window destroyed', 'original renderer released', 'saved enabled preferences never scan while closed', 'explicit isolated check without a window', 'retired automatic controls absent', 'pause preference preserved', 'fresh window reopened', 'busy operation blocks close', 'second launch wakes background', 'disabling background makes closing the window exit'], externalCalls: 0, userFileMutations: 0 }
    const exited = instance.waitForEvent('close', { timeout: 15000 })
    exited.catch(() => {})
    await instance.evaluate(async ({ BrowserWindow }) => {
      await global.backgroundFixture.monitor.configure({ drive: 'C:', enabled: true, minimumMb: 0, intervalMinutes: 15, runInBackground: false })
      const window = BrowserWindow.getAllWindows()[0]
      window.close()
    }).catch(error => { if (!/closed|destroyed/i.test(error.message)) throw error })
    await exited
    await fs.writeFile(path.join(root, 'report.json'), JSON.stringify(report, null, 2))
    console.log(JSON.stringify({ passed: true, production: Boolean(archive), openPrivateMb: initial.memory.privateMb, backgroundPrivateMb: background.privateMb,
      checkingPeakPrivateMb: checking.peakPrivateMb, openPhysicalMb: openPhysical?.privateWorkingSetMb, backgroundPhysicalMb: backgroundPhysical?.privateWorkingSetMb,
      checkingOwnedPhysicalMb: checking.ownedProcessesMemory?.privateWorkingSetMb, checks: report.checks, output: root, measurement: report.measurement }))
  } catch (error) {
    console.error('Background verification failed:', error)
    if (page) console.error('QA page:', page.url(), 'page errors:', JSON.stringify(errors))
    throw error
  }
  finally {
    if (instance) {
      // Only the isolated QA instance may be stopped; a tray must not hide failures.
      const timer = setTimeout(() => instance.process().kill(), 10000)
      try {
        await instance.evaluate(({ app }) => app.quit()).catch(() => {})
        await instance.close().catch(() => {})
      } finally { clearTimeout(timer) }
    }
    await server?.close()
  }
}
run().catch(error => { console.error(error); process.exitCode = 1 })
