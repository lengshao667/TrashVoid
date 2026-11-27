const { clickWorkspaceTool } = require('./fixtures/workspace-nav.cjs')
const { revealWorkspaceTools } = require('./fixtures/workspace-nav.cjs')
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { createServer } = require('vite')
const { fileMenu, fileAction } = require('./fixtures/file-menu.cjs')
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'C:/Users/qsrgu/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright')

async function run() {
  const output = await fs.mkdtemp(path.join(os.tmpdir(), 'tv-drive-regression-'))
  const server = await createServer({ cacheDir: path.join(output, 'vite-cache'), server: { host: '127.0.0.1', port: 0, watch: null } }); await server.listen()
  const browser = await chromium.launch({ channel: 'msedge', headless: true })
  try {
    const page = await browser.newPage({ viewport: { width: 1180, height: 850 } })
    page.setDefaultTimeout(10000)
    page.setDefaultNavigationTimeout(45000)
    const errors = []; page.on('pageerror', error => errors.push(error.message))
    await page.addInitScript(() => {
      localStorage.setItem('trashvoid-onboarding-v1', 'done')
      const drives = ['C:', 'D:'].map(letter => ({ letter, usedBytes: 100, freeBytes: 100, usedGb: 1, totalGb: 2 }))
      const file = drive => ({ id: drive + '-video', name: drive[0] + '-video.mp4', path: drive + '\\Media\\video.mp4', bytes: 1000, canDelete: true, plainSummary: '个人视频。' })
      const dir = drive => ({ name: drive[0] + '-Archive', path: drive + '\\Archive', bytes: 100, files: 2, hasChildren: true })
      window.fixture = { calls: [], pending: {}, delayed: false, changed: null, saved: 0 }
      const listeners = new Set()
      window.fixture.changed = () => listeners.forEach(callback => callback())
      const resolveScan = (feature, drive, result) => {
        window.fixture.calls.push([feature, drive])
        return window.fixture.delayed && drive === 'C:' ? new Promise(resolve => { window.fixture.pending[feature] = () => resolve(result) }) : Promise.resolve(result)
      }
      const dailyScan = token => ({ drive: drives[0], categories: [{ key: 'system', name: '旧分类', sizeGb: 1,
        files: [{ id: 'legacy', name: 'LEGACY-CATEGORY', path: 'C:\\Legacy', bytes: 100 }] }], cleanupGroups: [], scanToken: token, partial: true })
      window.trashVoidAPI = {
        listDrives: async () => drives, loadScanCache: async () => dailyScan('cached-daily'),
        scanDrive: async () => { window.fixture.calls.push(['daily', 'C:']); return dailyScan('fresh-daily') },
        onScanProgress: () => () => {},
        getSchedule: async () => ({ enabled: false, registered: true, taskEnabled: true, frequency: '每天' }),
        getScheduleHistory: async () => ({ runs: [], totalCount: 105, totalBytes: 1050 }),
        setSchedule: async () => { window.fixture.saved++; throw Error('已停止自动清理，但系统计划任务未能移除：Access denied') },
        aiSettings: async () => ({ enabled: false }),
        onFilesChanged: callback => { listeners.add(callback); return () => listeners.delete(callback) },
        findLargeFiles: (drive, options) => { if (options.root !== drive + '\\') throw Error('explicit large scope required'); return resolveScan('large', drive, { items: [file(drive)], token: drive + '-large', scannedFiles: 1 }) },
        findDuplicates: (drive, options) => { if (options.root !== drive + '\\') throw Error('explicit duplicate scope required'); const copies = [file(drive), { ...file(drive), id: 'copy', path: drive + '\\Media\\copy.mp4' }]; return resolveScan('duplicates', drive, { groups: [{ id: drive, name: drive[0] + '-duplicate', count: 2, bytes: 1000, files: copies.map(x => x.path), copies }], token: drive + '-duplicate' }) },
        cancelAdvancedScan: async feature => { window.fixture.calls.push(['cancel', feature]) },
        scanCapacity: async (drive, _id, options) => { if (options.root !== drive + '\\') throw Error('explicit capacity scope required'); return { root: options.root, drive: drives.find(d => d.letter === drive), roots: [dir(drive)], bytes: 100, files: 2, capacityToken: drive + '-capacity', issues: [], scannedAt: new Date().toISOString() } },
        onCapacityProgress: () => () => {}, cancelCapacity: async () => {},
        getCapacityChildren: async (token, target) => { await new Promise(resolve => setTimeout(resolve, 50)); return { children: [{ ...dir(target.slice(0, 2)), name: 'Child', path: target + '\\Child', kind: 'folder', hasChildren: false }, { name: 'shared.txt', path: target + '\\shared.txt', kind: 'file', files: 1, bytes: 9, sharedContent: true, hasChildren: false }] } },
        trashLargeFile: async () => { window.fixture.changed(); return { success: true } }
      }
    })
    await page.goto('http://127.0.0.1:' + server.httpServer.address().port)
    await page.getByRole('combobox', { name: '当前磁盘' }).waitFor()
    const select = drive => page.getByRole('combobox', { name: '当前磁盘' }).selectOption(drive)
    // Duplicate and large-file checks moved into the space page, so these tabs are page-level buttons now.
    const tab = name => page.getByRole('button', { name, exact: true }).click()
    const startScope = async (drive, name = '开始扫描') => {
      await page.getByRole('button', { name, exact: true }).click()
    }
    assert.deepEqual(await page.evaluate(() => window.fixture.calls), [], 'startup does not adopt a retired cache or scan')
    const assertNoLegacy = async () => {
      assert.equal(await page.locator('.space-categories,.quick-list,.space-filters').count(), 0)
      assert.equal(await page.getByRole('button', { name: '应用与快速扫描', exact: true }).count(), 0)
      assert.equal(await page.getByText('LEGACY-CATEGORY', { exact: true }).count(), 0)
    }
    await clickWorkspaceTool(page, '空间')
    await page.getByRole('heading', { name: '还没有容量统计', exact: true }).waitFor()
    await assertNoLegacy()
    const checkCompactSpace = async panelLimit => {
      const panel = await page.locator('.capacity-panel').boundingBox()
      const frame = await page.locator('.space-page').boundingBox()
      const empty = await page.locator('.space-empty').boundingBox()
      assert.ok(panel.height <= panelLimit, 'capacity controls stay compact')
      const padding=await page.locator('.space-page').evaluate(el=>parseFloat(getComputedStyle(el).paddingBottom))
      assert.ok(empty.y >= panel.y && await page.getByRole('button', { name: '开始统计', exact: true }).isVisible(), 'the empty state retains the explicit scan action')
      assert.ok(empty.y + empty.height <= frame.y + frame.height - padding + 2, 'the empty state remains inside the page')
    }
    await checkCompactSpace(80)
    await page.setViewportSize({ width: 680, height: 850 })
    await checkCompactSpace(125)
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 2))
    await page.screenshot({ path: path.join(output, 'space-compact-680.png'), fullPage: false })
    await page.setViewportSize({ width: 1180, height: 850 })
    await tab('日常清理')
    await page.getByRole('button', { name: '重新审查', exact: true }).click()
    await page.waitForFunction(() => window.fixture.calls.some(call => call[0] === 'daily'))
    await page.locator('.daily-summary').waitFor()
    assert.equal(await page.getByText('LEGACY-CATEGORY', { exact: true }).count(), 0, 'the daily page never renders legacy categories')
    await clickWorkspaceTool(page, '空间')
    await page.getByRole('heading', { name: '还没有容量统计', exact: true }).waitFor()
    await assertNoLegacy()
    await page.screenshot({ path: path.join(output, 'space-without-legacy.png'), fullPage: false })
    await select('D:'); await assertNoLegacy(); await select('C:'); await assertNoLegacy()
    for (const [feature, name, selector] of [['large', '大文件', '.large-file-list'], ['duplicates', '重复文件', '.duplicate-list']]) {
      await select('C:'); await clickWorkspaceTool(page, '空间'); await tab(name)
      const featureCalls = () => page.evaluate(key => window.fixture.calls.filter(call => call[0] === key).length, feature)
      const beforeC = await featureCalls()
      assert.equal(await page.locator(selector).count(), 0, 'entering a page cannot start scanning')
      await startScope('C:')
      await page.locator(selector).getByText(feature === 'large' ? 'C-video.mp4' : 'C-duplicate', { exact: true }).waitFor()
      await select('D:')
      assert.equal(await featureCalls(), beforeC + 1, 'changing drive cannot start scanning')
      assert.equal(await page.locator(selector).count(), 0, 'the old drive results are cleared')
      await startScope('D:')
      await page.locator(selector).getByText(feature === 'large' ? 'D-video.mp4' : 'D-duplicate', { exact: true }).waitFor()
      assert.equal((await page.locator(selector).textContent()).includes('C-'), false)
      // A delayed C response must not overwrite the later D response.
      await page.evaluate(() => { window.fixture.delayed = true })
      await select('C:')
      await startScope('C:')
      await page.waitForFunction(key => !!window.fixture.pending[key], feature)
      await select('D:')
      await startScope('D:')
      await page.locator(selector).waitFor()
      await page.evaluate(key => window.fixture.pending[key](), feature)
      await page.waitForTimeout(100)
      assert.equal((await page.locator(selector).textContent()).includes('C-'), false)
      await select('C:')
      await page.evaluate(key => { window.fixture.delayed = true; delete window.fixture.pending[key] }, feature)
      await startScope('C:')
      await page.waitForFunction(key => !!window.fixture.pending[key], feature)
      const previousCancels = await page.evaluate(key => window.fixture.calls.filter(call => call[0] === 'cancel' && call[1] === key).length, feature)
      await page.evaluate(() => window.fixture.changed())
      await page.getByText('文件已经变化，之前的结果已失效。请重新扫描。', { exact: true }).waitFor()
      assert.equal(await page.evaluate(key => window.fixture.calls.filter(call => call[0] === 'cancel' && call[1] === key).length, feature), previousCancels + 1)
      await page.evaluate(key => window.fixture.pending[key](), feature)
      await page.waitForTimeout(100)
      assert.equal(await page.locator(selector).count(), 0, 'an invalidated scan must not repopulate its old results')
      assert.equal(await page.getByText('文件已经变化，之前的结果已失效。请重新扫描。', { exact: true }).count(), 1)
      await page.evaluate(() => { window.fixture.delayed = false })
      await select('D:')
    }
    await page.evaluate(() => {
      const oldScan = window.trashVoidAPI.scanCapacity
      window.fixture.pages = []
      const rows = Array.from({ length: 65 }, (_, i) => ({ name: 'D-directory-' + i, path: 'D:\\Folder-' + i, bytes: 1, files: 1, hasChildren: false }))
      rows[0] = { ...rows[0], kind: 'folder', hasChildren: true, children: [0, 1].map(i => ({ name: 'local-' + i, path: 'D:\\Folder-0\\local-' + i, kind: 'file', bytes: 1, files: 1 })) }
      window.trashVoidAPI.scanCapacity = async (...args) => { const result = await oldScan(...args); return args[0] === 'D:' ? { ...result, root: 'D:\\', rootCount: 65, roots: rows.slice(0, 30) } : result }
      const oldChildren = window.trashVoidAPI.getCapacityChildren
      window.trashVoidAPI.getCapacityChildren = async (token, target, offset = 0, limit = 30) => {
        if (target !== 'D:\\') return oldChildren(token, target)
        window.fixture.pages.push(offset)
        if (window.fixture.failPage) { window.fixture.failPage = false; throw Error('模拟目录读取失败') }
        return { total: rows.length, children: rows.slice(offset, offset + limit) }
      }
    })
    await clickWorkspaceTool(page, '空间')
    await startScope('D:', '开始统计')
    await page.locator('.directory-list .data-row').nth(29).waitFor()
    const table = await page.locator('.directory-list').boundingBox()
    const frame = await page.locator('.space-page').boundingBox()
    // The scan-scope picker was removed from every page, so the table starts higher;
    // the duplicate/large entry row inside the space page adds roughly 36px back.
    assert.ok(table.y - frame.y <= 400, 'the directory table keeps its original 360px budget plus the space entry row')
    await page.screenshot({ path: path.join(output, 'space-completed-scope.png'), fullPage: false })
    const pager = page.getByRole('navigation', { name: '目录结果分页' })
    await page.evaluate(() => { window.fixture.failPage = true })
    await pager.locator('.btn-next').click()
    await page.getByText('模拟目录读取失败', { exact: true }).waitFor()
    assert.equal(await page.locator('.directory-list .data-row').count(), 30)
    assert.equal((await pager.locator('.el-pager .is-active').innerText()).trim(), '1', 'failed pages must retain the current page')
    await pager.locator('.btn-next').click()
    await page.locator('.directory-list').getByText('D-directory-30', { exact: true }).waitFor()
    assert.equal(await page.locator('.directory-list .data-row').count(), 30)
    await pager.locator('.btn-next').click()
    await page.locator('.directory-list').getByText('D-directory-64', { exact: true }).waitFor()
    assert.equal(await page.locator('.directory-list .data-row').count(), 5)
    await pager.locator('.btn-prev').click()
    await page.locator('.directory-list').getByText('D-directory-30', { exact: true }).waitFor()
    await pager.locator('.btn-prev').click()
    await page.locator('.directory-list').getByText('D-directory-0', { exact: true }).waitFor()
    assert.deepEqual(await page.evaluate(() => window.fixture.pages), [30, 30, 60, 30])
    await page.setViewportSize({ width: 390, height: 800 })
    const pagerBox = await pager.boundingBox()
    assert.ok(pagerBox.x >= 0 && pagerBox.x + pagerBox.width <= 390, 'pagination fits narrow windows')
    const narrowDirectory = await page.locator('.directory-list').evaluate(el => ({
      horizontalOverflow: el.scrollWidth > el.clientWidth + 1,
      actionsOutsideViewport: [...el.querySelectorAll('.space-actions button')].some(button => button.getBoundingClientRect().right > innerWidth + 1)
    }))
    assert.deepEqual(narrowDirectory, { horizontalOverflow: false, actionsOutsideViewport: false })
    await page.locator('.directory-list .data-row').first().scrollIntoViewIfNeeded()
    await page.screenshot({ path: path.join(output, 'space-directories-390.png') })
    await page.setViewportSize({ width: 1180, height: 900 })
    await page.locator('.directory-list .space-item-open').first().click()
    await page.locator('.directory-list').getByText('local-1', { exact: true }).waitFor()
    assert.equal(await pager.count(), 0, 'an already-loaded directory uses its own total, not the root total')
    await page.locator('.space-breadcrumbs > button:first-child').click()
    // Restore a normal root for the existing drill-down and cross-drive checks.
    await page.evaluate(() => {
      const scan = window.trashVoidAPI.scanCapacity
      window.trashVoidAPI.scanCapacity = async (...args) => ({ ...await scan(...args), rootCount: 1,
        roots: [{ name: args[0][0] + '-Archive', path: args[0] + '\\Archive', bytes: 100, files: 2, hasChildren: true }] })
    })
    await page.getByRole('button', { name: '重新统计', exact: true }).click()
    await page.locator('.directory-list').getByText('D-Archive', { exact: true }).waitFor()
    await select('C:')
    await startScope('C:', '开始统计')
    await page.locator('.directory-list').getByText('C-Archive', { exact: true }).waitFor()
    const sector = page.locator('.map-sectors path').first()
    await page.keyboard.press('Tab')
    await sector.focus()
    assert.equal(await sector.evaluate(el => getComputedStyle(el).strokeWidth), '2px', 'keyboard focus follows the sector shape')
    const clickPoint = await sector.evaluate(el => {
      const point = new DOMPoint(278, 160).matrixTransform(el.getScreenCTM())
      el.addEventListener('click', () => { el.dataset.clickOutline = getComputedStyle(el).outlineStyle }, { once: true })
      return { x: point.x, y: point.y }
    })
    const clickedSector = await sector.elementHandle()
    await page.mouse.click(clickPoint.x, clickPoint.y)
    assert.equal(await clickedSector.getAttribute('data-click-outline'), 'none', 'mouse click has no rectangular focus outline')
    await page.locator('.directory-list').getByText('Child', { exact: true }).waitFor()
    assert.equal(await page.locator('.directory-list .data-row').first().locator('.space-item-open').getAttribute('title'), 'Child')
    assert.match(await page.locator('.directory-list .data-row').nth(1).innerText(), /shared\.txt/)
    await select('D:')
    await page.locator('.directory-list').getByText('D-Archive', { exact: true }).waitFor()
    assert.equal((await page.locator('.directory-list').textContent()).includes('C:'), false)
    await assertNoLegacy()
    // Re-entering a cached view must initialize progress before asynchronous drill-down.
    await tab('大文件'); await startScope('D:'); await page.locator('.large-file-list').waitFor(); await clickWorkspaceTool(page, '空间')
    await page.locator('.directory-list .space-item-open').first().click()
    await page.locator('.directory-list').getByText('Child', { exact: true }).waitFor()
    await tab('大文件')
    await startScope('D:')
    await fileAction(page, page.locator('.large-file-list .data-row').first(), '删除（移入回收站）')
    await page.getByRole('dialog').getByRole('button', { name: '移入回收站', exact: true }).click()
    await page.waitForFunction(() => !document.querySelector('.large-file-entry'))
    await clickWorkspaceTool(page, '空间')
    await page.getByRole('button', { name: '开始统计', exact: true }).waitFor()
    assert.equal(await page.locator('.directory-list').count(), 0, 'deletion invalidates old capacity and directory state')
    await assertNoLegacy()
    await revealWorkspaceTools(page)
    await page.locator('.workspace-nav-links').getByRole('button', { name: '设置', exact: true }).click()
    await page.getByRole('button', { name: '移除残留任务', exact: true }).click()
    await page.getByText(/已停止自动清理，但系统计划任务未能移除：Access denied/).waitFor()
    assert.equal(await page.locator('.row-item').filter({ hasText: '自动准备清理清单' }).getByRole('switch').getAttribute('aria-checked'), 'false')
    await page.screenshot({ path: path.join(output, 'schedule-safe-failure.png'), fullPage: true })
    assert.deepEqual(errors, [])
    console.log(JSON.stringify({ passed: true, checks: ['compact space controls', 'compact empty state', 'directory results near the top', 'cached daily scan cannot show legacy space', 'fresh daily scan cannot show legacy space', 'both advanced pages switch drives', 'late responses ignored', 'directory reset', 'cached drill-down', 'deletion invalidation', 'schedule failure and totals'], output }))
  } finally { await browser.close(); await server.close() }
}
run().catch(error => { console.error(error); process.exitCode = 1 })
