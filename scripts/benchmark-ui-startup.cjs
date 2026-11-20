const { revealWorkspaceTools } = require('./fixtures/workspace-nav.cjs')
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const http = require('node:http')
const path = require('node:path')
const { fileAction } = require('./fixtures/file-menu.cjs')
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'C:/Users/qsrgu/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright')

async function run() {
  const root = path.resolve(__dirname, '../dist')
  const server = http.createServer(async (req, res) => {
    try {
      const pathname = decodeURIComponent(new URL(req.url, 'http://localhost').pathname)
      const file = path.resolve(root, '.' + (pathname === '/' ? '/index.html' : pathname))
      if (!file.startsWith(root + path.sep)) { res.writeHead(403).end(); return }
      const type = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.jpg': 'image/jpeg' }[path.extname(file)] || 'application/octet-stream'
      const data = await fs.readFile(file)
      res.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'no-store' }).end(data)
    } catch { res.writeHead(404).end() }
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const browser = await chromium.launch({ channel: 'msedge', headless: true }), samples = []
  try {
    for (let i = 0; i < 5; i++) {
      const context = await browser.newContext({ serviceWorkers: 'block' }), page = await context.newPage()
      try {
        const errors = [], requests = []
        page.on('pageerror', error => errors.push(error.message))
        page.on('response', response => { if (response.url().includes('/assets/') && /\.(js|css)$/.test(response.url())) requests.push(response.url()) })
        await page.addInitScript(() => localStorage.setItem('trashvoid-onboarding-v1', 'done'))
        await page.addInitScript(() => {
          const OriginalWorker = window.Worker, originalRead = CanvasRenderingContext2D.prototype.getImageData
          window.mainCanvasReads = 0
          CanvasRenderingContext2D.prototype.getImageData = function (...args) { window.mainCanvasReads++; return originalRead.apply(this, args) }
          window.Worker = class extends OriginalWorker {
            constructor(...args) { super(...args); this.addEventListener('message', event => { if (event.data?.src?.startsWith('data:image/png')) window.bagWorkerCompleted = true }) }
          }
        })
        const cdp = await context.newCDPSession(page)
        await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 })
        await cdp.send('Performance.enable')
        const started = performance.now()
        await page.goto(`http://127.0.0.1:${server.address().port}/`, { waitUntil: 'domcontentloaded' })
        await page.locator('.workspace-nav').waitFor()
        await page.getByRole('heading', { name: '日常清理', exact: true }).waitFor()
        const readyMs = performance.now() - started
        assert.equal(await page.locator('.workspace-nav svg').count(), 9)
        const metrics = Object.fromEntries((await cdp.send('Performance.getMetrics')).metrics.map(item => [item.name, item.value]))
        assert.deepEqual(errors, [])
        const unique = [...new Set(requests)], jsFiles = unique.filter(value => value.endsWith('.js')).map(value => path.join(root, 'assets', path.basename(new URL(value).pathname)))
        const cssFiles = unique.filter(value => value.endsWith('.css')).map(value => path.join(root, 'assets', path.basename(new URL(value).pathname)))
        const bytes = (await Promise.all(jsFiles.map(async file => (await fs.stat(file)).size))).reduce((sum, size) => sum + size, 0)
        const cssBytes = (await Promise.all(cssFiles.map(async file => (await fs.stat(file)).size))).reduce((sum, size) => sum + size, 0)
        samples.push({ readyMs: Math.round(readyMs), scriptMs: Math.round(metrics.ScriptDuration * 1000), taskMs: Math.round(metrics.TaskDuration * 1000), jsBytes: bytes, jsFiles: jsFiles.length, cssBytes, cssFiles: cssFiles.length })
        await page.waitForFunction(() => window.bagWorkerCompleted, null, { timeout: 10000 })
        assert.equal(await page.evaluate(() => window.mainCanvasReads), 0, 'production mascot processing must not use the main canvas')
      } finally { await context.close() }
    }
    const context = await browser.newContext({ serviceWorkers: 'block' }), page = await context.newPage(), errors = []
    try {
      page.setDefaultTimeout(8000)
      page.on('pageerror', error => errors.push(error.message))
      page.on('console', message => { if (/Failed to resolve component/.test(message.text())) errors.push(message.text()) })
      await page.addInitScript(() => localStorage.setItem('trashvoid-onboarding-v1', 'done'))
      await page.goto(`http://127.0.0.1:${server.address().port}/`)
      for (const [button, heading] of [['空间', /空间去哪了/], ['磁盘监管', '磁盘监管'], ['应用', '应用管理'], ['卸载残留', '卸载残留'],
        ['搜索', '搜索应用和文件'], ['回收站', '回收站'], ['设置', '设置'], ['更多', '更多'], ['日常清理', '日常清理']]) {
        await revealWorkspaceTools(page)
        await page.locator('.workspace-nav').getByRole('button', { name: button, exact: true }).click()
        try { await page.getByRole('heading', { name: heading, exact: typeof heading === 'string' }).waitFor() }
        catch (error) { throw Error(`${button}: ${await page.locator('body').innerText()} / ${errors.join('; ')} / ${error.message}`) }
        if (button === '搜索') {
          assert.equal(await page.locator('.el-input-number').count(), 2, 'search size controls must render in the production bundle')
          assert.equal(await page.locator('.el-input-number').first().evaluate(el => getComputedStyle(el).position), 'relative', 'search controls must load their deferred styles')
          await page.getByRole('combobox', { name: '结果类型' }).locator('xpath=ancestor::div[contains(concat(" ", normalize-space(@class), " "), " el-select ")][1]').click()
          await page.getByRole('option', { name: '只搜文件', exact: true }).click()
        }
        if (button === '应用') {
          await page.getByRole('combobox', { name: '应用排序' }).locator('xpath=ancestor::div[contains(concat(" ", normalize-space(@class), " "), " el-select ")][1]').click()
          await page.getByRole('option', { name: '名称排序', exact: true }).click()
        }
        if (button === '磁盘监管') {
          await page.getByRole('combobox', { name: '查看时间' }).locator('xpath=ancestor::div[contains(concat(" ", normalize-space(@class), " "), " el-select ")][1]').click()
          await page.getByRole('option', { name: '近 7 天', exact: true }).click()
        }
        if (button === '设置') {
          assert.equal(await page.locator('.el-switch').count(), 1, 'schedule switch must render in the production bundle')
          assert.equal(await page.locator('.el-switch').first().evaluate(el => getComputedStyle(el).position), 'relative', 'schedule switch must load its deferred styles')
          assert.ok(await page.locator('.el-tag').count() > 0, 'schedule status must render in the production bundle')
          await page.getByRole('button', { name: '智能解释', exact: true }).click()
          await page.getByRole('heading', { name: '联网搜索', exact: true }).waitFor()
          assert.equal(await page.locator('form.el-form').count(), 2, 'both settings forms must render in the production bundle')
          assert.ok(await page.locator('.el-form-item').count() >= 4)
          assert.equal(await page.locator('.el-form-item').first().evaluate(el => getComputedStyle(el).marginBottom), '18px', 'settings forms must load their deferred styles')
          await page.locator('.ai-settings .el-select').first().click()
          await page.getByRole('option', { name: '百炼原生接口（保留自带联网搜索）', exact: true }).click()
          assert.equal(await page.locator('.search-settings').count(), 0)
        }
      }
      assert.deepEqual(errors, [])
    } finally { await context.close() }
    const duplicates = await browser.newContext({ serviceWorkers: 'block' }), duplicatePage = await duplicates.newPage(), duplicateErrors = []
    try {
      duplicatePage.on('pageerror', error => duplicateErrors.push(error.message))
      await duplicatePage.addInitScript(() => {
        localStorage.setItem('trashvoid-onboarding-v1', 'done')
        window.fixtureFail = true
        const copies = [0, 1].map(i => ({ id: 'copy-' + i, path: 'C:\\FixtureOnly\\copy-' + i + '.tmp', name: 'copy-' + i + '.tmp', bytes: 1, canDelete: true }))
        window.trashVoidAPI = { listDrives: async () => [{ letter: 'C:', usedGb: 1, totalGb: 2 }], aiSettings: async () => ({ enabled: false }),
          findDuplicates: async () => { if (window.fixtureFail) throw Error('fixture failure'); return { token: 'fixture', groups: [{ id: 'group', name: 'fixture', copies, files: copies.map(item => item.path), count: 2, bytes: 1 }] } },
          cancelAdvancedScan: async () => true }
      })
      await duplicatePage.goto(`http://127.0.0.1:${server.address().port}/`)
      await revealWorkspaceTools(duplicatePage)
      await duplicatePage.locator('.workspace-nav').getByRole('button', { name: '空间', exact: true }).click()
      await duplicatePage.getByRole('button', { name: '重复文件', exact: true }).click()
      await duplicatePage.getByRole('button', { name: '开始扫描', exact: true }).click()
      await duplicatePage.locator('.el-alert').getByText('分析没有完成', { exact: true }).waitFor()
      assert.equal(await duplicatePage.locator('.el-alert').evaluate(el => getComputedStyle(el).getPropertyValue('--el-alert-padding').trim()), '8px 16px', 'alerts must load their deferred styles')
      await duplicatePage.evaluate(() => { window.fixtureFail = false })
      await duplicatePage.getByRole('button', { name: '开始扫描', exact: true }).click()
      const group = duplicatePage.locator('.duplicate-group').first(); await group.waitFor()
      await fileAction(duplicatePage, group.locator('.duplicate-summary'), '查看副本')
      assert.equal(await group.locator('.el-radio').count(), 2, 'duplicate choices must render in the production bundle')
      assert.equal(await group.locator('.el-radio').first().evaluate(el => getComputedStyle(el).getPropertyValue('--el-radio-input-height').trim()), '14px', 'duplicate choices must load their deferred styles')
      await group.locator('.el-radio').nth(1).click()
      assert.equal(await group.locator('.el-radio input').nth(1).isChecked(), true)
      assert.deepEqual(duplicateErrors, [])
    } finally { await duplicates.close() }
    const failed = await browser.newContext({ serviceWorkers: 'block' }), failedPage = await failed.newPage()
    try {
      await failedPage.addInitScript(() => localStorage.setItem('trashvoid-onboarding-v1', 'done'))
      await failedPage.route('**/assets/SearchView-*.js', route => route.abort())
      await failedPage.goto(`http://127.0.0.1:${server.address().port}/`)
      await revealWorkspaceTools(failedPage)
      await failedPage.locator('.workspace-nav').getByRole('button', { name: '搜索', exact: true }).click()
      await failedPage.getByRole('alert').getByText('页面暂时无法打开，请重新启动软件后再试。').waitFor()
    } finally { await failed.close() }
    const game = await browser.newContext({ serviceWorkers: 'block' }), gamePage = await game.newPage(), gameRequests = [], gameErrors = []
    try {
      gamePage.on('request', request => gameRequests.push(request.url()))
      gamePage.on('pageerror', error => gameErrors.push(error.message))
      await gamePage.addInitScript(() => {
        localStorage.setItem('trashvoid-onboarding-v1', 'done')
        window.trashVoidAPI = { listDrives: async () => [{ letter: 'C:', usedGb: 1, totalGb: 2 }], findLargeFiles: () => new Promise(() => {}) }
      })
      await gamePage.goto(`http://127.0.0.1:${server.address().port}/`)
      await revealWorkspaceTools(gamePage)
      await gamePage.locator('.workspace-nav').getByRole('button', { name: '空间', exact: true }).click()
      await gamePage.getByRole('button', { name: '大文件', exact: true }).click()
      assert.ok(!gameRequests.some(url => /LoadingRunner-.*\.js/.test(url)), 'the game code is not loaded before a scan')
      await gamePage.getByRole('button', { name: '开始扫描', exact: true }).click()
      await gamePage.locator('.loading-runner').waitFor()
      assert.ok(gameRequests.some(url => /LoadingRunner-.*\.js/.test(url)), 'the game code is loaded when shown')
      assert.deepEqual(gameErrors, [])
    } finally { await game.close() }
    const median = name => samples.map(row => row[name]).sort((a, b) => a - b)[Math.floor(samples.length / 2)]
    console.log(JSON.stringify({ syntheticBrowserPreview: true, cpuThrottle: 4, navigationAndFailedChunkChecked: true, deferredGameChecked: true, samples, median: Object.fromEntries(['readyMs', 'scriptMs', 'taskMs', 'jsBytes', 'jsFiles', 'cssBytes', 'cssFiles'].map(name => [name, median(name)])) }))
  } finally { await browser.close(); await new Promise(resolve => server.close(resolve)) }
}
run().catch(error => { console.error(error); process.exitCode = 1 })
