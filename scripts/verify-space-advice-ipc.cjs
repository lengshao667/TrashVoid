const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { _electron } = require(process.env.PLAYWRIGHT_MODULE || 'C:/Users/qsrgu/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright')
async function run() {
  const archive = process.argv[2]
  if (!archive || !path.isAbsolute(archive)) throw Error('An absolute verified app.asar is required')
  const packaged = (await fs.stat(archive)).isFile() && path.extname(archive) === '.asar'
  const output = await fs.mkdtemp(path.join(os.tmpdir(), 'tv-advice-ipc-'))
  const fileDirectory = await fs.mkdtemp(path.join(process.cwd(), '.trashvoid-advice-ipc-'))
  const target = path.join(fileDirectory, 'test.mp4')
  const file = await fs.open(target, 'w'); await file.truncate(201 * 1024 ** 2); await file.close()
  const env = { ...process.env, TV_ADVICE_TEST_ASAR: archive, TV_ADVICE_TEST_DATA: path.join(output, 'user-data'), TV_ADVICE_TEST_FILE: target }
  delete env.ELECTRON_RUN_AS_NODE
  let electron
  try {
    electron = await _electron.launch({ executablePath: path.resolve(require('../package.json').build.electronDist, 'electron.exe'), args: [path.resolve('scripts/fixtures/space-advice-production-main.cjs')], env })
    const page = await electron.firstWindow()
    await page.waitForFunction(() => Boolean(window.trashVoidAPI?.keepSpaceAdvice))
    const result = await page.evaluate(async root => {
      const api = window.trashVoidAPI
      const errorOf = async fn => { try { await fn(); return '' } catch (error) { return error.message } }
      const snapshot = await api.scanCapacity('C:', 'advice-ipc-test', { root })
      if (snapshot.root !== root || snapshot.wholeDrive || snapshot.usedSpaceDifference !== null) throw Error('Folder advice was mislabeled as a whole-volume scan')
      const file = snapshot.advice.groups.flatMap(group => group.items).find(item => item.id === 'test-file')
      if (!file) throw Error('File fixture missing')
      const badToken = await errorOf(() => api.keepSpaceAdvice('wrong-token', file.id))
      const badId = await errorOf(() => api.keepSpaceAdvice(snapshot.adviceToken, 'wrong-id'))
      await api.keepSpaceAdvice(snapshot.adviceToken, file.id)
      const blockedTrash = await errorOf(() => api.trashSpaceAdvice(snapshot.adviceToken, file.id))
      await api.keepSpaceAdvice(snapshot.adviceToken, 'test-app')
      const blockedUninstall = await errorOf(() => api.prepareApplicationUninstall({ source: 'advice', id: 'test-app', token: snapshot.adviceToken }))
      const saved = await api.listSpaceAdviceKept()
      await api.restoreSpaceAdvice(file.preferenceKey)
      const restored = await api.listSpaceAdviceKept()
      await api.keepSpaceAdvice(snapshot.adviceToken, file.id)
      const next = await api.scanCapacity('C:', 'advice-ipc-test-2', { root })
      const staleToken = await errorOf(() => api.keepSpaceAdvice(snapshot.adviceToken, file.id))
      const hiddenAfterScan = !next.advice.groups.flatMap(group => group.items).some(item => item.preferenceKey === file.preferenceKey)
      const liveRestore = await api.restoreSpaceAdvice(file.preferenceKey, next.adviceToken)
      const fresh = liveRestore.groups.flatMap(group => group.items).find(item => item.preferenceKey === file.preferenceKey)
      if (!fresh) throw Error('Restored fixture was not registered: ' + JSON.stringify(liveRestore))
      await api.keepSpaceAdvice(next.adviceToken, fresh.id)
      const freshProtected = await errorOf(() => api.trashSpaceAdvice(next.adviceToken, fresh.id))
      const expiredRestore = await api.restoreSpaceAdvice(file.preferenceKey, snapshot.adviceToken)
      return { badToken, badId, blockedTrash, blockedUninstall, saved: saved.length, restored: restored.length, nextKept: next.advice.keptItems.length,
        staleToken, token: next.adviceToken, preferenceKey: file.preferenceKey, hiddenAfterScan,
        restoreStatus: liveRestore.status, restoredName: fresh.name, freshProtected, expiredRestoreStatus: expiredRestore.status,
        expiredRestoreGroups: expiredRestore.groups.length }
    }, fileDirectory)
    assert.match(result.badToken, /过期/); assert.match(result.badId, /不可保留/)
    assert.match(result.blockedTrash, /已保留/); assert.match(result.blockedUninstall, /变化或过期/)
    assert.equal(result.saved, 2); assert.equal(result.restored, 1); assert.equal(result.nextKept, 2); assert.match(result.staleToken, /过期/)
    assert.equal(result.hiddenAfterScan, true); assert.equal(result.restoreStatus, 'restored'); assert.equal(result.restoredName, 'test.mp4')
    assert.match(result.freshProtected, /已保留/); assert.equal(result.expiredRestoreStatus, 'needs-scan'); assert.equal(result.expiredRestoreGroups, 0)
    // A second renderer cannot act on the first renderer's manifest.
    const otherWindow = electron.waitForEvent('window')
    await electron.evaluate(async ({ BrowserWindow }, preload) => {
      const other = new BrowserWindow({ show: false, webPreferences: { contextIsolation: true, nodeIntegration: false, preload } })
      await other.loadURL('about:blank')
    }, path.join(archive, 'electron/preload.js'))
    const other = await otherWindow
    await other.waitForFunction(() => Boolean(window.trashVoidAPI?.keepSpaceAdvice))
    const foreign = await other.evaluate(async token => { try { await window.trashVoidAPI.keepSpaceAdvice(token, 'test-file'); return '' } catch (error) { return error.message } }, result.token)
    assert.match(foreign, /TV 主窗口/)
    assert.equal((await fs.stat(target)).size, 201 * 1024 ** 2)
    const document = JSON.parse(await fs.readFile(path.join(env.TV_ADVICE_TEST_DATA, 'space-advice-kept.json'), 'utf8'))
    assert.equal(document.items.length, 1)
    console.log(JSON.stringify({ passed: true, artifactKind: packaged ? 'asar' : 'source-directory', realPackagedMainAndPreload: packaged, realMainAndPreload: true, controlledScanFixture: true,
      checks: ['persistent keep and restore', 'kept trash and uninstall rejected', 'bad identity and stale/foreign tokens rejected', 'file untouched'], output }))
  } finally {
    if (electron) await electron.close()
    if (path.dirname(path.resolve(fileDirectory)) !== process.cwd() || !path.basename(fileDirectory).startsWith('.trashvoid-advice-ipc-')) throw Error('Unsafe fixture cleanup path')
    await fs.rm(fileDirectory, { recursive: true, force: true })
    // Every run used to leave its Temp workspace behind, one unused directory per release check.
    // The output path is printed before this point, so set TV_KEEP_ADVICE_OUTPUT=1 to inspect it.
    if (!process.env.TV_KEEP_ADVICE_OUTPUT && path.dirname(path.resolve(output)) === path.resolve(os.tmpdir())
      && path.basename(output).startsWith('tv-advice-ipc-')) await fs.rm(output, { recursive: true, force: true })
  }
}
run().catch(error => { console.error(error); process.exitCode = 1 })
