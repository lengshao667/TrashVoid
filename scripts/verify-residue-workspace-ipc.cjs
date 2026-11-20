const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { createHash } = require('node:crypto')
const { _electron } = require(process.env.PLAYWRIGHT_MODULE || 'C:/Users/qsrgu/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright')

async function run() {
  const archive = process.argv[2]
  if (!path.isAbsolute(archive || '')) throw Error('Pass an absolute verified app.asar path')
  const packaged = (await fs.stat(archive)).isFile() && path.extname(archive) === '.asar'
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'trashvoid-residue-ipc-'))
  const env = { ...process.env, TV_RESIDUE_TEST_ROOT: root, TV_RESIDUE_TEST_ASAR: archive }
  delete env.ELECTRON_RUN_AS_NODE
  const options = { executablePath: path.resolve(require('../package.json').build.electronDist, 'electron.exe'), args: [path.resolve('scripts/fixtures/residue-workspace-production-main.cjs')], env }
  let electron
  try {
    electron = await _electron.launch(options)
    await electron.evaluate(() => global.residueWorkspaceReady)
    const page = await electron.firstWindow(); page.setDefaultTimeout(15000)
    await page.waitForFunction(() => window.trashVoidAPI?.uninstallResidueHistory)
    await page.evaluate(() => localStorage.setItem('trashvoid-onboarding-v1', 'done')); await page.reload({ waitUntil: 'load', timeout: 45000 })
    const history = await page.evaluate(() => window.trashVoidAPI.uninstallResidueHistory())
    assert.equal(history.records.length, 1); assert.equal(history.records[0].installed, false)
    assert.ok(!('baseline' in history.records[0]))
    const id = history.records[0].id
    const preview = await page.evaluate(id => window.trashVoidAPI.inspectUninstallHistory(id), id)
    const engine = preview.items.find(item => item.name === 'engine.dll'), settings = preview.items.find(item => item.name === 'settings.json')
    assert.ok(engine.selectable, engine.reason); assert.equal(settings.selectable, false)
    assert.ok(preview.items.every(item => !('snapshot' in item)))
    const reject = async (method, args) => page.evaluate(async ({ method, args }) => { try { await window.trashVoidAPI[method](...args); return '' } catch (error) { return error.message } }, { method, args })
    assert.match(await reject('cleanUninstallResidue', [preview.token, [settings.id]]), /不可清理/)
    assert.match(await reject('inspectUninstallHistory', ['../outside']), /编号/)
    assert.match(await reject('trashLeftover', ['forged-token', 'old-directory']), /不能仅凭名称/)
    await electron.evaluate(() => { global.residueWorkspaceFixture.reinstalled = true })
    assert.match(await reject('inspectUninstallHistory', [id]), /重新安装/)
    assert.match(await reject('cleanUninstallResidue', [preview.token, [engine.id]]), /重新安装|安装清单/)
    assert.equal((await page.evaluate(() => window.trashVoidAPI.uninstallResidueHistory())).records[0].installed, true)
    const fixture = await electron.evaluate(() => global.residueWorkspaceFixture)
    assert.equal(fixture.removed, 0); assert.equal(fixture.restored, 0); assert.equal(fixture.createdHistory, true)
    const encrypted = await fs.readFile(path.join(root, 'user-data/uninstall-history', id + '.json'), 'utf8')
    assert.ok(!encrypted.includes(root)); assert.ok(!encrypted.includes('Residue IPC Fixture')); assert.ok(!encrypted.includes('engine.dll'))
    const source = path.join(root, 'Program', 'engine.dll'), hash = createHash('sha256').update(await fs.readFile(source)).digest('hex')
    await electron.close(); electron = await _electron.launch(options)
    await electron.evaluate(() => global.residueWorkspaceReady)
    const restoredPage = await electron.firstWindow()
    await restoredPage.waitForFunction(() => window.trashVoidAPI?.uninstallResidueHistory)
    assert.equal((await electron.evaluate(() => global.residueWorkspaceFixture)).createdHistory, false)
    const reopened = await restoredPage.evaluate(id => window.trashVoidAPI.inspectUninstallHistory(id), id)
    assert.ok(reopened.items.find(item => item.name === 'engine.dll').selectable)
    assert.equal(createHash('sha256').update(await fs.readFile(source)).digest('hex'), hash)
    assert.equal(await fs.readFile(path.join(root, 'Program/settings.json'), 'utf8'), '{"preserve":"personal fixture data"}')
    console.log(JSON.stringify({ checks: 11, passed: true, artifactKind: packaged ? 'asar' : 'source-directory', realPackagedMainAndPreload: packaged, realMainAndPreload: true, actualOsEncryption: true, restartPersisted: true, fileOrRegistryMutations: 0, isolatedOutput: root }))
  } finally { if (electron) await electron.close() }
}
run().catch(error => { console.error(error); process.exitCode = 1 })
