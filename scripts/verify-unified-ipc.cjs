const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const path = require('node:path')
const os = require('node:os')
const { _electron } = require(process.env.PLAYWRIGHT_MODULE || 'C:/Users/qsrgu/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright')

async function run() {
  const source = process.argv[2]
  if (!path.isAbsolute(source || '')) throw Error('Explicit candidate archive or source root required')
  const parent = os.tmpdir(), root = await fs.mkdtemp(path.join(parent, 'tv-unified-ipc-'))
  const temp = path.join(root, 'data', 'Temp')
  await fs.mkdir(temp, { recursive: true })
  const old = new Date(Date.now() - 7 * 86400000)
  for (let i = 0; i < 123; i++) { const file = path.join(temp, 'fixture-' + i + '.tmp'); await fs.writeFile(file, 'identical isolated content'); await fs.utimes(file, old, old) }
  const env = { ...process.env, TV_UNIFIED_IPC_ROOT: root, TV_UNIFIED_IPC_SOURCE: source }
  delete env.ELECTRON_RUN_AS_NODE
  let electron
  try {
    electron = await _electron.launch({ executablePath: path.resolve(require('../package.json').build.electronDist, 'electron.exe'), args: [path.resolve('scripts/fixtures/unified-production-main.cjs')], env })
    const page = await electron.firstWindow(), errors = []
    page.on('pageerror', error => errors.push(error.message)); page.setDefaultTimeout(90000)
    await page.waitForFunction(() => window.trashVoidAPI?.unifiedScan)
    await page.getByRole('status', { name: '统一扫描进度' }).getByText(/完整扫描已完成/).waitFor()
    const drive = path.parse(root).root.slice(0, 2)
    const results = await page.evaluate(async drive => {
      const api = window.trashVoidAPI
      const large = await api.findLargeFiles(drive)
      const largeLast = await api.largeFilesPage(large.token, 100)
      const search = await api.searchLocal('fixture-', drive, { kind: 'file', minFileMB: 0, minSoftwareMB: 0 })
      const searchLast = await api.searchPage(search.sessionToken, 100, false, 'file')
      const duplicates = await api.findDuplicates(drive)
      const copies = duplicates.groups.length ? await api.duplicateCopiesPage(duplicates.token, duplicates.groups[0].id, 100) : null
      const daily = await api.scanDrive(drive, 'unified-ipc-daily')
      const group = daily.indexedCleanup?.summary.groups.find(group => group.risk === 'safe')
      const dailyLast = group ? await api.indexedCleanupPage(daily.indexedCleanup.token, group.key, 120, null, true) : null
      const capacity = await api.scanCapacity(drive, 'unified-ipc-capacity')
      const applications = await api.getApplicationInventory()
      return { large: large.total, largeLast: largeLast.items.length, search: search.total, searchLast: searchLast.items.length,
        duplicateCopies: copies?.total, lastCopies: copies?.copies.length, daily: daily.indexedCleanup?.summary.total,
        dailyLast: dailyLast?.items.length, ruleError: daily.cleanupRuleError, capacity: capacity.files, applications: applications.items.length, token: large.token }
    }, drive)
    console.log(JSON.stringify({ phase: 'source-analysis-results', ...results }))
    assert.equal(results.large, 123); assert.equal(results.largeLast, 23)
    assert.equal(results.search, 123); assert.equal(results.searchLast, 23)
    assert.equal(results.duplicateCopies, 123); assert.equal(results.lastCopies, 23)
    assert.equal(results.daily, 123); assert.equal(results.dailyLast, 3); assert.equal(results.capacity, 123)
    assert.equal((await electron.evaluate(() => global.unifiedTrace.scans)).length, 1, 'all foreground analyses reuse one scan')
    await page.evaluate(drive => window.trashVoidAPI.diskMonitorCheck(drive), drive)
    assert.equal((await electron.evaluate(() => global.unifiedTrace.scans)).length, 2, 'manual disk check explicitly updates the shared record once')
    assert.equal((await page.evaluate(token => window.trashVoidAPI.largeFilesPage(token, 100), results.token)).items.length, 23, 'old active pagination retains its own source')
    await page.evaluate(() => window.trashVoidAPI.clearScanRecords())
    assert.equal((await page.evaluate(() => window.trashVoidAPI.scanRecordInfo())).bytes, 0)
    await new Promise(resolve => setTimeout(resolve, 150))
    assert.equal((await electron.evaluate(() => global.unifiedTrace.scans)).length, 2)
    assert.equal(await fs.readFile(path.join(temp, 'fixture-0.tmp'), 'utf8'), 'identical isolated content')
    assert.deepEqual(errors, [])
    console.log(JSON.stringify({ passed: true, sourceKind: source.endsWith('.asar') ? 'packaged' : 'source', realMainPreloadAndIndex: true, isolatedScopeOnly: true, actualUserMutations: 0, ...results }))
  } catch (error) {
    if (electron) {
      const page = await electron.firstWindow().catch(() => null)
      console.error(JSON.stringify({ text: (await page?.locator('body').innerText())?.slice(0, 1600), status: await page?.locator('[aria-label="统一扫描进度"]').evaluateAll(nodes => nodes.map(node => node.outerHTML)), trace: await electron.evaluate(() => global.unifiedTrace).catch(() => null) }))
    }
    throw error
  } finally {
    if (electron) { const timer = setTimeout(() => electron.process().kill(), 10000); try { await electron.close() } finally { clearTimeout(timer) } }
    assert.equal(path.dirname(root), parent); assert.ok(path.basename(root).startsWith('tv-unified-ipc-')); await fs.rm(root, { recursive: true, force: true })
  }
}
run().catch(error => { console.error(error); process.exitCode = 1 })
