const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { _electron } = require(process.env.PLAYWRIGHT_MODULE || 'C:/Users/qsrgu/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright')

async function run() {
  const archive = process.argv[2]
  if (!path.isAbsolute(archive || '')) throw Error('Pass an explicit verified app.asar')
  const packaged = (await fs.stat(archive)).isFile() && path.extname(archive) === '.asar'
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'trashvoid-monitor-ipc-')), MB = 1024 ** 2
  const c = path.join(root, 'disk-c'), d = path.join(root, 'disk-d'), downloads = path.join(c, 'Downloads')
  await fs.mkdir(downloads, { recursive: true }); await fs.mkdir(d); await fs.mkdir(path.join(root, 'user-data'))
  const sample = path.join(downloads, 'sample.zip'), sentinel = path.join(c, 'keep.txt')
  const resize = async (target, bytes) => {
    const file = await fs.open(target, 'r+').catch(error => {
      if (error.code !== 'ENOENT') throw error
      return fs.open(target, 'wx+')
    })
    try { await file.truncate(bytes) } finally { await file.close() }
  }
  await resize(sample, 3 * MB); await fs.writeFile(sentinel, 'untouched synthetic fixture')
  const env = { ...process.env, TV_MONITOR_IPC_ROOT: root, TV_MONITOR_IPC_ASAR: archive }
  delete env.ELECTRON_RUN_AS_NODE
  const executablePath = path.resolve(require('../package.json').build.electronDist, 'electron.exe')
  const fixture = path.resolve('scripts/fixtures/disk-monitor-production-main.cjs')
  let electron
  async function launch() {
    electron = await _electron.launch({ executablePath, args: [fixture], env })
    const page = await electron.firstWindow(); page.setDefaultTimeout(25000)
    await page.waitForFunction(() => Boolean(window.trashVoidAPI?.diskMonitorReport))
    return page
  }
  try {
    let page = await launch()
    const initial = await page.evaluate(() => window.trashVoidAPI.diskMonitorReport({ drive: 'C:' }))
    assert.equal(initial.enabled, false); assert.equal(initial.recorded, false)
    await page.evaluate(() => window.trashVoidAPI.diskMonitorConfigure({ drive: 'C:', enabled: false, minimumMb: 1 }))
    await electron.evaluate(() => global.monitorFixture.beginBusy())
    const busy = await page.evaluate(root => window.trashVoidAPI.diskMonitorCheck('C:', { root }), c)
    assert.equal(busy.phase, 'waiting')
    assert.equal((await page.evaluate(() => window.trashVoidAPI.diskMonitorReport({ drive: 'C:' }))).recorded, false)
    await electron.evaluate(() => global.monitorFixture.endBusy())
    assert.equal((await page.evaluate(root => window.trashVoidAPI.diskMonitorCheck('C:', { root }), c)).phase, 'idle')
    const baseline = await page.evaluate(scopeRoot => window.trashVoidAPI.diskMonitorReport({ drive: 'C:', scopeRoot }), c)
    assert.equal(baseline.legacyHistory, false); assert.equal(baseline.scopeRoot, c)
    assert.equal((await page.evaluate(() => window.trashVoidAPI.diskMonitorReport({ drive: 'C:' }))).recorded, false, 'scoped baseline does not replace old volume history')
    assert.equal(baseline.baseline, true); assert.equal(baseline.added, 0)
    await resize(sample, 4 * MB); await resize(path.join(c, 'direct.iso'), 2 * MB)
    for (let index = 0; index < 10; index++) await resize(path.join(downloads, 'small-' + index + '.bin'), 32 * 1024)
    assert.equal((await page.evaluate(root => window.trashVoidAPI.diskMonitorCheck('C:', { root }), c)).phase, 'idle')
    const report = await page.evaluate(scopeRoot => window.trashVoidAPI.diskMonitorReport({ drive: 'C:', scopeRoot }), c)
    assert.equal(report.baseline, false); assert.equal(report.groups.length, 2)
    assert.equal(report.added, 3 * MB + 10 * 32 * 1024); assert.equal(report.removed, 0)
    const folder = report.groups.find(group => group.kind === 'folder')
    assert.equal(folder.path, downloads); assert.equal(folder.smallCount, 10); assert.equal(folder.smallAdded, 10 * 32 * 1024)
    assert.equal(report.groups.find(group => group.kind === 'file').name, 'direct.iso')
    const details = await page.evaluate(({ groupPath, scopeRoot }) => window.trashVoidAPI.diskMonitorDetails({ drive: 'C:', groupPath, scopeRoot }), { groupPath: downloads, scopeRoot: c })
    assert.equal(details.total, 1); assert.equal(details.items[0].beforeBytes, 3 * MB); assert.equal(details.items[0].afterBytes, 4 * MB)
    assert.equal((await page.evaluate(() => window.trashVoidAPI.diskMonitorReport({ drive: 'D:' }))).recorded, false)
    const invalid = await page.evaluate(async () => { try { await window.trashVoidAPI.diskMonitorReport({ drive: '../', period: 2 }); return '' } catch (error) { return error.message } })
    assert.match(invalid, /有效磁盘|条件无效/)
    const windowPromise = electron.waitForEvent('window')
    await electron.evaluate(async ({ BrowserWindow }, preload) => {
      const other = new BrowserWindow({ show: false, webPreferences: { contextIsolation: true, nodeIntegration: false, preload } })
      await other.loadURL('about:blank')
    }, path.join(archive, 'electron/preload.js'))
    const other = await windowPromise
    await other.waitForFunction(() => Boolean(window.trashVoidAPI?.diskMonitorReport))
    const foreign = await other.evaluate(async () => { try { await window.trashVoidAPI.diskMonitorReport({ drive: 'C:' }); return '' } catch (error) { return error.message } })
    assert.match(foreign, /TV 主窗口/)
    await electron.close(); electron = null
    page = await launch()
    const restored = await page.evaluate(scopeRoot => window.trashVoidAPI.diskMonitorReport({ drive: 'C:', scopeRoot }), c)
    assert.equal(restored.minimumMb, 1); assert.equal(restored.enabled, false)
    assert.equal(restored.added, report.added); assert.equal(restored.groups.length, 2)
    assert.equal((await fs.stat(sample)).size, 4 * MB)
    assert.equal(await fs.readFile(sentinel, 'utf8'), 'untouched synthetic fixture')
    await fs.unlink(sample)
    const missing = await page.evaluate(({ groupPath, scopeRoot }) => window.trashVoidAPI.diskMonitorDetails({ drive: 'C:', groupPath, scopeRoot, period: 30 }), { groupPath: downloads, scopeRoot: c })
    assert.deepEqual(missing.items, [], 'a deleted file disappears even before another full scan')
    assert.equal(missing.liveHiddenItems, 1)
    await resize(sample, 4 * MB)
    const replacement = await page.evaluate(({ groupPath, scopeRoot }) => window.trashVoidAPI.diskMonitorDetails({ drive: 'C:', groupPath, scopeRoot, period: 30 }), { groupPath: downloads, scopeRoot: c })
    assert.deepEqual(replacement.items, [], 'a same-name replacement cannot inherit the old history')
    await page.evaluate(root => window.trashVoidAPI.diskMonitorCheck('C:', { root }), c)
    const fresh = await page.evaluate(scopeRoot => window.trashVoidAPI.diskMonitorReport({ drive: 'C:', scopeRoot, period: 30 }), c)
    assert.equal(fresh.added, 2 * MB + 10 * 32 * 1024, 'the replaced file contributes no old increment')
    assert.ok(fresh.groups.every(group => ['known', 'uncertain'].includes(group.dateCategory)))
    console.log(JSON.stringify({ passed: true, artifactKind: packaged ? 'asar' : 'source-directory', realPackagedMainAndPreload: packaged, realMainAndPreload: true, realSQLiteWorkers: true,
      realUserFilesOrAppsMutated: false, checks: ['default off', 'busy gate', 'real scan baseline', 'growth and grouping',
        'small-file aggregate', 'details', 'drive isolation', 'input validation', 'foreign renderer blocked', 'restart persistence', 'files preserved', 'deleted files removed before a new scan', 'same-name replacements cannot inherit old history', 'date categories returned'], output: root }))
  } finally { if (electron) await electron.close() }
}
run().catch(error => { console.error(error); process.exitCode = 1 })
