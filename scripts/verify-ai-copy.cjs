const { revealWorkspaceTools } = require('./fixtures/workspace-nav.cjs')
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { createServer } = require('vite')
const { fileAction, fileMenu, aiRecognition } = require('./fixtures/file-menu.cjs')
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'C:/Users/qsrgu/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright')

async function run() {
  const output = await fs.mkdtemp(path.join(os.tmpdir(), 'trashvoid-ai-copy-'))
  const server = await createServer({ cacheDir: path.join(output, 'vite-cache'), server: { host: '127.0.0.1', port: 0, watch: null } })
  await server.listen()
  const browser = await chromium.launch({ channel: 'msedge', headless: true })
  try {
    const page = await browser.newPage({ viewport: { width: 1180, height: 800 } }), errors = []
    page.setDefaultTimeout(15000); page.on('pageerror', error => errors.push(error.message))
    await page.addInitScript(() => {
      localStorage.setItem('trashvoid-onboarding-v1', 'done')
      const state = window.aiCopyFixture = { deletes: 0, automatic: 0, manual: 0 }
      const app = { id: 'example-app', name: '解释格式测试应用', identityVerified: true, source: 'installed-registry', location: 'C:\\FixtureOnly\\App', publisher: 'Example', bytes: 1000, uninstallAvailable: false }
      const config = { enabled: true, autoExplain: true, hasKey: true, consentScope: 'fixture-copy-only' }
      window.trashVoidAPI = {
        listDrives: async () => [{ letter: 'C:', usedGb: 100, totalGb: 256 }], loadScanCache: async () => null,
        getApplicationInventory: async () => ({ items: [app], phase: 'complete', warnings: [] }), getApplicationDetails: async () => ({ items: [app], warnings: [] }),
        aiSettings: async () => config,
        inspectFile: async target => ({ id: 'crash-fixture', name: 'CrashDumps', path: target, bytes: 3.6 * 1024 ** 2, kind: 'folder', roleKind: 'unknown', what: '软件崩溃后留下的故障记录。', canDelete: false, sizeNote: '只统计当前层。' }),
        aiAutoExplain: async () => { state.automatic++; return { text: 'CrashDumps 通常是存放程序崩溃记录的文件夹。' +
          '当某个软件发生意外崩溃时，系统或软件本身可能会把崩溃瞬间的内存状态记录下来，并存放在这里，以便技术人员以后分析故障原因，同时检查各个线程以及相关程序的运行状态。' +
          '目前还不能确认这个文件夹具体属于哪个软件。虽然名字叫 CrashDumps，但目前也不能确认里面的具体内容。' +
          '建议直接删除整个文件夹。（仅供参考，请以软件实际功能为准）', cached: true, sources: [] } },
        aiPreviewApplication: async () => ({ objectType: '应用', software: app.name, softwarePurposeSummary: '用于管理本地文件的应用。', applicationPublisher: app.publisher }),
        aiAnalyzeApplication: async () => { state.manual++; return { text: '这个应用用于管理本地文件。\n目前无法确认具体用途。\n建议需要移除时使用卸载功能，不要直接删除安装目录。\n（AI 解释仅供参考）\n（仅供参考，请以实际为准）', sources: [] } },
        trashInspectedFile: async () => { state.deletes++; throw Error('Never delete from AI wording') }
      }
    })
    await page.goto('http://127.0.0.1:' + server.httpServer.address().port)
    await revealWorkspaceTools(page)
    await page.locator('.workspace-nav').getByRole('button', { name: '文件识别', exact: true }).click()
    await page.getByRole('textbox', { name: '文件或文件夹完整路径' }).fill('C:\\FixtureOnly\\CrashDumps')
    await page.getByRole('button', { name: '看用途', exact: true }).click()
    const inspector = page.locator('.inspector-result')
    await inspector.locator('.inspector-purpose.is-ai').waitFor()
    const purpose = await inspector.locator('.inspector-purpose').textContent()
    assert.match(purpose, /^CrashDumps 通常是存放程序崩溃记录的文件夹。/)
    assert.match(purpose, /目前还不能确认这个文件夹具体属于哪个软件/)
    assert.ok(purpose.length <= 100)
    assert.doesNotMatch(await inspector.textContent(), /内存状态|请以软件实际功能为准|建议直接删除整个/)
    assert.equal(await inspector.locator('.inspector-ai-reference').textContent(), '（AI 解释仅供参考）')
    assert.equal(await inspector.locator('.inspector-ai-reference').count(), 1)
    assert.match(await inspector.locator('.inspector-advice').textContent(), /^建议\s*暂不建议整夹清理/)
    assert.ok(await (await fileMenu(page, inspector.locator('.inspector-actions'))).getByRole('button', { name: '删除（移入回收站）', exact: true }).isDisabled())
    await page.keyboard.press('Escape')
    const ordered = () => inspector.evaluate(el => {
      const purpose = el.querySelector('.inspector-purpose').getBoundingClientRect(), advice = el.querySelector('.inspector-advice').getBoundingClientRect(), note = el.querySelector('.inspector-ai-reference').getBoundingClientRect()
      return advice.top >= purpose.bottom && note.top >= advice.bottom
    })
    for (const width of [1180, 960, 620]) {
      await page.setViewportSize({ width, height: 800 }); assert.ok(await ordered())
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1))
      await page.screenshot({ path: path.join(output, 'inline-' + width + '.png'), fullPage: true })
    }
    await page.setViewportSize({ width: 1180, height: 800 })
    await page.getByRole('button', { name: '应用', exact: true }).click()
    const expand = page.locator('.application-row').getByRole('button', { name: '解释格式测试应用', exact: true })
    await expand.waitFor()
    if (await expand.getAttribute('aria-expanded') !== 'true') await expand.click()
    await page.locator('.application-details').waitFor()
    const dialog = await aiRecognition(page, page.locator('.application-actions'), '分析')
    await dialog.locator('.ai-part').first().waitFor()
    const what = dialog.locator('.ai-part').first().locator('p')
    assert.match(await what.textContent(), /^这个应用用于管理本地文件。目前无法确认具体用途。$/)
    const adviceText = await dialog.locator('.ai-part').last().locator('p').textContent()
    assert.equal(adviceText, '不能直接清理，应用仍在使用时需要保留。')
    assert.doesNotMatch(await dialog.textContent(), /建议直接删除|不要直接删除安装目录/)
    assert.equal(await dialog.locator('.ai-note').textContent(), '（AI 解释仅供参考）')
    assert.equal((await dialog.textContent()).match(/仅供参考/g).length, 1)
    assert.ok(await dialog.evaluate(el => el.querySelector('.ai-part:last-of-type p').getBoundingClientRect().top >= el.querySelector('.ai-part p').getBoundingClientRect().bottom))
    await page.waitForFunction(() => {
      let element = document.querySelector('.ai-note')
      if (!element) return false
      while (element) { const style = getComputedStyle(element); if (Number(style.opacity) < .99 || style.visibility === 'hidden') return false; element = element.parentElement }
      return true
    })
    await page.screenshot({ path: path.join(output, 'manual-dialog.png') })
    assert.equal(await page.evaluate(() => window.aiCopyFixture.deletes), 0)
    assert.deepEqual(errors, [])
    console.log(JSON.stringify({ checks: 12, passed: true, externalModelCalls: 0, fileMutations: 0, screenshots: output }))
  } finally { await browser.close(); await server.close() }
}
run().catch(error => { console.error(error); process.exitCode = 1 })
