const { revealWorkspaceTools } = require('./fixtures/workspace-nav.cjs')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const assert = require('node:assert/strict')
const { createServer } = require('vite')
const { fileMenu, fileAction , aiRecognition } = require('./fixtures/file-menu.cjs')
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'C:/Users/qsrgu/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright')
const { createFileInspector } = require('../electron/file-inspector')
const { createAiService } = require('../electron/ai-explainer')
const { versionPe } = require('./fixtures/program-version.cjs')

async function run() {
  const output = await fs.mkdtemp(path.join(os.tmpdir(), 'tv-product-ui-'))
  const target = path.join(output, 'game.exe'), config = path.join(output, 'www/data/System.json')
  await fs.mkdir(path.dirname(config), { recursive: true })
  await fs.mkdir(path.join(output, 'www/js'))
  await fs.writeFile(target, versionPe({ ProductName: 'nwjs', CompanyName: 'NW.js authors', ProductVersion: '0.96.0' }))
  await fs.writeFile(path.join(output, 'nw.dll'), 'runtime')
  await fs.writeFile(path.join(output, 'www/js/rpg_core.js'), 'runtime')
  await fs.writeFile(config, JSON.stringify({ gameTitle: '界面测试游戏', account: 'SECRET-ACCOUNT-UI' }))
  const inspector = createFileInspector(), ai = createAiService({ directory: output })
  const items = [await inspector.inspect(target, 1), await inspector.inspect(config, 2)]
  const previews = []
  for (const item of items) {
    assert.equal(item.canDelete, false)
    const features = await ai.preview(item.path)
    assert.equal(features.localDescription, item.what)
    assert.doesNotMatch(JSON.stringify(features), /SECRET-ACCOUNT-UI|tv-product-ui-/)
    previews.push(features)
  }
  const server = await createServer({ cacheDir: path.join(output, 'vite-cache'), server: { host: '127.0.0.1', port: 0, watch: null } })
  await server.listen()
  const browser = await chromium.launch({ channel: 'msedge', headless: true })
  try {
    const page = await browser.newPage({ viewport: { width: 1180, height: 800 } })
    const errors = []; page.on('pageerror', error => errors.push(error.message))
    await page.addInitScript(({ items }) => {
      localStorage.setItem('trashvoid-onboarding-v1', 'done')
      window.trashVoidAPI = {
        listDrives: async () => [{ letter: 'C:', usedGb: 1, totalGb: 2 }], loadScanCache: async () => null,
        getApplicationInventory: async () => ({ items: [] }), aiSettings: async () => ({ enabled: false }),
        inspectFile: async target => { const item = items.find(item => item.path === target); if (!item) throw Error('Outside fixture'); return structuredClone(item) },
        scanDrive: async () => { throw Error('No real scan') }, trashInspectedFile: async () => { throw Error('No deletion') },
        aiAutoExplain: async () => { throw Error('No external model call') }
      }
    }, { items })
    await page.goto('http://127.0.0.1:' + server.httpServer.address().port)
    await revealWorkspaceTools(page)
    await page.locator('.workspace-nav').getByRole('button', { name: '文件识别', exact: true }).click()
    let checks = 0
    for (const [index, item] of items.entries()) {
      await page.getByRole('textbox', { name: '文件或文件夹完整路径' }).fill(item.path)
      await page.getByRole('button', { name: '看用途', exact: true }).click()
      await page.locator('.inspector-result').getByText(item.name, { exact: true }).waitFor()
      assert.match(await page.locator('.inspector-purpose').innerText(), index === 0 ? /界面测试游戏.*启动程序/ : /界面测试游戏.*设置文件/)
      assert.ok(await (await fileMenu(page, page.locator('.inspector-actions'))).getByRole('button', { name: '删除（移入回收站）', exact: true }).isDisabled())
      await page.keyboard.press('Escape')
      assert.equal(await page.locator('.inspector-purpose').count(), 1)
      for (const viewport of [{ width: 1180, height: 800 }, { width: 960, height: 600 }]) {
        await page.setViewportSize(viewport)
        const clipped = await page.locator('.inspector-purpose').evaluate(el => el.scrollWidth > el.clientWidth + 2 || el.scrollHeight > el.clientHeight + 2)
        assert.equal(clipped, false); checks++
      }
    }
    assert.deepEqual(errors, [])
    await page.screenshot({ path: path.join(output, 'product-purpose.png'), fullPage: true })
    await page.evaluate(({ items, previews }) => {
      window.manualAnalyzeCalls = 0
      window.trashVoidAPI.aiSettings = async () => ({ enabled: true, autoExplain: false, provider: 'compatible', model: 'fixture' })
      window.trashVoidAPI.searchLocal = async () => ({ items, checked: items.length, unreadable: 0, partial: false })
      window.trashVoidAPI.aiPreview = async target => structuredClone(previews[items.findIndex(item => item.path === target)])
      window.trashVoidAPI.aiAnalyze = async () => { window.manualAnalyzeCalls++; throw Error('No live model call') }
    }, { items, previews })
    await page.setViewportSize({ width: 1180, height: 800 })
    await revealWorkspaceTools(page)
    await page.locator('.workspace-nav').getByRole('button', { name: '搜索', exact: true }).click()
    await page.getByRole('textbox', { name: '搜索名称或路径' }).fill('game')
    await page.locator('.search-page').getByRole('button', { name: '搜索', exact: true }).click()
    const workbench = await aiRecognition(page, page.locator('.search-result').first(), '识别')
    await workbench.getByText('No live model call', { exact: true }).waitFor()
    assert.match(await workbench.innerText(), /不发送文件名.*正文.*目录清单/)
    assert.equal(previews[0].productIdentity.name, '界面测试游戏')
    assert.equal(previews[0].productIdentity.componentProducer, 'NW.js authors')
    assert.doesNotMatch(await workbench.innerText(), /SECRET-ACCOUNT-UI/)
    await workbench.getByRole('button', { name: '关闭', exact: true }).click()
    assert.equal(await page.evaluate(() => window.manualAnalyzeCalls), 1)
    checks++
    console.log(JSON.stringify({ passed: true, noExternalModelCall: true, checks,
      tests: ['program and config roles', 'local/AI identity consistency', 'no duplicate purpose or delete entry', 'two window sizes', 'no configuration body leakage', 'manual identity preview and failure feedback'], output }))
  } finally { await browser.close(); await server.close() }
}
run().catch(error => { console.error(error); process.exitCode = 1 })
