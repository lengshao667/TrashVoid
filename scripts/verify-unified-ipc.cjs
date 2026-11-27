const { revealWorkspaceTools } = require('./fixtures/workspace-nav.cjs')
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const path = require('node:path')
const os = require('node:os')
const { randomUUID } = require('node:crypto')
const { inside } = require('../electron/unified-index-store')
const { _electron } = require(process.env.PLAYWRIGHT_MODULE || 'C:/Users/qsrgu/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright')

function waitForFixtureReader(electron, scenario) {
  return electron.evaluate(async (_app, name) => {
    const deadline = Date.now() + 10000
    while (!global.fixtureReadPaused && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 10))
    if (!global.fixtureReadPaused) throw Error('Reader did not start for ' + name)
  }, scenario)
}

async function run() {
  const source = process.argv[2]
  if (!path.isAbsolute(source || '')) throw Error('Explicit candidate archive or source root required')
  const parent = os.tmpdir(), root = await fs.mkdtemp(path.join(parent, 'tv-unified-ipc-'))
  const temp = path.join(root, 'data', 'Temp')
  await fs.mkdir(temp, { recursive: true })
  const outside = path.join(root, 'data', 'Unselected'), legacyDirectory = path.join(root, 'user-data', 'scan-records')
  await fs.mkdir(outside); await fs.mkdir(legacyDirectory, { recursive: true })
  if (process.env.TV_IPC_LARGE_EXCLUSIONS === '1') {
    const items = Array.from({ length: 12000 }, (_, i) => ({ path: path.join(root, 'not-present', `ignored-${i}.tmp`) }))
    await fs.writeFile(path.join(root, 'user-data', 'cleanup-exclusions.json'), JSON.stringify({ version: 1, items }))
  }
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
    await revealWorkspaceTools(page)
    for (const name of ['搜索', '空间', '应用', '磁盘监管', '日常清理']) {
      if (['搜索', '空间', '磁盘监管'].includes(name)) await revealWorkspaceTools(page)
      await page.locator('.workspace-nav').getByRole('button', { name, exact: true }).evaluate(button => button.click())
    }
    // Large files and duplicates now live inside the space page.
    for (const name of ['重复文件', '大文件']) {
      await revealWorkspaceTools(page)
      await page.locator('.workspace-nav').getByRole('button', { name: '空间', exact: true }).evaluate(button => button.click())
      await page.getByRole('button', { name, exact: true }).evaluate(button => button.click())
    }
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
      const pageStart = performance.now()
      const firstCopies = duplicates.groups.length ? await api.duplicateCopiesPage(duplicates.token, duplicates.groups[0].id, 0) : null
      const duplicateFirstPageMs = Math.round(performance.now() - pageStart)
      const daily = await api.scanDrive(drive, 'unified-ipc-daily')
      const group = daily.indexedCleanup?.summary.groups.find(group => group.risk === 'safe')
      const dailyLast = group ? await api.indexedCleanupPage(daily.indexedCleanup.token, group.key, 120, null, true) : null
      const capacity = await api.scanCapacity(drive, 'unified-ipc-capacity', { root: scope })
      const lastDirectories = await api.getCapacityChildren(capacity.capacityToken, scope, 120, 30)
      const nested = await api.getCapacityChildren(capacity.capacityToken, scope + '\\group-0', 0, 30)
      await api.diskMonitorCheck(drive, { root: scope })
      const monitor = await api.diskMonitorReport({ drive, scopeRoot: scope, minimumMb: 0 })
      const legacyMonitor = await api.diskMonitorReport({ drive })
      const applications = await api.getApplicationInventory()
      const leftovers = await api.findLeftovers({ drive, root: scope })
      const report = await api.getReportData(drive)
      const nestedAfter = await api.getCapacityChildren(capacity.capacityToken, scope + '\\group-0', 0, 30)
      return { large: large.total, largeLast: largeLast.items.length, search: search.total, searchLast: searchLast.items.length, searchToken: search.sessionToken,
        duplicateCopies: copies?.total, lastCopies: copies?.copies.length, firstCopies: firstCopies?.copies.length, duplicateFirstPageMs, duplicateToken: duplicates.token, daily: daily.indexedCleanup?.summary.total,
        dailyLast: dailyLast?.items.length, dailyToken: daily.indexedCleanup?.token, dailyGroup: group?.key, dailyLastId: dailyLast?.items[0]?.id, ruleError: daily.cleanupRuleError, capacity: capacity.files, applications: applications.items.length, token: large.token,
        rejected, rootCount: capacity.rootCount, capacityToken: capacity.capacityToken, lastDirectories: lastDirectories.children.length, nestedTotal: nested.total, nestedAfter: nestedAfter.total, nestedItems: nested.children.map(({ name, kind, bytes }) => ({ name, kind, bytes })), scope: capacity.root, wholeDrive: capacity.wholeDrive, difference: capacity.usedSpaceDifference,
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
    assert.equal(results.firstCopies, 50)
    assert.equal(results.daily, 123); assert.equal(results.dailyLast, 3); assert.equal(results.capacity, 123)
    assert.equal(results.rootCount, 123); assert.equal(results.lastDirectories, 3)
    assert.deepEqual(results.nestedItems, [{ name: 'fixture-0.tmp', kind: 'file', bytes: Buffer.byteLength('identical isolated content') }])
    assert.equal(results.nestedTotal, 1)
    assert.equal(results.nestedAfter, 1, 'other feature scans must not retire a live capacity snapshot')
    assert.equal(results.scope, temp); assert.equal(results.wholeDrive, false); assert.equal(results.difference, null)
    assert.equal(results.monitorBaseline, true); assert.equal(results.monitorRecorded, true); assert.equal(results.legacyMonitorRecorded, false)
    const recordRoot = path.join(root, 'user-data', 'scoped-records')
    const searchAnalyses = async () => {
      const entries = await fs.readdir(recordRoot, { recursive: true, withFileTypes: true }), found = []
      for (const entry of entries) {
        if (!entry.isFile() || !/^analysis-[a-f0-9-]+\.sqlite$/.test(entry.name)) continue
        const filename = path.join(entry.parentPath || entry.path, entry.name)
        try {
          const db = require('../electron/indexed-analysis-store').openAnalysis(filename)
          try { if (db.prepare("SELECT value FROM meta WHERE key='analysis'").get()?.value === 'search') found.push(filename) } finally { db.close() }
        } catch (error) { if (error.code !== 'ENOENT' && !/unable to open database file/i.test(error.message)) throw error }
      }
      return found
    }
    const oldSearchRecords = await searchAnalyses()
    assert.equal(oldSearchRecords.length, 1)
    await page.evaluate(() => window.trashVoidAPI.cancelSearch())
    await assert.rejects(page.evaluate(token => window.trashVoidAPI.searchPage(token, 0, false, 'file'), results.searchToken), /过期|失效/)
    let searchRetired = false
    for (let attempt = 0; attempt < 100 && !searchRetired; attempt++) {
      searchRetired = !(await searchAnalyses()).includes(oldSearchRecords[0])
      if (!searchRetired) await new Promise(resolve => setTimeout(resolve, 20))
    }
    assert.equal(searchRetired, true, 'leaving search must retire its analysis in the background')
    const traceBeforeDirect = await electron.evaluate(() => ({ requests: global.unifiedTrace.requests.length, enumerations: global.unifiedTrace.enumerations.length }))
    const directSearch = await page.evaluate(({ drive, scope, target }) => window.trashVoidAPI.searchLocal(target, drive,
      { root: scope, kind: 'file', minFileMB: 0, minSoftwareMB: 0 }), { drive, scope: temp, target: files[0] })
    assert.equal(directSearch.total, 1); assert.equal(directSearch.checked, 1)
    assert.deepEqual(directSearch.items.map(item => item.path), [files[0]])
    const directTrace = await electron.evaluate(() => global.unifiedTrace)
    assert.deepEqual(directTrace.requests.slice(traceBeforeDirect.requests).map(request => request.scopes), [[files[0]]], 'absolute file path must narrow the scan to that file')
    assert.deepEqual(directTrace.enumerations.slice(traceBeforeDirect.enumerations), [], 'absolute file path must not enumerate directories')
    await page.evaluate(() => window.trashVoidAPI.cancelSearch())
    let directRetired = false
    for (let attempt = 0; attempt < 100 && !directRetired; attempt++) {
      directRetired = (await searchAnalyses()).length === 0
      if (!directRetired) await new Promise(resolve => setTimeout(resolve, 20))
    }
    assert.equal(directRetired, true, 'absolute-path search must release its analysis')
    const directoryTarget = path.dirname(files[0])
    const traceBeforeDirectory = await electron.evaluate(() => ({ requests: global.unifiedTrace.requests.length, enumerations: global.unifiedTrace.enumerations.length }))
    const directorySearch = await page.evaluate(({ drive, scope, target }) => window.trashVoidAPI.searchLocal('"' + target + '"', drive,
      { root: scope, kind: 'file', minFileMB: 0, minSoftwareMB: 0 }), { drive, scope: temp, target: directoryTarget })
    assert.equal(directorySearch.total, 1); assert.deepEqual(directorySearch.items.map(item => item.path), [files[0]])
    const directoryTrace = await electron.evaluate(() => global.unifiedTrace)
    assert.deepEqual(directoryTrace.requests.slice(traceBeforeDirectory.requests).map(request => request.scopes), [[directoryTarget]])
    assert.deepEqual(directoryTrace.enumerations.slice(traceBeforeDirectory.enumerations), [directoryTarget])
    await page.evaluate(() => window.trashVoidAPI.cancelSearch())
    let directoryRetired = false
    for (let attempt = 0; attempt < 100 && !directoryRetired; attempt++) {
      directoryRetired = (await searchAnalyses()).length === 0
      if (!directoryRetired) await new Promise(resolve => setTimeout(resolve, 20))
    }
    assert.equal(directoryRetired, true, 'directory-path search must release its analysis')
    const beforeOutside = await electron.evaluate(() => global.unifiedTrace.requests.length)
    await assert.rejects(page.evaluate(({ drive, scope, target }) => window.trashVoidAPI.searchLocal(target, drive,
      { root: scope, kind: 'file', minFileMB: 0 }), { drive, scope: temp, target: unselected }), /所选磁盘/)
    assert.equal(await electron.evaluate(() => global.unifiedTrace.requests.length), beforeOutside, 'outside path must fail before scanning')
    const analysisFiles = async () => new Set((await fs.readdir(recordRoot, { recursive: true, withFileTypes: true }))
      .filter(item => item.isFile() && /^analysis-[a-f0-9-]+\.sqlite$/.test(item.name))
      .map(item => path.join(item.parentPath || item.path, item.name)))
    const previousAnalyses = await analysisFiles()
    const replacement = await page.evaluate(({ drive, scope }) => window.trashVoidAPI.findDuplicates(drive, { root: scope }), { drive, scope: temp })
    assert.equal(replacement.groups[0].copiesTotal, 123)
    await assert.rejects(page.evaluate(token => window.trashVoidAPI.duplicatesPage(token, 0), results.duplicateToken), /失效|过期|变化/)
    let removedOld = false
    for (let attempt = 0; attempt < 100 && !removedOld; attempt++) {
      const current = await analysisFiles()
      removedOld = [...previousAnalyses].some(filename => !current.has(filename)) && [...current].some(filename => !previousAnalyses.has(filename))
      if (!removedOld) await new Promise(resolve => setTimeout(resolve, 20))
    }
    assert.equal(removedOld, true, 'replaced duplicate analysis must be retired in the background')
    await fs.appendFile(files[0], ' growth')
    const monitorUpdate = await page.evaluate(async ({ drive, scope }) => {
      await window.trashVoidAPI.diskMonitorCheck(drive, { root: scope })
      return window.trashVoidAPI.diskMonitorReport({ drive, scopeRoot: scope, minimumMb: 0 })
    }, { drive, scope: temp })
    assert.equal(monitorUpdate.added, 7)
    const historyId = await electron.evaluate(async (_electron, { scope, id }) => {
      const record = { name: 'Isolated fixture app', registryKey: 'HKCU\\Fixture\\Uninstall', location: scope }
      const baseline = await global.fixtureResidueManager.capture(record)
      if (baseline.tree.files.length !== 123 || baseline.tree.partial) throw Error('Own fixture baseline was not captured completely: ' + JSON.stringify({ files: baseline.tree.files.length, partial: baseline.tree.partial, blocked: baseline.blocked, warnings: baseline.warnings }))
      return global.fixtureHistoryStore.remember({ id, record, baseline, restartRequired: false })
    }, { scope: temp, id: randomUUID() })
    const residue = await page.evaluate(id => window.trashVoidAPI.inspectUninstallHistory(id), historyId)
    assert.equal(residue.items.length, 123); assert.equal(residue.partial, false)
    assert.ok(residue.items.every(item => inside(item.target, temp)))
    const readsBeforeCancellation = await electron.evaluate(() => global.unifiedTrace.requests.length)
    await electron.evaluate(() => { global.fixturePauseAfterRead = true })
    await page.evaluate(({ drive, scope }) => {
      const api = window.trashVoidAPI
      window.fixtureStopProgress = api.onUnifiedScanProgress(value => { if (value.label === '大文件' && value.scopeManaged) window.fixtureTaskId = value.taskId })
      window.fixtureCancelledRun = api.findLargeFiles(drive, { root: scope }).then(() => ({ unexpectedSuccess: true }), error => ({ message: error.message }))
    }, { drive, scope: temp })
    await waitForFixtureReader(electron, 'manual cancellation')
    const stopped = await page.evaluate(async () => {
      const reply = await window.trashVoidAPI.cancelScopedTask(window.fixtureTaskId)
      const result = await window.fixtureCancelledRun; window.fixtureStopProgress()
      return { reply, result, busy: (await window.trashVoidAPI.scanRecordInfo()).busy }
    })
    assert.equal(stopped.reply.stopped, true); assert.match(stopped.result.message, /停止/); assert.equal(stopped.busy, false)
    const trace = await electron.evaluate(() => global.unifiedTrace)
    assert.equal(trace.requests.length, readsBeforeCancellation + 1, 'manual cancellation reaches exactly one isolated reader')
    assert.ok(trace.enumerations.length > 0)
    assert.deepEqual(trace.scopeViolations, [])
    assert.ok(trace.enumerations.every(directory => inside(directory, temp)), 'no sibling or disk-root enumeration')
    assert.ok(trace.requests.every(request => request.scopes?.length && request.scopes.every(scope => inside(scope, temp))))
    assert.equal((await page.evaluate(token => window.trashVoidAPI.largeFilesPage(token, 100), results.token)).items.length, 23, 'old active pagination retains its own source')
    const ignored = await page.evaluate(({ token, id }) => window.trashVoidAPI.ignoreCleanupSelection(token, { groups: [], included: [id], excluded: [] }), { token: results.dailyToken, id: results.dailyLastId })
    assert.equal(ignored.ignored.length, 1)
    assert.equal(ignored.ignored[0].id, results.dailyLastId)
    assert.ok(inside(ignored.ignored[0].path, temp))
    assert.ok(ignored.items.some(item => item.path === ignored.ignored[0].path))
    const readsBeforeClear = await electron.evaluate(() => global.unifiedTrace.scans.length)
    await page.evaluate(() => window.trashVoidAPI.clearScanRecords())
    await assert.rejects(page.evaluate(({ token, scope }) => window.trashVoidAPI.getCapacityChildren(token, scope + '\\group-0'), { token: results.capacityToken, scope: temp }), /过期|失效/)
    assert.equal((await page.evaluate(() => window.trashVoidAPI.scanRecordInfo())).bytes, 0)
    await new Promise(resolve => setTimeout(resolve, 150))
    assert.equal(await electron.evaluate(() => global.unifiedTrace.scans.length), readsBeforeClear, 'clearing cannot trigger a rebuild')
    assert.equal((await page.evaluate(() => window.trashVoidAPI.uninstallResidueHistory())).records[0].id, historyId, 'clearing scan records preserves encrypted uninstall history')
    // Clearing also retires the older full-disk snapshots, so that folder is gone afterwards.
    await assert.rejects(fs.readFile(legacy, 'utf8'), /ENOENT/)
    assert.equal(await fs.readFile(unselected, 'utf8'), 'not selected')
    for (const file of files) assert.equal(await fs.readFile(file, 'utf8'), 'identical isolated content' + (file === files[0] ? ' growth' : ''))
    assert.deepEqual(errors, [])
    for (const feature of ['large', 'duplicates', 'search', 'capacity', 'daily']) {
      await electron.evaluate(() => { global.fixturePauseAfterRead = true; global.fixtureAllowInvalidation = true })
      await page.evaluate(({ drive, scope, feature }) => {
        const api = window.trashVoidAPI
        const request = feature === 'large' ? api.findLargeFiles(drive, { root: scope })
          : feature === 'duplicates' ? api.findDuplicates(drive, { root: scope })
            : feature === 'search' ? api.searchLocal('fixture-', drive, { root: scope, kind: 'file', minFileMB: 0 })
              : feature === 'capacity' ? api.scanCapacity(drive, 'fixture-invalidated-capacity', { root: scope })
                : api.scanDrive(drive, 'fixture-invalidated-daily')
        window.fixtureInvalidatedScan = request.then(result => result.cancelled ? { cancelled: true } : { unexpectedSuccess: true }, error => ({ message: error.message }))
      }, { drive, scope: temp, feature })
      await electron.evaluate(async () => {
        const until = Date.now() + 10000
        while (!global.fixtureReadPaused && Date.now() < until) await new Promise(resolve => setTimeout(resolve, 10))
        if (!global.fixtureReadPaused) throw Error('Isolated scan did not reach its cancellation barrier')
      })
      const invalidated = await page.evaluate(async () => {
        const mutation = await window.trashVoidAPI.trashInspectedFile('fixture-invalidate')
        return { mutation, scan: await window.fixtureInvalidatedScan }
      })
      assert.equal(invalidated.mutation.success, true)
      if (feature === 'capacity') assert.equal(invalidated.scan.cancelled, true)
      else assert.match(invalidated.scan.message, /停止|替换|cancelled/i)
      assert.equal(invalidated.scan.unexpectedSuccess, undefined)
    }
    assert.equal(await electron.evaluate(() => global.fixtureInvalidations), 5)
    for (const feature of ['search', 'capacity']) {
      const before = await electron.evaluate(() => global.unifiedTrace.requests.length)
      await electron.evaluate(() => { global.fixturePauseScope = true })
      await page.evaluate(({ drive, scope, feature }) => {
        const api = window.trashVoidAPI
        const request = feature === 'search' ? api.searchLocal('fixture-', drive, { root: scope, kind: 'file', minFileMB: 0 })
          : api.scanCapacity(drive, 'fixture-preflight-capacity', { root: scope })
        window.fixturePreflightScan = request.then(() => ({ unexpectedSuccess: true }), error => ({ message: error.message }))
      }, { drive, scope: temp, feature })
      await electron.evaluate(async () => {
        const until = Date.now() + 10000
        while (!global.fixtureScopePaused && Date.now() < until) await new Promise(resolve => setTimeout(resolve, 10))
        if (!global.fixtureScopePaused) throw Error('Isolated scope validation did not pause')
      })
      await page.evaluate(() => window.trashVoidAPI.trashInspectedFile('fixture-invalidate'))
      await electron.evaluate(() => global.fixtureReleaseScope())
      const result = await page.evaluate(() => window.fixturePreflightScan)
      assert.equal(result.unexpectedSuccess, undefined); assert.match(result.message, /文件已变化/)
      assert.equal(await electron.evaluate(() => global.unifiedTrace.requests.length), before, 'invalidated preflight must not start a scan')
    }
    assert.equal(await electron.evaluate(() => global.fixtureInvalidations), 7)
    await electron.evaluate(() => { global.fixtureAllowInvalidation = false })
    for (const file of files) assert.equal(await fs.readFile(file, 'utf8'), 'identical isolated content' + (file === files[0] ? ' growth' : ''))
    await electron.evaluate(() => { global.fixtureDuplicateRecordFailure = true })
    const recordFailure = await page.evaluate(async ({ drive, scope }) => {
      const api = window.trashVoidAPI, plan = await api.findDuplicates(drive, { root: scope })
      const outcome = await api.trashDuplicates(plan.token, 'fixture-group', 'fixture-keeper')
      try { await api.duplicatesPage(plan.token, 0); return { outcome, staleResultAccepted: true } }
      catch (error) { return { outcome, error: error.message } }
    }, { drive, scope: temp })
    assert.equal(recordFailure.outcome.count, 0); assert.equal(recordFailure.outcome.needsRescan, true)
    assert.equal(recordFailure.staleResultAccepted, undefined); assert.match(recordFailure.error, /失效/)
    await electron.evaluate(() => { global.fixtureDuplicateRecordFailure = 'moved' })
    const retired = await page.evaluate(async ({ drive, scope }) => {
      const api = window.trashVoidAPI, plan = await api.findDuplicates(drive, { root: scope })
      const outcome = await api.trashDuplicates(plan.token, 'fixture-group', 'fixture-keeper')
      try { await api.duplicatesPage(plan.token, 0); return { outcome, staleResultAccepted: true } }
      catch (error) { return { outcome, error: error.message } }
    }, { drive, scope: temp })
    assert.equal(retired.outcome.count, 1); assert.equal(retired.staleResultAccepted, undefined); assert.match(retired.error, /失效/)
    await electron.evaluate(() => { global.fixtureDuplicateRecordFailure = false })
    const tasksBeforeQuit = await electron.evaluate(() => global.unifiedTrace.requests.length)
    await electron.evaluate(() => { global.fixturePauseAfterRead = true; global.fixtureQuitDelay = 250; global.fixtureQuitAudit = true })
    await page.evaluate(({ drive, scope }) => {
      window.fixtureQuitScan = window.trashVoidAPI.findLargeFiles(drive, { root: scope }).catch(() => null)
    }, { drive, scope: temp })
    await waitForFixtureReader(electron, 'quit cancellation')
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
    assert.equal(quitAudit.readerStillRunning, false); assert.equal(quitAudit.tasks, tasksBeforeQuit + 1); assert.deepEqual(quitAudit.violations, [])
    console.log(JSON.stringify({ passed: true, sourceKind: source.endsWith('.asar') ? 'packaged' : 'source', realMainPreloadAndIndex: true, isolatedScopeOnly: true, mutationCancelsScans: true, preflightInvalidation: true, recordFailureInvalidates: true, movedResultRetires: true, quitWaitsForActualReader: true, quitBlocksNewWork: true, actualUserMutations: 0, monitorAdded: monitorUpdate.added, ...results }))
  } catch (error) {
    console.error(error)
    if (electron) {
      const page = await electron.firstWindow().catch(() => null)
      const text = page ? await page.locator('body').innerText({ timeout: 1500 }).catch(() => null) : null
      console.error(JSON.stringify({ text: text?.slice(0, 1600), trace: await electron.evaluate(() => ({ requests: global.unifiedTrace.requests, scopeViolations: global.unifiedTrace.scopeViolations, enumerations: global.unifiedTrace.enumerations.length })).catch(() => null) }))
    }
    throw error
  } finally {
    if (electron) { const timer = setTimeout(() => electron.process().kill(), 10000); try { await electron.close() } finally { clearTimeout(timer) } }
    assert.equal(path.dirname(root), parent); assert.ok(path.basename(root).startsWith('tv-unified-ipc-')); await fs.rm(root, { recursive: true, force: true })
  }
}
run().catch(error => { console.error(error); process.exitCode = 1 })
