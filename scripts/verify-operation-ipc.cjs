const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { spawn, execFile } = require('node:child_process')
const { promisify } = require('node:util')
const { _electron } = require(process.env.PLAYWRIGHT_MODULE || 'C:/Users/qsrgu/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright')

async function run() {
  const archive = process.argv[2]
  if (!path.isAbsolute(archive || '')) throw Error('Pass an explicit verified app.asar')
  const packaged = (await fs.stat(archive)).isFile() && path.extname(archive) === '.asar'
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'trashvoid-operation-ipc-'))
  const duplicateParent = path.resolve(__dirname, '../build')
  const duplicateRoot = await fs.mkdtemp(path.join(duplicateParent, 'tv-duplicate-ipc-'))
  assert.equal(path.dirname(duplicateRoot), duplicateParent)
  await fs.mkdir(path.join(root, 'user-data'))
  await fs.writeFile(path.join(root, 'sample.txt'), 'synthetic sample must remain untouched')
  for (const name of ['shared-keeper.mp4', 'independent-copy.mp4']) await fs.writeFile(path.join(duplicateRoot, name), 'isolated shared-data fixture')
  await fs.link(path.join(duplicateRoot, 'shared-keeper.mp4'), path.join(duplicateRoot, 'another-name.mp4'))
  const ignoredRoot = path.join(root, 'ignored-cache'), ignoredChild = path.join(ignoredRoot, 'nested', 'sample.tmp')
  await fs.mkdir(path.dirname(ignoredChild), { recursive: true })
  await fs.writeFile(ignoredChild, 'ignored nested fixture must remain untouched')
  await fs.writeFile(path.join(root, 'user-data/schedule.json'), JSON.stringify({ enabled: true, drive: 'C:', revision: 'fixture', frequency: '每周' }))
  const env = { ...process.env, TV_OPERATION_IPC_ROOT: root, TV_OPERATION_IPC_ASAR: archive, TV_OPERATION_DUPLICATE_ROOT: duplicateRoot }
  delete env.ELECTRON_RUN_AS_NODE
  const executablePath = path.resolve(require('../package.json').build.electronDist, 'electron.exe')
  const fixture = path.resolve('scripts/fixtures/operation-production-main.cjs')
  const started = Date.now(), trace = checkpoint => console.log(JSON.stringify({ checkpoint, elapsedMs: Date.now() - started }))
  let electron
  try {
    trace('launch')
    electron = await _electron.launch({ executablePath, args: [fixture], env })
    trace('first-window')
    const page = await electron.firstWindow(); page.setDefaultTimeout(20000)
    await page.waitForFunction(() => Boolean(window.trashVoidAPI?.executeApplicationUninstall))
    trace('duplicates')
    const duplicates = await page.evaluate(root => window.trashVoidAPI.findDuplicates('C:', { root }), duplicateRoot)
    assert.ok(duplicates.groups[0].copies.every(copy => copy.canDelete === true), 'The fixture reaches the shared-data guard, not an unrelated protection rule')
    const duplicateFailure = await page.evaluate(async ({ token, keepPath }) => {
      try { await window.trashVoidAPI.trashDuplicates(token, 'legacy-shared-group', keepPath); return '' } catch (error) { return error.message }
    }, { token: duplicates.token, keepPath: path.join(duplicateRoot, 'shared-keeper.mp4') })
    assert.match(duplicateFailure, /共享同一份数据/)
    assert.equal(await electron.evaluate(() => global.operationFixture.trashCalls), 0)
    for (const name of ['shared-keeper.mp4', 'independent-copy.mp4', 'another-name.mp4']) assert.equal(await fs.readFile(path.join(duplicateRoot, name), 'utf8'), 'isolated shared-data fixture')
    trace('inspect-file')
    const inspected = await page.evaluate(target => window.trashVoidAPI.inspectFile(target), path.join(root, 'sample.txt'))
    assert.equal(inspected.recognitionTrace.version, 1)
    assert.equal(inspected.recognitionTrace.status, 'completed')
    assert.equal(inspected.recognitionTrace.checks.find(item => item.rule === 'metadata-recheck').status, 'passed')
    assert.equal(inspected.recognitionTrace.action.canDelete, inspected.canDelete)
    assert.ok(!JSON.stringify(inspected.recognitionTrace).includes(root))
    trace('ignore-and-alias')
    const ignored = await page.evaluate(target => window.trashVoidAPI.addCleanupExclusion(target), ignoredRoot)
    assert.equal(ignored.length, 1)
    const filtered = await electron.evaluate((_, target) => global.operationFixture.filterIgnored(target), ignoredChild)
    assert.deepEqual(filtered, [], 'A folder ignored through the actual IPC must protect its nested cache files')
    let nativeAliasCovered = false
    if (process.platform === 'win32') {
      assert.doesNotMatch(ignoredChild, /[&|<>^%!"\r\n]/u)
      const { stdout } = await promisify(execFile)('cmd.exe', ['/d', '/c', `for %I in ("${ignoredChild}") do @echo %~sI`],
        { windowsHide: true, windowsVerbatimArguments: true })
      const alias = stdout.trim()
      if (alias.toLowerCase() !== ignoredChild.toLowerCase()) {
        const aliased = await page.evaluate(target => window.trashVoidAPI.inspectFile(target), alias)
        assert.equal(aliased.path.toLowerCase(), ignoredChild.toLowerCase())
        assert.equal(aliased.canDelete, false)
        assert.equal(aliased.fileIdentity.exact, true)
        assert.equal(aliased.recognitionTrace.checks.find(item => item.rule === 'path-normalization').status, 'passed')
        nativeAliasCovered = true
      }
    }
    trace('foreground-analysis')
    await page.evaluate(() => window.trashVoidAPI.scanDrive('C:', 'operation-foreground-fixture'))
    assert.ok(await electron.evaluate(() => global.operationFixture.guiScans > 0))
    await assert.rejects(fs.stat(path.join(root, 'unexpected-scan.txt')), { code: 'ENOENT' })
    trace('inventory')
    const inventory = await page.evaluate(() => window.trashVoidAPI.getApplicationInventory())
    assert.ok(inventory.items.some(item => item.id === 'operation-fixture-app'))
    trace('prepare-uninstall')
    const prepared = await page.evaluate(() => window.trashVoidAPI.prepareApplicationUninstall({ source: 'applications', id: 'operation-fixture-app' }))
    const job = await page.evaluate(token => window.trashVoidAPI.executeApplicationUninstall(token), prepared.token)
    assert.equal(job.state, 'running')
    assert.equal(await electron.evaluate(() => global.operationFixture.gate.busy()), true)
    trace('busy-protection')
    const blocked = await page.evaluate(async () => {
      try { await window.trashVoidAPI.cleanup('invalid-fixture-token', [], false); return '' } catch (error) { return error.message }
    })
    assert.match(blocked, /清理、恢复或卸载正在进行/)
    const blockedExit = await page.evaluate(async () => {
      try { await window.trashVoidAPI.exitAfterScan('C:'); return '' } catch (error) { return error.message }
    })
    assert.match(blockedExit, /完成当前清理、恢复或卸载/)
    await electron.evaluate(() => global.operationFixture.window.close())
    assert.equal(await electron.evaluate(() => global.operationFixture.windowAlive()), true)
    await electron.evaluate(({ app }) => app.quit())
    assert.equal(await electron.evaluate(() => global.operationFixture.windowAlive()), true)
    assert.ok((await electron.evaluate(() => global.operationFixture.notices)).some(message => /完成当前操作.*退出/s.test(message)))
    trace('scheduled-child')
    const scheduled = spawn(executablePath, [fixture, '--scheduled-clean', 'C:'], { env, windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] })
    scheduled.on('exit', (code, signal) => trace(`scheduled-exit:${code}:${signal}`))
    scheduled.on('close', (code, signal) => trace(`scheduled-close:${code}:${signal}`))
    let stderr = ''
    scheduled.stderr.on('data', chunk => { stderr += chunk.toString() })
    const timer = setTimeout(() => { trace(`scheduled-timeout:${scheduled.pid}:${scheduled.exitCode}`); scheduled.kill() }, 30000)
    try {
      const code = await new Promise((resolve, reject) => { scheduled.on('error', reject); scheduled.on('close', resolve) })
      assert.equal(code, 0, stderr)
    } finally { clearTimeout(timer) }
    let historyText
    try { historyText = await fs.readFile(path.join(root, 'user-data/schedule-history.json'), 'utf8') }
    catch (error) { console.error('SCHEDULED-STDERR:', stderr.slice(-1500)); throw error }
    const history = JSON.parse(historyText)
    assert.equal(history.runs[0].status, 'skipped'); assert.equal(history.runs[0].count, 0)
    assert.match(history.runs[0].error, /正在进行/)
    await assert.rejects(fs.stat(path.join(root, 'unexpected-scan.txt')), { code: 'ENOENT' })
    assert.equal(await fs.readFile(path.join(root, 'sample.txt'), 'utf8'), 'synthetic sample must remain untouched')
    assert.equal(await fs.readFile(ignoredChild, 'utf8'), 'ignored nested fixture must remain untouched')
    trace('finish-uninstall')
    await electron.evaluate(() => global.operationFixture.finish())
    let status
    for (let attempt = 0; attempt < 100; attempt++) {
      status = await page.evaluate(id => window.trashVoidAPI.applicationUninstallStatus(id), job.id)
      if (status.state !== 'running') break
      await new Promise(done => setTimeout(done, 50))
    }
    assert.equal(status.state, 'removed')
    assert.equal(await electron.evaluate(() => global.operationFixture.gate.busy()), false)
    const after = await page.evaluate(() => window.trashVoidAPI.cleanup('invalid-fixture-token', [], false))
    assert.equal(after.status, 'expired')
    trace('complete')
    const report = { passed: true, artifactKind: packaged ? 'asar' : 'source-directory', realPackagedMainAndPreload: packaged, realMainAndPreload: true, actualWindowsCrossProcessProtection: true, nativeAliasCovered,
      realUserFilesOrAppsMutated: false, output: root,
      checks: ['packaged duplicate RPC rejects shared-data keeper with zero recycle calls', 'packaged file inspection returns bounded local-only diagnostics', 'packaged ignore RPC protects nested cache children', 'uninstall IPC stays protected until its completion', 'concurrent deletion rejected', 'window close and app quit blocked while busy', 'separate scheduled process skips without scanning', 'skip reason persisted', 'fixture unchanged', 'protection released after completion'] }
    await fs.writeFile(path.join(root, 'report.json'), JSON.stringify(report, null, 2))
    console.log(JSON.stringify(report))
  } catch (error) {
    console.error(error)
    throw error
  } finally {
    trace('dispose')
    if (electron) {
      const timer = setTimeout(() => electron.process().kill(), 10000)
      try {
        trace('dispose-finish')
        await electron.evaluate(() => global.operationFixture.finish()).catch(() => {})
        trace('dispose-close')
        await electron.close()
      } finally { clearTimeout(timer) }
    }
    await fs.rm(duplicateRoot, { recursive: true, force: true })
  }
}
run().catch(error => { console.error(error); process.exitCode = 1 })
