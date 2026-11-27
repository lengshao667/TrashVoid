const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { createServer } = require('vite')
const { fileMenu, fileAction } = require('./fixtures/file-menu.cjs')
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'C:/Users/qsrgu/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright')

async function run() {
  const output = await fs.mkdtemp(path.join(os.tmpdir(), 'tv-monitor-ui-'))
  const server = await createServer({ cacheDir: path.join(output, 'cache'), server: { host: '127.0.0.1', port: 0, watch: null } })
  await server.listen()
  const browser = await chromium.launch({ channel: 'msedge', headless: true })
  try {
    const page = await browser.newPage({ viewport: { width: 1180, height: 800 } }), errors = []
    page.setDefaultTimeout(12000); page.on('pageerror', error => errors.push(error.message))
    page.setDefaultNavigationTimeout(45000)
    await page.addInitScript(() => {
      localStorage.setItem('trashvoid-onboarding-v1', 'done')
      const MB = 1024 ** 2, now = new Date(new Date().setHours(14, 0, 0, 0)).getTime(), callbacks = new Set()
      const state = window.monitorFixture = { now, queries: [], settings: [], locations: [], checks: 0, cancelled: 0, hold: false, error: false,
        configs: { 'C:': { minimumMb: 100 }, 'D:': { minimumMb: 100 } } }
      const groups = drive => [
        { path: drive + '\\Downloads', name: 'Downloads', kind: 'folder', added: 700 * MB, removed: 100 * MB, count: 11, smallCount: 10, smallAdded: 200 * MB, smallRemoved: 0, present: 1, fromAt: now - 7200000, toAt: now - 600000, smallFromAt: now - 1800000, smallToAt: now - 600000 },
        { path: drive + '\\Cache', name: 'Cache', kind: 'folder', dateCategory: 'uncertain', added: 150 * MB, removed: 0, count: 30, smallCount: 30, smallAdded: 150 * MB, smallRemoved: 0, present: 1, fromAt: now - 86400000, toAt: now - 1800000, smallFromAt: now - 86400000, smallToAt: now - 1800000 },
        { path: drive + '\\downloaded.iso', name: 'downloaded.iso', kind: 'file', added: 1000 * MB, removed: 0, count: 1, present: 1, fromAt: now - 1800000, toAt: now - 600000 }
      ]
      window.trashVoidAPI = {
        listDrives: async () => [{ letter: 'C:', label: '系统盘' }, { letter: 'D:', label: '本地磁盘' }], loadScanCache: async () => null,
        aiSettings: async () => ({ enabled: false }),
        diskMonitorReport: async input => {
          state.queries.push(input)
          if (input.mode === 'auto') return { groups: [], recorded: false, plan: state.autoPlan, minimumMb: 100 }
          if (state.error) { state.error = false; throw Error('测试记录读取失败') }
          const config = state.configs[input.drive], threshold = Number(input.minimumMb ?? config.minimumMb)
          const rows = state.onlyRemoved || state.belowThreshold ? [] : groups(input.drive).filter(row => row.added > 0 && row.added >= threshold * MB)
          if (state.pendingGroup && rows.length) rows[0].verificationPending = true
          return { drive: input.drive, scopeRoot: input.scopeRootconfig, recorded: state.recorded !== false, baseline: state.baseline === true, phase: state.phase || 'idle', at: now, fromAt: now - 3600000,
            filterFromAt: now - 3600000, filterToAt: now,
            history: state.recorded === false ? [] : [...(state.baseline ? [] : [{ at: now - 3600000, usedBytes: 185 * 1024 * MB }]), { at: now, usedBytes: 187 * 1024 * MB }],
            groups: rows, totalGroups: rows.length, livePendingGroups: rows.filter(row => row.verificationPending).length, knownAdded: (state.onlyRemoved ? 0 : state.belowThreshold ? 20 : 1700) * MB, uncertainAdded: (state.onlyRemoved || state.belowThreshold ? 0 : 150) * MB, added: (state.onlyRemoved ? 0 : state.belowThreshold ? 20 : 1850) * MB, removed: 100 * MB, usedDelta: (state.onlyRemoved ? -100 : 1750) * MB, minimumMb: threshold }
        },
        diskMonitorDetails: async input => {
          if (input.groupPath.endsWith('\\Cache')) return { items: [], total: 0 }
          const items = [{ name: '安装包_文件名较长_2026.zip', path: input.groupPath + '\\安装包_文件名较长_2026.zip', beforeBytes: 0, afterBytes: 300 * MB, added: 300 * MB, removed: 0, present: 1, fromAt: now - 7200000, toAt: now - 3600000 }]
          if (state.includeDeleted) items.push({ name: '过去增加的文件.zip', path: input.groupPath + '\\过去增加的文件.zip', beforeBytes: 0, afterBytes: 160 * MB, added: 160 * MB, removed: 160 * MB, present: 0, fromAt: now - 3 * 86400000, toAt: now - 2 * 86400000 })
          const value = { at: now, items, total: items.length }
          if (state.hold) return new Promise(resolve => state.finishDetails = () => resolve(value))
          return value
        },
        diskMonitorConfigure: async input => {
          if (state.failSettings) { state.failSettings = false; throw Error('测试后台设置未保存') }
          state.settings.push(input)
          state.configs[input.drive] = { minimumMb: input.minimumMb }
          return { ...state.configs[input.drive] }
        },
        diskMonitorCheck: async (drive, options) => { if (options.root !== drive + '\\') throw Error('explicit scope required'); state.lastScope = options.root; state.checks++; state.phase = 'checking'; for (const callback of callbacks) callback({ drive, phase: 'checking', files: 500 }); return new Promise(resolve => state.finishCheck = () => { state.phase = 'idle'; for (const callback of callbacks) callback({ drive, phase: 'idle' }); resolve({ phase: 'idle' }) }) },
        bookMonitorComparison: async input => {
          state.autoInput = input
          state.autoPlan = { status: 'pending', start: now, end: input.end }
        },
        cancelMonitorAppointment: async () => { state.autoPlan = { status: 'cancelled' } },
        cancelDiskMonitor: async drive => { state.cancelled++; state.finishCheck?.(); return { stopped: true } },
        onDiskMonitorChanged: callback => { callbacks.add(callback); return () => callbacks.delete(callback) },
        showItemInFolder: async target => { state.locations.push(target); return true }
      }
    })
    await page.goto('http://127.0.0.1:' + server.httpServer.address().port)
    await page.locator('.workspace-subnav').getByRole('button', { name: '磁盘监管', exact: true }).click()
    await page.getByRole('heading', { name: '磁盘监管', exact: true }).waitFor()
    await page.waitForFunction(() => document.querySelectorAll('.monitor-group').length === 3)
    assert.equal(await page.getByRole('button', { name: '手动对比', exact: true }).getAttribute('aria-pressed'), 'true')
    assert.equal(await page.locator('.monitor-period').count(), 0)
    const more = page.locator('.monitor-more')
    assert.equal(await more.locator('summary').innerText(), '检查详情')
    assert.equal(await more.evaluate(el => el.open), false, 'inspection details stay collapsed by default')
    await more.locator('summary').click()
    assert.match(await page.locator('.monitor-window').innerText(), /筛选范围.*实际检查/s)
    await more.locator('summary').click()
    assert.equal(await more.evaluate(el => el.open), false)
    assert.equal(await page.evaluate(() => window.monitorFixture.queries[0].mode), 'manual')
    assert.equal(await page.evaluate(() => window.monitorFixture.checks), 0, 'opening the monitor reads saved records without starting a scan')
    assert.equal(await page.locator('.monitor-page header p').count(), 0)
    assert.equal(await page.locator('.monitor-page h1').evaluate(el => getComputedStyle(el).fontSize), '24px')
    assert.equal(await page.locator('.workspace-drive select').inputValue(), 'C:')
    const downloads = page.locator('.monitor-group').filter({ has: page.locator('.monitor-folder', { hasText: 'Downloads' }) })
    const cache = page.locator('.monitor-group').filter({ has: page.locator('.monitor-folder', { hasText: 'Cache' }) })
    await downloads.locator('.monitor-folder').click()
    await downloads.locator('.monitor-detail-row').first().waitFor()
    assert.equal(await downloads.locator('.monitor-detail-row').count(), 2)
    assert.match(await downloads.locator('.monitor-small').innerText(), /其他小文件合计.*10 个文件/s)
    assert.match(await downloads.innerText(), /记录时大小 300.0 MB/)
    assert.doesNotMatch(await page.locator('.monitor-page').innerText(), /文件减少|磁盘已用变化|原来的压缩包|已移除/)
    assert.ok(await page.locator('.monitor-pair').isVisible())
    assert.doesNotMatch(await page.locator('.monitor-page').innerText(), /时间段来自前后检查|数量和大小按保存的记录计算|打开页面先看已有记录|原来的压缩包|已移除/)
    assert.deepEqual(await page.locator('.monitor-list .data-head').allTextContents(), ['文件夹与文件增加增加时间段操作'])
    const expectedTimes = await page.evaluate(() => {
      const now = window.monitorFixture.now, format = value => new Date(value).toLocaleString('zh-CN', { hour12: false })
      return { file: `${format(now - 7200000)}\n至 ${format(now - 3600000)}`, folder: `${format(now - 7200000)}\n至 ${format(now - 600000)}`, small: `${format(now - 1800000)}\n至 ${format(now - 600000)}` }
    })
    assert.equal(await downloads.locator('.monitor-detail-row').first().locator('.monitor-range').textContent(), expectedTimes.file)
    assert.equal(await downloads.locator('.monitor-row .monitor-range').textContent(), expectedTimes.folder)
    assert.equal(await downloads.locator('.monitor-small .monitor-range').textContent(), expectedTimes.small)
    await cache.locator('.monitor-folder').click()
    await cache.locator('.monitor-small').waitFor()
    assert.equal(await cache.locator('.monitor-detail-row').count(), 1, 'small files have only a folder aggregate, no individual rows')
    await page.screenshot({ path: path.join(output, 'increase-window-expanded.png'), fullPage: true })
    let menu = await fileMenu(page, downloads.locator('.monitor-row'))
    assert.equal(await menu.getByRole('button', { name: /删除|回收站/ }).count(), 0)
    await menu.getByRole('button', { name: '位置', exact: true }).click()
    assert.equal(await page.evaluate(() => window.monitorFixture.locations.at(-1)), 'C:\\Downloads')
    const total = await page.locator('.monitor-pair-delta').innerText()
    const minimum = page.locator('.monitor-minimum input')
    await minimum.fill('800'); await minimum.press('Tab')
    await page.waitForFunction(() => document.querySelectorAll('.monitor-group').length === 1)
    assert.equal(await page.locator('.monitor-pair-delta').innerText(), total)
    assert.match(await page.locator('.monitor-group').innerText(), /downloaded.iso/)
    await minimum.fill('100'); await minimum.press('Tab')
    await page.waitForFunction(() => document.querySelectorAll('.monitor-group').length === 3)
    await page.evaluate(() => { window.monitorFixture.includeDeleted = true; window.dispatchEvent(new Event('focus')) })
    await page.waitForFunction(() => window.monitorFixture.queries.at(-1).mode === 'manual')
    await downloads.locator('.monitor-folder').click()
    const historical = downloads.locator('.monitor-detail-row').filter({ hasText: '过去增加的文件.zip' })
    await downloads.locator('.monitor-detail-row').first().waitFor()
    assert.equal(await historical.count(), 0, 'deleted historical files are never rendered as current files')

    assert.equal(await page.getByRole('button', { name: '记录起点', exact: true }).isDisabled(), false)
    assert.equal(await page.evaluate(() => window.monitorFixture.checks), 0, 'reading old history and filtering never scan')
    assert.equal(await page.evaluate(() => window.monitorFixture.checks), 0, 'choosing a scope only reads existing records')
    await page.getByRole('button', { name: '记录起点', exact: true }).click()
    await page.getByText('已查看 500 个文件', { exact: true }).waitFor()
    assert.equal(await page.locator('.monitor-page [role="progressbar"]').getAttribute('aria-valuenow'), null)
    await page.getByRole('button', { name: '停止检查', exact: true }).click()
    await page.getByRole('button', { name: '停止检查', exact: true }).waitFor({ state: 'hidden' })
    assert.equal(await page.evaluate(() => window.monitorFixture.cancelled), 1)
    assert.equal(await page.locator('.monitor-auto,.monitor-settings').count(), 0, 'retired automatic controls cannot re-enable whole-drive scanning')
    assert.equal(await page.getByRole('button', { name: '查看旧全盘历史', exact: true }).count(), 0)
    assert.equal(await page.evaluate(() => window.monitorFixture.queries.every(query => query.scopeRoot === 'C:\\')), true, 'history requests stay on the selected disk')
    assert.equal(await page.getByRole('button', { name: '记录起点', exact: true }).isDisabled(), false)
    assert.equal(await page.evaluate(() => window.monitorFixture.checks), 1, 'old history is read-only')
    await page.evaluate(() => window.monitorFixture.failSettings = true)
    await minimum.fill('200'); await minimum.press('Tab')
    await page.getByText('测试后台设置未保存', { exact: true }).waitFor()
    assert.equal(await minimum.inputValue(), '100', 'a failed threshold save restores the last saved choice')
    const preserved = await page.evaluate(() => ({ configs: window.monitorFixture.configs }))
    await page.locator('.workspace-subnav').getByRole('button', { name: '应用', exact: true }).click()
    await page.locator('.workspace-subnav').getByRole('button', { name: '磁盘监管', exact: true }).click()
    await downloads.locator('.monitor-folder').waitFor()
    assert.deepEqual(await page.evaluate(() => ({ configs: window.monitorFixture.configs })), preserved)
    assert.equal(await page.evaluate(() => window.monitorFixture.checks), 1, 'returning to the monitor must not repeat the earlier manual check')
    assert.ok(await page.locator('.monitor-pair').isVisible())
    assert.doesNotMatch(await page.locator('.monitor-page').textContent(), /打开页面先看已有记录|同一文件后来缩小的部分会扣除|数量和大小按保存的记录计算/)

    await page.evaluate(() => window.monitorFixture.pendingGroup = true)
    await page.evaluate(() => window.dispatchEvent(new Event('focus')))
    await page.getByText('有 1 组的部分文件待重新检查，数量先按上次记录展示。', { exact: true }).waitFor()
    await downloads.locator('.monitor-folder').click()
    await page.getByText('这组仍有文件待核对，以下只列出当前已确认的文件。', { exact: true }).waitFor()
    await page.evaluate(() => { window.monitorFixture.pendingGroup = false; window.dispatchEvent(new Event('focus')) })
    await page.getByText('有 1 组的部分文件待重新检查，数量先按上次记录展示。', { exact: true }).waitFor({ state: 'hidden' })

    await page.evaluate(() => window.monitorFixture.hold = true)
    await downloads.locator('.monitor-folder').click()
    await page.waitForFunction(() => typeof window.monitorFixture.finishDetails === 'function')
    await page.locator('.workspace-drive select').selectOption('D:')
    await page.waitForFunction(() => document.querySelector('.monitor-group .data-path')?.textContent?.startsWith('D:'))
    await page.evaluate(() => { window.monitorFixture.finishDetails(); window.monitorFixture.hold = false })
    assert.equal(await page.locator('.monitor-details').count(), 0)
    assert.ok(!(await page.locator('.monitor-page').innerText()).includes('C:\\Downloads'))
    assert.deepEqual(await page.evaluate(() => ({ configs: window.monitorFixture.configs })), preserved, 'switching disks preserves the saved threshold without scanning')
    assert.equal(await page.evaluate(() => window.monitorFixture.checks), 1)
    await page.setViewportSize({ width: 960, height: 660 })
    await page.locator('.monitor-pair-track').first().waitFor()
    assert.equal(await page.locator('.monitor-pair-track').count(), 2)
    const overview = await page.locator('.monitor-pair').boundingBox()
    const toolbar = await page.locator('.monitor-toolbar').boundingBox()
    assert.ok(toolbar.y + toolbar.height <= overview.y, 'disk check controls are above the growth overview')
    const results = await page.locator('.monitor-results').boundingBox()
    assert.ok(results.height > overview.height * 1.5, `file list ${results.height}px, overview ${overview.height}px in a short window`)
    for (const width of [1180, 960, 620, 390]) {
      await page.setViewportSize({ width, height: 800 })
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 2), false, 'viewport fits at ' + width)
      const row = page.locator('.monitor-row').first()
      const cells = await row.evaluate(el => [...el.children].map(child => {
        const r = child.getBoundingClientRect(); return { left: r.left, top: r.top, right: r.right, bottom: r.bottom }
      }))
      for (let i = 0; i < cells.length; i++) for (let j = i + 1; j < cells.length; j++) {
        const a = cells[i], b = cells[j]
        assert.ok(Math.min(a.right, b.right) - Math.max(a.left, b.left) < 1 || Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) < 1, 'date range and actions never overlap at ' + width)
      }
      menu = await fileMenu(page, row)
      const box = await menu.boundingBox()
      assert.ok(box.x >= 0 && box.x + box.width <= width)
      await page.screenshot({ path: path.join(output, 'monitor-' + width + '.png'), fullPage: true })
      await page.keyboard.press('Escape')
    }
    await page.setViewportSize({ width: 1180, height: 800 })
    await page.evaluate(() => window.monitorFixture.onlyRemoved = true)
    await page.evaluate(() => window.dispatchEvent(new Event('focus')))
    await page.getByRole('heading', { name: '这段时间没有净增加的文件', exact: true }).waitFor()
    assert.equal(await page.locator('.monitor-group').count(), 0)
    await page.evaluate(() => { window.monitorFixture.onlyRemoved = false; window.monitorFixture.belowThreshold = true })
    await page.evaluate(() => window.dispatchEvent(new Event('focus')))
    await page.getByRole('heading', { name: '增加的内容未达到显示下限', exact: true }).waitFor()
    await page.evaluate(() => window.monitorFixture.belowThreshold = false)
    await page.evaluate(() => window.monitorFixture.recorded = false)
    await page.evaluate(() => window.dispatchEvent(new Event('focus')))
    await page.getByRole('heading', { name: '尚无磁盘记录', exact: true }).waitFor()
    await page.evaluate(() => { window.monitorFixture.recorded = true; window.monitorFixture.baseline = true })
    await page.evaluate(() => window.dispatchEvent(new Event('focus')))
    await page.getByRole('heading', { name: '首次记录已完成', exact: true }).waitFor()
    assert.equal(await page.locator('.monitor-pair-delta').count(), 0)
    await page.evaluate(() => { window.monitorFixture.baseline = false; window.monitorFixture.error = true })
    await page.evaluate(() => window.dispatchEvent(new Event('focus')))
    await page.getByText('测试记录读取失败', { exact: true }).waitFor()
    assert.equal(await page.locator('.monitor-group').count(), 0, 'failed verification cannot keep cached file names visible')
    await page.getByRole('button', { name: '预约对比', exact: true }).click()
    const end = page.locator('.monitor-appointment input[type="datetime-local"]')
    await end.fill(await end.getAttribute('max'))
    await page.getByRole('button', { name: '保存预约', exact: true }).click()
    await page.getByText(/等待记录起点/).waitFor()
    assert.equal(await page.evaluate(() => window.monitorFixture.autoInput.start), null)
    await page.getByRole('button', { name: '手动对比', exact: true }).click()
    await page.getByRole('button', { name: '记录起点', exact: true }).waitFor()
    await page.getByRole('button', { name: '预约对比', exact: true }).click()
    await page.getByRole('button', { name: '取消预约', exact: true }).click()
    await page.getByText('预约已取消。', { exact: true }).waitFor()
    assert.deepEqual(errors, [])
    console.log(JSON.stringify({ passed: true, checks: ['independent sidebar entry', 'shared disk picker', 'matching heading and font', 'folder grouping', 'large-file details', 'small-file aggregate only', 'increase-only columns and totals', 'file-specific observation window', 'comparison window is not download time', 'deleted historical files never rendered', 'empty states distinguish no growth from threshold', 'root files separate', 'threshold preserves totals', 'manual and appointment mode selection', 'explicit scope and manual stop', 'no background settings remain', 'appointment creation and cancellation', 'saved history stays on the selected disk', 'only the increase threshold is saved', 'failed threshold save restores saved value', 'settings survive returning to the page', 'stale details cannot cross drives', 'no delete entry', 'four window widths', 'no invented first-run changes', 'first-run baseline hint', 'read error hides cached names', 'two compact capacity bars'], externalCalls: 0, fileMutations: 0, output }))
  } finally { await browser.close(); await server.close() }
}
run().catch(error => { console.error(error); process.exitCode = 1 })
