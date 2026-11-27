const { clickWorkspaceTool } = require('./fixtures/workspace-nav.cjs')
const { revealWorkspaceTools } = require('./fixtures/workspace-nav.cjs')
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const path = require('node:path')
const os = require('node:os')
const { createServer } = require('vite')
const { aiRecognition, localRecognition } = require('./fixtures/file-menu.cjs')
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'C:/Users/qsrgu/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright')

async function run() {
  const output = await fs.mkdtemp(path.join(os.tmpdir(), 'trashvoid-update-state-'))
  const server = await createServer({ cacheDir: path.join(output, 'vite-cache'), server: { host: '127.0.0.1', port: 0, watch: null } })
  await server.listen()
  const browser = await chromium.launch({ channel: 'msedge', headless: true }), checks = []
  try {
    for (const scenario of ['cache-page', 'cache-return', 'cache-fresh', 'cache-error', 'cache-initial-drive', 'ai-page', 'ai-return', 'ai-disk', 'ai-error', 'ai-file-current-page', 'ai-file-change']) {
      const context = await browser.newContext({ viewport: { width: 1180, height: 800 } }), page = await context.newPage(), errors = []
      page.setDefaultTimeout(15000); page.on('pageerror', error => errors.push(error.message))
      page.setDefaultNavigationTimeout(45000)
      await page.addInitScript(({ scenario }) => {
        localStorage.setItem('trashvoid-onboarding-v1', 'done')
        const fixture = window.updateFixture = { ai: null, scanCalls: 0, cacheReady: false, cacheDelivered: false, inspections: [] }
        const drives = (scenario === 'cache-initial-drive' ? ['D:'] : ['C:', 'D:']).map(letter => ({ letter, label: 'Fixture Disk', usedGb: 100, totalGb: 256, freeGb: 156, usedPercent: 39 }))
        const app = { id: 'audit-A', name: '应用 A', publisher: 'Example', location: 'C:\\FixtureOnly\\AppA', identityVerified: true, source: 'installed-registry', bytes: 1000, uninstallAvailable: false }
        const file = { id: 'file-A', name: 'file-A.bin', path: 'C:\\FixtureOnly\\file-A.bin', kind: 'file', roleKind: 'unknown', bytes: 200 * 1024 ** 2, canDelete: false, what: '测试文件 A。' }
        const result = (cached, fresh = false) => ({ drive: drives[0], categories: [], cleanupGroups: [], cached, partial: false, scanToken: cached ? 'old-cache-token' : 'fresh-token', cleanupRuleError: fresh ? 'fresh-fixture-rule-warning' : null })
        const deferAI = () => new Promise((resolve, reject) => { fixture.ai = { resolve, reject } })
        window.trashVoidAPI = {
          listDrives: async () => drives, getApplicationInventory: async () => ({ items: [app], phase: 'complete', warnings: [] }), getApplicationDetails: async () => ({ items: [app], warnings: [] }),
          loadScanCache: () => scenario.startsWith('cache-') ? new Promise((resolve, reject) => { fixture.cacheReady = true; fixture.cache = () => { fixture.cacheDelivered = true; resolve(result(true)) }; fixture.rejectCache = () => reject(Error('fixture cache unreadable')) }) : Promise.resolve(null),
          scanDrive: async () => { fixture.scanCalls++; return result(false, true) }, onScanProgress: () => () => {},
          cancelSearch: async () => true, onSearchProgress: () => () => {}, cancelAdvancedScan: async () => true,
          aiSettings: async () => ({ enabled: true, autoExplain: false, hasKey: true }),
          describeApplication: async () => ({ objectType: '应用', software: app.name, softwarePurposeSummary: '文件管理应用。' }), aiAnalyzeApplication: deferAI,
          aiPreview: async () => ({ objectType: '文件', localDescription: '测试文件 A。', preserve: true, kind: 'unknown' }), aiAnalyze: deferAI, assistantRecognize: deferAI,
          findLargeFiles: async () => ({ token: 'fixture-large', items: [fixture.useFileB ? { ...file, name: 'file-B.bin', path: file.path.replace('file-A.bin', 'file-B.bin') } : file], scannedFiles: 1, partial: false }),
          inspectFile: async target => { fixture.inspections.push(target); return { ...file, id: target, name: target.endsWith('file-B.bin') ? 'file-B.bin' : file.name, path: target } }
        }
      }, { scenario })
      await page.goto('http://127.0.0.1:' + server.httpServer.address().port)
      // Large files moved into the space page, so these tabs are page-level buttons.
      const tab = name => page.getByRole('button', { name, exact: true }).click()
      const search = async () => { await revealWorkspaceTools(page); await page.locator('.workspace-nav-links').getByRole('button', { name: '搜索', exact: true }).click() }
      const settle = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
      const closeLocal = () => page.getByRole('dialog', { name: '文件识别', exact: true }).getByRole('button', { name: '知道了', exact: true }).click()
      if (scenario.startsWith('cache-')) {
        await page.getByRole('combobox', { name: '当前磁盘' }).waitFor()
        assert.equal(await page.evaluate(() => window.updateFixture.cacheReady), false, 'retired cache is not requested at startup')
        assert.equal(await page.evaluate(() => window.updateFixture.scanCalls), 0, 'startup does not scan')
        if (scenario === 'cache-page' || scenario === 'cache-return') await search()
        if (scenario === 'cache-return') await tab('日常清理')
        if (scenario === 'cache-fresh') {
          await page.locator('.refresh-action').click()
          await page.getByText(/安全规则需要重新加载/).first().waitFor()
        }
        const before = scenario !== 'cache-page' ? await page.locator('.daily-summary').textContent() : null
        if (scenario === 'cache-error') await page.evaluate(() => { window.trashVoidAPI.loadScanCache = () => { window.updateFixture.cacheReady = true; throw Error('old cache unavailable') } })
        await settle()
        if (scenario === 'cache-page') assert.equal(await page.locator('.workspace-nav-links').getByRole('button', { name: '搜索', exact: true }).getAttribute('aria-current'), 'page')
        else if (scenario === 'cache-initial-drive') {
          await page.locator('.refresh-action').waitFor()
          assert.equal(await page.getByRole('combobox', { name: '当前磁盘' }).inputValue(), 'D:')
        } else assert.equal(await page.locator('.daily-summary').textContent(), before)
        if (scenario === 'cache-error') assert.equal(await page.getByRole('combobox', { name: '当前磁盘' }).locator('option').count(), 2)
        assert.equal(await page.evaluate(() => window.updateFixture.cacheReady), false, 'navigation and fresh scans never read the retired cache')
        assert.equal(await page.evaluate(() => window.updateFixture.cacheDelivered), false)
      } else {
        const fileScenario = scenario.startsWith('ai-file')
        if (fileScenario) { await clickWorkspaceTool(page, '空间'); await tab('大文件') } else await tab('应用')
        if (fileScenario) {
          await page.getByRole('button', { name: '开始扫描', exact: true }).click()
        }
        if (!fileScenario) {
          const expand = page.locator('.application-row').getByRole('button', { name: '应用 A', exact: true }); await expand.waitFor()
          if (await expand.getAttribute('aria-expanded') !== 'true') await expand.click()
        }
        const dialog = await aiRecognition(page, page.locator(fileScenario ? '.large-file-entry .data-actions' : '.application-actions'), fileScenario ? '识别' : '分析')
        await page.waitForFunction(() => !!window.updateFixture.ai)
        await page.evaluate(() => { window.updateFixture.originalAI = window.updateFixture.ai })
        if (scenario !== 'ai-file-current-page') {
          await dialog.getByRole('button', { name: '取消', exact: true }).click()
          await closeLocal()
          if (scenario === 'ai-file-change') {
            await page.evaluate(() => { window.updateFixture.useFileB = true })
            await page.locator('.advanced-page .page-actions').getByRole('button', { name: '重新扫描此范围', exact: true }).click()
            const nextLocal = await localRecognition(page, page.locator('.large-file-entry .data-actions'), '识别')
            assert.match(await nextLocal.locator('.local-heading h3').textContent(), /file-B\.bin/)
            await page.waitForFunction(() => window.updateFixture.ai !== window.updateFixture.originalAI)
          } else if (scenario === 'ai-disk') await page.getByRole('combobox', { name: '当前磁盘' }).selectOption('D:')
          else { await search(); if (scenario === 'ai-return') await tab('应用') }
        }
        if (scenario === 'ai-error') await page.evaluate(() => window.updateFixture.originalAI.reject(Error('OLD-AI-ERROR-SENTINEL')))
        else await page.evaluate(() => window.updateFixture.originalAI.resolve({ text: '这是先前目标 A 的解释。建议保留。', sources: [] }))
        await settle()
        if (scenario === 'ai-file-current-page') {
          await dialog.locator('.assistant-result').first().waitFor(); assert.match(await dialog.textContent(), /先前目标 A/)
          assert.equal(await page.locator('.large-file-entry').count(), 1, 'AI remains in the current page'); await page.screenshot({ path: path.join(output, 'valid-current-page.png') })
          await closeLocal()
        } else {
          assert.equal(await page.locator('.assistant-result').count(), 0, 'retired request must not render a result')
          assert.equal(await page.getByText('OLD-AI-ERROR-SENTINEL', { exact: true }).count(), 0)
        }
      }
      assert.deepEqual(errors, [], scenario)
      checks.push(scenario)
      await context.close()
    }
    console.log(JSON.stringify({ passed: true, checks, externalModelCalls: 0, fileMutations: 0, output }))
  } finally { await browser.close(); await server.close() }
}
run().catch(error => { console.error(error); process.exitCode = 1 })
