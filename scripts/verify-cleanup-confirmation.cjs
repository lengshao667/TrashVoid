// The daily page cleans in place: no separate 清理清单 dialog and no result
// page. This verifies the two delete modes, the exact plan handed to the
// backend, the expired guard, skipped-system-file messaging and the Windows
// settings entry that only appears after such a skip.
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { createServer } = require('vite')
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'C:/Users/qsrgu/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright')

async function run() {
  const output = await fs.mkdtemp(path.join(os.tmpdir(), 'trashvoid-cleanup-confirmation-'))
  const server = await createServer({ cacheDir: path.join(output, 'vite-cache'), server: { host: '127.0.0.1', port: 0, watch: null }, plugins: [{
    name: 'cleanup-confirmation-fixture', configureServer(server) {
      server.middlewares.use('/__cleanup-confirmation', async (req, res) => {
        const html = `<html><head><meta charset="utf-8"></head><body><div id="fixture"></div><script type="module">
        import {createApp,h} from 'vue';import ElementPlus from 'element-plus';import 'element-plus/dist/index.css';import '/src/styles.css';
        import Dashboard from '/src/views/DashboardView.vue';
        createApp({render:()=>h(Dashboard,{drives:window.fixture.drives,drive:'C:',groups:[],scanReady:true,scanToken:'scan-token',indexedCleanup:window.fixture.indexedCleanup,onScanInvalid:()=>{window.fixture.scanInvalid++},onQuickCleanupDone:value=>{window.fixture.done.push(value)}})}).use(ElementPlus).mount('#fixture');
        </script></body></html>`
        res.setHeader('Content-Type', 'text/html; charset=utf-8')
        res.end(await server.transformIndexHtml('/__cleanup-confirmation', html))
      })
    }
  }] })
  await server.listen()
  const browser = await chromium.launch({ channel: 'msedge', headless: true })
  try {
    const page = await browser.newPage({ viewport: { width: 1180, height: 850 } })
    page.setDefaultTimeout(12000)
    page.setDefaultNavigationTimeout(45000)
    const errors = []; page.on('pageerror', error => errors.push(error.message))
    await page.addInitScript(() => {
      const groups = [
        { key: 'safe:0', risk: 'safe', label: '浏览器网页缓存', count: 1, bytes: 10, selectedCount: 1, selectedBytes: 10 },
        { key: 'safe:1', risk: 'safe', label: 'Windows 更新下载缓存', count: 1, bytes: 20, selectedCount: 1, selectedBytes: 20 },
        { key: 'caution:0', risk: 'caution', label: '显卡着色器缓存', count: 1, bytes: 40, selectedCount: 0, selectedBytes: 0 }
      ]
      window.fixture = {
        drives: [{ letter: 'C:', usedGb: 196.3, totalGb: 200, usedBytes: 196.3 * 1024 ** 3, freeBytes: 3.7 * 1024 ** 3 }],
        indexedCleanup: { token: 'cleanup-token', summary: { groups, total: 3, bytes: 70, cautionCount: 1 } },
        calls: [], done: [], scanInvalid: 0, opened: 0, cancelled: 0, mode: 'normal', finish: null, progress: null
      }
      window.trashVoidAPI = {
        aiSettings: async () => ({ enabled: false }),
        onAiSettingsChanged: () => () => {},
        onFilesChanged: () => () => {},
        openStorageSettings: async (...args) => { if (args.length) throw Error('no arguments expected'); window.fixture.opened++; return { opened: true } },
        onCleanupProgress: callback => { window.fixture.progress = callback; return () => { window.fixture.progress = null } },
        listCleanupExclusions: async () => [],
        cancelDailyCleanup: async () => { window.fixture.cancelled++; return !!window.fixture.finish },
        cleanupIndexed: async (token, plan, allowCaution, deleteMode) => {
          window.fixture.calls.push({ token, plan, allowCaution, deleteMode })
          if (window.fixture.mode === 'expired') return { status: 'expired' }
          if (window.fixture.mode === 'skipped') {
            return { count: 2, bytes: 30, failed: 2, results: [], deleteMode, skipped: [{ path: 'C:/Locked/admin-only.tmp', reason: '当前账户没有足够的权限，已跳过。' }] }
          }
          if (window.fixture.mode === 'skipped-only') {
            return { count: 0, bytes: 0, failed: 0, results: [], deleteMode, skipped: [{ path: 'C:/Windows/System32/driver.sys', reason: '系统组件占用，已跳过。' }] }
          }
          return await new Promise(resolve => { window.fixture.finish = value => { window.fixture.finish = null; resolve(value) } })
        }
      }
    })
    await page.goto('http://127.0.0.1:' + server.httpServer.address().port + '/__cleanup-confirmation')
    await page.locator('.daily-summary').waitFor()

    assert.equal(await page.getByRole('button', { name: '清理清单', exact: true }).count(), 0, 'the daily page has no cleanup-list entry')
    assert.equal(await page.getByText('查看清理结果', { exact: true }).count(), 0, 'the daily page no longer links to a result page')
    assert.equal(await page.locator('.result-page').count(), 0, 'there is no result page any more')
    assert.match(await page.locator('.daily-summary').innerText(), /找到 3 项/)
    assert.match(await page.locator('.daily-summary').innerText(), /可清理 70 B/)

    const primary = page.locator('.daily-group[aria-labelledby="daily-primary-title"]')
    const optional = page.locator('.daily-group[aria-labelledby="daily-optional-title"]')
    assert.equal(await primary.locator('.daily-row').count(), 2, 'both safe rules are listed on the home page')
    assert.equal(await optional.locator('.daily-row').count(), 1, 'the caution rule is listed on the home page')
    assert.equal(await primary.locator('.daily-check').nth(0).isChecked(), true)
    assert.equal(await primary.locator('.daily-check').nth(1).isChecked(), true)
    assert.equal(await optional.locator('.daily-check').isChecked(), false)
    assert.match(await page.locator('.daily-bar').innerText(), /已选 2 个文件/)
    assert.match(await page.locator('.daily-bar').innerText(), /共 30 B/)
    assert.equal(await page.locator('.windows-cleanup-action').count(), 0, 'the Windows entry starts hidden')
    assert.equal(await page.locator('.cleanup-elevation').count(), 0, 'the home page offers no admin-permission choice')
    assert.equal(await page.getByText('遇到需要管理员权限的项目：', { exact: true }).count(), 0)
    assert.equal(await page.getByText('允许用管理员权限处理（本次最多询问一次）', { exact: true }).count(), 0)

    await page.getByRole('button', { name: '全选', exact: true }).click()
    assert.match(await page.locator('.daily-bar').innerText(), /已选 3 个文件.*共 70 B/)
    assert.equal(await optional.locator('.daily-check').isChecked(), true)
    assert.equal(await page.evaluate(() => window.fixture.calls.length), 0)
    await page.getByRole('button', { name: '取消全选', exact: true }).click()
    assert.match(await page.locator('.daily-bar').innerText(), /已选 0 个文件/)
    assert.equal(await page.locator('.primary-clean').isDisabled(), true)
    await primary.locator('.daily-check').nth(0).check()
    await primary.locator('.daily-check').nth(1).check()

    // Cancel keeps the plan untouched.
    await page.locator('.primary-clean').click()
    let dialog = page.getByRole('dialog', { name: '确认清理', exact: true })
    await dialog.waitFor()
    assert.equal(await dialog.getByRole('radio').count(), 2, 'the confirm sheet still offers both delete modes')
    assert.equal(await dialog.getByRole('radio').nth(0).isChecked(), true, '放进回收站 is the default')
    assert.match(await dialog.innerText(), /放进回收站/)
    assert.match(await dialog.innerText(), /直接删除/)
    await dialog.getByRole('button', { name: '取消', exact: true }).click()
    assert.equal(await page.evaluate(() => window.fixture.calls.length), 0)

    // Recycle run: progress, exact group plan, and the home summary.
    await page.locator('.primary-clean').click()
    dialog = page.getByRole('dialog', { name: '确认清理', exact: true })
    await dialog.getByRole('button', { name: '确认清理', exact: true }).click()
    await page.waitForFunction(() => typeof window.fixture.finish === 'function')
    await page.evaluate(() => window.fixture.progress?.({ completed: 1, total: 2, name: 'a.tmp' }))
    assert.match(await page.locator('.daily-progress-text').innerText(), /正在清理\s*1\s*\/\s*2\s*个文件/)
    const measureBar = () => page.locator('.daily-bar').evaluate(bar => [
      bar, ...bar.querySelectorAll('.daily-progress-track, .daily-bar-actions button')
    ].map(element => {
      const { x, y, width, height } = element.getBoundingClientRect()
      return { x, y, width, height }
    }))
    const longName = 'element-plus_' + 'very-long-component-name_'.repeat(20) + 'style.css'
    for (const width of [1180, 980, 390]) {
      await page.setViewportSize({ width, height: 850 })
      await page.evaluate(() => window.fixture.progress?.({ completed: 1, total: 2, name: 'a.tmp' }))
      const name = page.locator('.daily-progress-name')
      await name.getByText('a.tmp', { exact: true }).waitFor()
      const before = await measureBar()
      await page.evaluate(value => window.fixture.progress?.({ completed: 1, total: 2, name: value }), longName)
      await page.waitForFunction(value => document.querySelector('.daily-progress-name')?.title === value, longName)
      assert.deepEqual(await measureBar(), before, 'a long name must not move the footer controls at ' + width + 'px')
      assert.ok(await name.evaluate(el => el.scrollWidth > el.clientWidth), 'the long name is truncated')
    }
    await page.setViewportSize({ width: 1180, height: 850 })
    await page.evaluate(() => window.fixture.finish({ count: 2, bytes: 30, failed: 0, results: [], deleteMode: 'recycle' }))
    await page.locator('.daily-note').filter({ hasText: '已放入回收站 30 B（2 项）' }).waitFor()
    let last = await page.evaluate(() => window.fixture.calls.at(-1))
    assert.equal(last.token, 'cleanup-token')
    assert.deepEqual(last.plan.groups, ['safe:0', 'safe:1'], 'only the checked safe groups are sent')
    assert.deepEqual(last.plan.included, [])
    assert.deepEqual(last.plan.excluded, [])
    assert.equal(last.allowCaution, false)
    assert.equal(last.deleteMode, 'recycle')
    assert.equal(await page.locator('.windows-cleanup-action').count(), 0, 'a run without skipped files keeps the entry hidden')

    // The selected caution row can be permanently deleted after explicit confirmation.
    await page.getByRole('tab', { name: /^可选（/ }).click()
    await optional.locator('.daily-check').click()
    assert.match(await page.locator('.daily-bar').innerText(), /已选 3 个文件/)
    await page.locator('.primary-clean').click()
    dialog = page.getByRole('dialog', { name: '确认清理', exact: true })
    assert.equal(await dialog.getByRole('radio').nth(0).isChecked(), true)
    await dialog.getByRole('radio').nth(1).check()
    assert.match(await dialog.innerText(), /拿不准用途的文件，建议先放进回收站/)
    await dialog.getByRole('button', { name: '永久删除', exact: true }).click()
    await page.waitForFunction(() => typeof window.fixture.finish === 'function')
    await page.evaluate(() => window.fixture.finish({ count: 3, bytes: 70, failed: 0, results: [], deleteMode: 'direct' }))
    await page.locator('.daily-note').filter({ hasText: '已永久删除 70 B（3 项）' }).waitFor()
    last = await page.evaluate(() => window.fixture.calls.at(-1))
    assert.deepEqual(last.plan.groups, ['safe:0', 'safe:1', 'caution:0'])
    assert.equal(last.allowCaution, true)
    assert.equal(last.deleteMode, 'direct')

    // A new confirmation defaults to recycle even after permanent deletion.
    await page.getByRole('tab', { name: /^可选（/ }).click()
    await optional.locator('.daily-check').click()
    await page.locator('.primary-clean').click()
    dialog = page.getByRole('dialog', { name: '确认清理', exact: true })
    assert.equal(await dialog.getByRole('radio').nth(0).isChecked(), true)
    await dialog.locator('label.mode-option').nth(1).click()
    const permanent = dialog.getByRole('button', { name: '永久删除', exact: true })
    await permanent.waitFor()
    await permanent.click()
    await page.waitForFunction(() => typeof window.fixture.finish === 'function')
    await page.evaluate(() => window.fixture.finish({ count: 2, bytes: 30, failed: 0, results: [], deleteMode: 'direct' }))
    await page.locator('.daily-note').filter({ hasText: '已永久删除 30 B（2 项）' }).waitFor()
    last = await page.evaluate(() => window.fixture.calls.at(-1))
    assert.equal(last.deleteMode, 'direct')
    assert.equal(last.allowCaution, false)

    // An expired scan stops the run and asks for a fresh review.
    await page.evaluate(() => { window.fixture.mode = 'expired' })
    await page.locator('.primary-clean').click()
    dialog = page.getByRole('dialog', { name: '确认清理', exact: true })
    await dialog.locator('label.mode-option').nth(0).click()
    await dialog.getByRole('button', { name: '确认清理', exact: true }).click()
    await page.getByText('这份扫描结果已经过期，请重新审查后再清理。', { exact: true }).waitFor()
    assert.equal(await page.evaluate(() => window.fixture.scanInvalid), 1)
    assert.equal(await page.evaluate(() => window.fixture.done.length), 3, 'no result is reported for an expired plan')

    // A skipped system file explains itself and reveals the Windows entry.
    await page.evaluate(() => { window.fixture.mode = 'skipped' })
    await page.locator('.primary-clean').click()
    dialog = page.getByRole('dialog', { name: '确认清理', exact: true })
    await dialog.locator('label.mode-option').nth(0).click()
    await dialog.getByRole('button', { name: '确认清理', exact: true }).click()
    const systemNote = page.locator('.system-cleanup-note')
    await systemNote.waitFor()
    assert.match(await systemNote.innerText(), /权限不足的文件可用 Windows 清理。/)
    assert.match(await page.locator('.daily-note').first().innerText(), /已放入回收站 30 B（2 项）/)
    assert.match(await page.locator('.daily-note').first().innerText(), /这次清理跳过了 3 个文件，这些文件仍占用空间。/)
    const windows = page.locator('.windows-cleanup-action')
    assert.equal(await windows.innerText(), '用 Windows 自带的清理处理')
    await page.setViewportSize({ width: 1180, height: 615 })
    const permissionVisible = await systemNote.evaluate(note => {
      const { top, bottom } = note.getBoundingClientRect()
      return top >= 0 && bottom <= innerHeight
    })
    assert.equal(permissionVisible, true, 'permission notice is fully visible without scrolling in a short window')
    await windows.click()
    assert.equal(await page.evaluate(() => window.fixture.opened), 1, 'the button opens the Windows storage settings')
    for (const width of [680, 390]) {
      await page.setViewportSize({ width, height: 850 })
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 2), `no horizontal overflow at ${width}px`)
    }
    await page.setViewportSize({ width: 1180, height: 850 })
    await page.screenshot({ path: path.join(output, 'cleanup-confirmation.png'), fullPage: false })

    // Skipped-only run still reports the reason and keeps the Windows entry.
    await page.evaluate(() => { window.fixture.mode = 'skipped-only' })
    await page.locator('.primary-clean').click()
    dialog = page.getByRole('dialog', { name: '确认清理', exact: true })
    await dialog.locator('label.mode-option').nth(0).click()
    await dialog.getByRole('button', { name: '确认清理', exact: true }).click()
    await page.locator('.daily-note').filter({ hasText: '这次清理跳过了 1 个文件，这些文件仍占用空间。' }).waitFor()
    assert.doesNotMatch(await page.locator('.daily-note').first().innerText(), /driver\.sys/)

    const toolbar = page.locator('.daily-list-toolbar')
    await toolbar.getByRole('button', { name: '管理忽略项', exact: true }).click()
    const ignoreDialog = page.getByRole('dialog', { name: '忽略清单', exact: true })
    await ignoreDialog.waitFor()
    await page.keyboard.press('Escape')
    await ignoreDialog.waitFor({ state: 'hidden' })
    assert.ok(await toolbar.locator('.refresh-action').isVisible())
    await page.evaluate(() => { window.fixture.mode = 'normal' })
    await page.locator('.primary-clean').click()
    dialog = page.getByRole('dialog', { name: '确认清理', exact: true })
    await dialog.getByRole('button', { name: '确认清理', exact: true }).click()
    await page.waitForFunction(() => typeof window.fixture.finish === 'function')
    const bar = page.locator('.daily-bar')
    assert.equal(await bar.getByRole('button', { name: '管理忽略项', exact: true }).count(), 0)
    await bar.getByRole('button', { name: '取消清理', exact: true }).click()
    assert.equal(await page.evaluate(() => window.fixture.cancelled), 1)
    assert.ok(await bar.getByRole('button', { name: '正在停止…', exact: true }).isDisabled())
    await page.evaluate(() => window.fixture.finish({ status: 'cancelled', count: 1, bytes: 10, failed: 0, results: [], deleteMode: 'recycle' }))
    await page.locator('.daily-note').filter({ hasText: '已停止清理。已放入回收站 10 B（1 项）' }).waitFor()

    assert.deepEqual(errors, [])
    console.log(JSON.stringify({ passed: true, checks: ['no cleanup-list entry and no result page', 'safe rows and caution row on the home page', 'both delete modes with recycle default', 'cancel sends nothing', 'progress and exact group plan', 'home summary after cleanup', 'confirmed caution items can be permanently deleted', 'permanent delete for safe items', 'expired plan is blocked', 'skipped system files are explained', 'Windows entry appears only after a skip and opens settings', 'no admin-permission choice', 'responsive layout'], output }))
  } finally { await browser.close(); await server.close() }
}
run().catch(error => { console.error(error); process.exitCode = 1 })
