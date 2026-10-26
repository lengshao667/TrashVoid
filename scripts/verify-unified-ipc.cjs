const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const path = require('node:path')
const os = require('node:os')
const { randomUUID } = require('node:crypto')
const { inside } = require('../electron/unified-index-store')
const { _electron } = require(process.env.PLAYWRIGHT_MODULE || 'C:/Users/qsrgu/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright')

async function run() {
  const source = process.argv[2]
  if (!path.isAbsolute(source || '')) throw Error('Explicit candidate archive or source root required')
  const parent = os.tmpdir(), root = await fs.mkdtemp(path.join(parent, 'tv-unified-ipc-'))
  const temp = path.join(root, 'data', 'Temp')
  await fs.mkdir(temp, { recursive: true })
  const outside = path.join(root, 'data', 'Unselected'), legacyDirectory = path.join(root, 'user-data', 'scan-records')
  await fs.mkdir(outside); await fs.mkdir(legacyDirectory, { recursive: true })
  const legacy = path.join(legacyDirectory, 'legacy-full-index.audit'), unselected = path.join(outside, 'fixture-private.tmp')
  await fs.writeFile(legacy, 'preserve retired full-disk records'); await fs.writeFile(unselected, 'not selected')
  const old = new Date(Date.now() - 7 * 86400000)
  const files = []
  for (let i = 0; i < 123; i++) {
    const file = path.join(temp, ...(i < 63 ? ['group-' + i] : []), 'fixture-' + i + '.tmp')
    await fs.mkdir(path.dirname(file), { recursive: true }); await fs.writeFile(file, 'identical isolated content'); await fs.utimes(file, old, old); files.push(file)
  }
  const env = { ...process.env, TV_UNIFIED_IPC_ROOT: root, TV_UNIFIED_IPC_SOURCE: source }
  delete env.ELECTRON_RUN_AS_NODE
  let electron
  try {
    electron = await _electron.launch({ executablePath: path.resolve(require('../package.json').build.electronDist, 'electron.exe'), args: [path.resolve('scripts/fixtures/unified-production-main.cjs')], env })
    const page = await electron.firstWindow(), errors = []
    page.on('pageerror', error => errors.push(error.message)); page.setDefaultTimeout(90000)
    await page.waitForFunction(() => window.trashVoidAPI?.selectScanScope)
    await page.evaluate(() => localStorage.setItem('trashvoid-onboarding-v1', 'done'))
    await page.reload(); await page.locator('.workspace-brand').waitFor()
    // Behavioral verification only: this reload is not a timed cold-launch baseline.
    await new Promise(resolve => setTimeout(resolve, 250))
    assert.equal((await electron.evaluate(() => global.unifiedTrace.scans)).length, 0, 'startup cannot enumerate')
    // The isolated IPC fixture hides its OS window. Invoke the real Vue handler;
    // mouse actionability and layout are checked by the separate visible UI test.
    for (const name of ['大文件', '重复文件', '搜索', '空间', '应用', '磁盘监管', '日常清理']) await page.locator('.workspace-nav').getByRole('button', { name, exact: true }).evaluate(button => button.click())
    assert.equal((await electron.evaluate(() => global.unifiedTrace.scans)).length, 0, 'browsing pages cannot enumerate')
    const drive = path.parse(root).root.slice(0, 2)
    const results = await page.evaluate(async ({ drive, scope }) => {
      const api = window.trashVoidAPI
      const rejected = []
      for (const [name, call] of [
        ['retired full scan', () => api.unifiedScan(drive)],
        ['retired permission repair', () => api.retryUnifiedPermissions(drive, 'old-generation', '0'.repeat(64))],
        ['large without scope', () => api.findLargeFiles(drive)],
        ['search without scope', () => api.searchLocal('fixture-', drive, { kind: 'file', minFileMB: 0 })],
        ['capacity without scope', () => api.scanCapacity(drive, 'missing-scope')],
        ['monitor without scope', () => api.diskMonitorCheck(drive)],
        ['old folders without scope', () => api.findLeftovers()],
        ['export without completed results', () => api.getReportData(drive)]
      ]) {
        try { await call(); throw Error('request unexpectedly succeeded: ' + name) }
        catch (error) { if (/unexpectedly succeeded/.test(error.message)) throw error; rejected.push(name) }
      }
      const large = await api.findLargeFiles(drive, { root: scope })
      const largeLast = await api.largeFilesPage(large.token, 100)
      const search = await api.searchLocal('fixture-', drive, { root: scope, kind: 'file', minFileMB: 0, minSoftwareMB: 0 })
      const searchLast = await api.searchPage(search.sessionToken, 100, false, 'file')
      const duplicates = await api.findDuplicates(drive, { root: scope })
      const copies = duplicates.groups.length ? await api.duplicateCopiesPage(duplicates.token, duplicates.groups[0].id, 100) : null
      const daily = await api.scanDrive(drive, 'unified-ipc-daily')
      const group = daily.indexedCleanup?.summary.groups.find(group => group.risk === 'safe')
      const dailyLast = group ? await api.indexedCleanupPage(daily.indexedCleanup.token, group.key, 120, null, true) : null
      const capacity = await api.scanCapacity(drive, 'unified-ipc-capacity', { root: scope })
      const lastDirectories = await api.getCapacityChildren(capacity.capacityToken, scope, 120, 30)
      await api.diskMonitorCheck(drive, { root: scope })
      const monitor = await api.diskMonitorReport({ drive, scopeRoot: scope, minimumMb: 0 })
      const legacyMonitor = await api.diskMonitorReport({ drive })
      const applications = await api.getApplicationInventory()
      const leftovers = await api.findLeftovers({ drive, root: scope })
      const report = await api.getReportData(drive)
      return { large: large.total, largeLast: largeLast.items.length, search: search.total, searchLast: searchLast.items.length,
        duplicateCopies: copies?.total, lastCopies: copies?.copies.length, daily: daily.indexedCleanup?.summary.total,
        dailyLast: dailyLast?.items.length, ruleError: daily.cleanupRuleError, capacity: capacity.files, applications: applications.items.length, token: large.token,
        rejected, rootCount: capacity.rootCount, lastDirectories: lastDirectories.children.length, scope: capacity.root, wholeDrive: capacity.wholeDrive, difference: capacity.usedSpaceDifference,
        monitorBaseline: monitor.baseline, monitorRecorded: monitor.recorded, legacyMonitorRecorded: legacyMonitor.recorded,
        oldFoldersPartial: leftovers.partial, reportFiles: report.largeFiles.length, reportCopies: report.duplicates[0].files.length }
    }, { drive, scope: temp })
    console.log(JSON.stringify({ phase: 'source-analysis-results', ...results }))
    assert.equal(results.large, 123); assert.equal(results.largeLast, 23)
    assert.equal(results.rejected.length, 8); assert.equal(results.oldFoldersPartial, false)
    assert.equal(results.reportFiles, 123); assert.equal(results.reportCopies, 123)
    assert.equal(await electron.evaluate(() => global.permissionLaunches), 0, 'a stale scope never reaches the privileged launcher')
    assert.equal(results.search, 123); assert.equal(results.searchLast, 23)
    assert.equal(results.duplicateCopies, 123); assert.equal(results.lastCopies, 23)
    assert.equal(results.daily, 123); assert.equal(results.dailyLast, 3); assert.equal(results.capacity, 123)
    assert.equal(results.rootCount, 123); assert.equal(results.lastDirectories, 3)
    assert.equal(results.scope, temp); assert.equal(results.wholeDrive, false); assert.equal(results.difference, null)
    assert.equal(results.monitorBaseline, true); assert.equal(results.monitorRecorded, true); assert.equal(results.legacyMonitorRecorded, false)
    await fs.appendFile(files[0], ' growth')
    const monitorUpdate = await page.evaluate(async ({ drive, scope }) => {
      await window.trashVoidAPI.diskMonitorCheck(drive, { root: scope })
      return window.trashVoidAPI.diskMonitorReport({ drive, scopeRoot: scope, minimumMb: 0 })
    }, { drive, scope: temp })
    assert.equal(monitorUpdate.added, 7)
    const historyId = await electron.evaluate(async (_electron, { scope, id }) => {
      const record = { name: 'Isolated fixture app', registryKey: 'HKCU\\Fixture\\Uninstall', location: scope }
      const baseline = await global.fixtureResidueManager.capture(record)
      if (baseline.tree.files.length !== 123 || baseline.tree.partial) throw Error('Own fixture baseline was not captured completely')
      return global.fixtureHistoryStore.remember({ id, record, baseline, restartRequired: false })
    }, { scope: temp, id: randomUUID() })
    const residue = await page.evaluate(id => window.trashVoidAPI.inspectUninstallHistory(id), historyId)
    assert.equal(residue.items.length, 123); assert.equal(residue.partial, false)
    assert.ok(residue.items.every(item => inside(item.target, temp)))
    await electron.evaluate(() => { global.fixturePauseAfterRead = true })
    await page.evaluate(({ drive, scope }) => {
      const api = window.trashVoidAPI
      window.fixtureStopProgress = api.onUnifiedScanProgress(value => { if (value.label === '大文件' && value.scopeManaged) window.fixtureTaskId = value.taskId })
      window.fixtureCancelledRun = api.findLargeFiles(drive, { root: scope }).then(() => ({ unexpectedSuccess: true }), error => ({ message: error.message }))
    }, { drive, scope: temp })
    await electron.evaluate(async () => { while (!global.fixtureReadPaused) await new Promise(resolve => setTimeout(resolve, 10)) })
    const stopped = await page.evaluate(async () => {
      const reply = await window.trashVoidAPI.cancelScopedTask(window.fixtureTaskId)
      const result = await window.fixtureCancelledRun; window.fixtureStopProgress()
      return { reply, result, busy: (await window.trashVoidAPI.scanRecordInfo()).busy }
    })
    assert.equal(stopped.reply.stopped, true); assert.match(stopped.result.message, /停止/); assert.equal(stopped.busy, false)
    const trace = await electron.evaluate(() => global.unifiedTrace)
    assert.equal(trace.requests.length, 11, 'eleven explicit tasks including a cancelled rescan; export never scans')
    assert.ok(trace.enumerations.length > 0)
    assert.deepEqual(trace.scopeViolations, [])
    assert.ok(trace.enumerations.every(directory => inside(directory, temp)), 'no sibling or disk-root enumeration')
    assert.ok(trace.requests.every(request => request.scopes?.length && request.scopes.every(scope => inside(scope, temp))))
    assert.equal((await page.evaluate(token => window.trashVoidAPI.largeFilesPage(token, 100), results.token)).items.length, 23, 'old active pagination retains its own source')
    await page.evaluate(() => window.trashVoidAPI.clearScanRecords())
    assert.equal((await page.evaluate(() => window.trashVoidAPI.scanRecordInfo())).bytes, 0)
    await new Promise(resolve => setTimeout(resolve, 150))
    assert.equal((await electron.evaluate(() => global.unifiedTrace.scans)).length, 11, 'clearing cannot trigger a rebuild')
    assert.equal((await page.evaluate(() => window.trashVoidAPI.uninstallResidueHistory())).records[0].id, historyId, 'clearing scan records preserves encrypted uninstall history')
    assert.equal(await fs.readFile(legacy, 'utf8'), 'preserve retired full-disk records')
    assert.equal(await fs.readFile(unselected, 'utf8'), 'not selected')
    for (const file of files) assert.equal(await fs.readFile(file, 'utf8'), 'identical isolated content' + (file === files[0] ? ' growth' : ''))
    assert.deepEqual(errors, [])
    await electron.evaluate(() => { global.fixturePauseAfterRead = true; global.fixtureQuitDelay = 250; global.fixtureQuitAudit = true })
    await page.evaluate(({ drive, scope }) => {
      window.fixtureQuitScan = window.trashVoidAPI.findLargeFiles(drive, { root: scope }).catch(() => null)
    }, { drive, scope: temp })
    await electron.evaluate(async () => { while (!global.fixtureReadPaused) await new Promise(resolve => setTimeout(resolve, 10)) })
    const process = electron.process(), exited = new Promise(resolve => process.once('exit', resolve))
    await electron.evaluate(({ app }) => { app.quit() })
    const duringQuit = await page.evaluate(async ({ drive, scope }) => {
      try { await window.trashVoidAPI.findLargeFiles(drive, { root: scope }); return 'unexpected scan' }
      catch (error) { return error.message }
    }, { drive, scope: temp })
    assert.match(duringQuit, /正在结束检查并退出/)
    let exitTimer
    try { await Promise.race([exited, new Promise((_, reject) => { exitTimer = setTimeout(() => reject(Error('Own test TV did not finish scoped shutdown')), 15000) })]) }
    finally { clearTimeout(exitTimer) }
    electron = null
    const quitAudit = JSON.parse(await fs.readFile(path.join(root, 'quit-audit.json'), 'utf8'))
    assert.equal(quitAudit.readerStillRunning, false); assert.equal(quitAudit.tasks, 12); assert.deepEqual(quitAudit.violations, [])
    console.log(JSON.stringify({ passed: true, sourceKind: source.endsWith('.asar') ? 'packaged' : 'source', realMainPreloadAndIndex: true, isolatedScopeOnly: true, quitWaitsForActualReader: true, quitBlocksNewWork: true, actualUserMutations: 0, monitorAdded: monitorUpdate.added, ...results }))
  } catch (error) {
    if (electron) {
      const page = await electron.firstWindow().catch(() => null)
      console.error(JSON.stringify({ text: (await page?.locator('body').innerText())?.slice(0, 1600), trace: await electron.evaluate(() => ({ requests: global.unifiedTrace.requests, scopeViolations: global.unifiedTrace.scopeViolations, enumerations: global.unifiedTrace.enumerations.length })).catch(() => null) }))
    }
    throw error
  } finally {
    if (electron) { const timer = setTimeout(() => electron.process().kill(), 10000); try { await electron.close() } finally { clearTimeout(timer) } }
    assert.equal(path.dirname(root), parent); assert.ok(path.basename(root).startsWith('tv-unified-ipc-')); await fs.rm(root, { recursive: true, force: true })
  }
}
run().catch(error => { console.error(error); process.exitCode = 1 })
