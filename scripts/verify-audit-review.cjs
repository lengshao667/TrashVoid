const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { createServer } = require('vite')
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'C:/Users/qsrgu/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright')

async function run() {
  const output = await fs.mkdtemp(path.join(os.tmpdir(), 'tv-audit-ui-'))
  const server = await createServer({ cacheDir: path.join(output, 'vite-cache'), server: { host: '127.0.0.1', port: 0, watch: null }, plugins: [{
    name: 'audit-review-fixture', configureServer(server) {
      server.middlewares.use('/__audit-review', async (_req, res) => {
        const html = `<html><head><meta charset="utf-8"></head><body><div id="fixture"></div><script type="module">
        import {createApp,h,ref} from 'vue';import ElementPlus from 'element-plus';import 'element-plus/dist/index.css';import '/src/styles.css';
        import Dashboard from '/src/views/DashboardView.vue';
        const scan = ref(null);
        createApp({render:()=>h(Dashboard,{drives:[{letter:'C:'}],drive:'C:',groups:[],scanReady:!!scan.value,
          indexedCleanup:scan.value?.indexedCleanup,onScanDone:value=>{scan.value=value;window.fixture.scanReady=true}})}).use(ElementPlus).mount('#fixture');
        </script></body></html>`
        res.setHeader('Content-Type', 'text/html'); res.end(await server.transformIndexHtml('/__audit-review', html))
      })
    }
  }] })
  let browser
  try {
    await server.listen(); browser = await chromium.launch({ channel: 'msedge', headless: true })
    const page = await browser.newPage({ viewport: { width: 1180, height: 850 } })
    const errors = []; page.on('pageerror', error => errors.push(error.message)); page.setDefaultTimeout(15000); page.setDefaultNavigationTimeout(45000)
    const init = () => {
      const snapshot = (token, bytes) => ({ version: 2, drive: 'C:', token, scannedAt: new Date().toISOString(),
        groups: [{ key: 'safe', items: [{ id: 'audit-safe', name: '已审查缓存', path: 'C:/cache', bytes, fileCount: 2 }] }] })
      window.fixture = { scans: 0, manualScans: 0, calls: [], saved: snapshot('saved', 3 * 1024 * 1024), snapshot, changed: null, cleaned: false }
      window.trashVoidAPI = {
        lastQuickAudit: async () => window.fixture.saved,
        scanDrive: async () => {
          window.fixture.manualScans++
          return { indexedCleanup: { token: 'empty-fresh-list', summary: { groups: [] } } }
        },
        runQuickAudit: async () => {
          window.fixture.scans++
          const result = snapshot('refreshed', (window.fixture.cleaned ? 2 : 3) * 1024 * 1024)
          if (window.fixture.cleaned) result.groups[0].items[0].name = '重新审查后剩余缓存'
          return window.fixture.saved = result
        },
        onAuditChanged: callback => { window.fixture.changed = callback; return () => {} },
        onFilesChanged: () => () => {}, listCleanupExclusions: async () => [],
        auditCleanup: async (ids, mode, token) => {
          window.fixture.calls.push({ ids, mode, token })
          window.fixture.cleaned = true
          window.fixture.saved = { ...window.fixture.saved, stale: true }
          return { count: 2, bytes: 3 * 1024 * 1024, failed: 0, skipped: [], errors: [] }
        }
      }
    }
    await page.addInitScript(init)
    await page.goto('http://127.0.0.1:' + server.httpServer.address().port + '/__audit-review')
    await page.getByText('已审查缓存', { exact: true }).waitFor()
    assert.equal(await page.evaluate(() => window.fixture.scans), 0, 'opening uses the prepared review')
    assert.match(await page.locator('.daily-summary').innerText(), /可清理 3\.0 MB/)
    await page.evaluate(() => { const value = window.fixture.snapshot('background', 10 * 1024 * 1024); window.fixture.saved = value; window.fixture.changed(value) })
    await page.waitForFunction(() => document.querySelector('.daily-summary').textContent.includes('10.0 MB'))
    assert.equal(await page.evaluate(() => window.fixture.scans), 0, 'saved updates need no manual scan')
    await page.getByRole('button', { name: '重新审查', exact: true }).click()
    await page.waitForFunction(() => document.querySelector('.daily-summary').textContent.includes('3.0 MB'))
    assert.equal(await page.evaluate(() => window.fixture.scans), 1, 'refresh replaces rather than accumulates results')
    await page.locator('.primary-clean').click()
    await page.getByRole('dialog', { name: '确认清理', exact: true }).waitFor()
    await page.evaluate(() => { const value = window.fixture.snapshot('latest', 3 * 1024 * 1024); window.fixture.saved = value; window.fixture.changed(value) })
    await page.getByRole('dialog', { name: '确认清理', exact: true }).waitFor({ state: 'hidden' })
    assert.equal(await page.evaluate(() => window.fixture.calls.length), 0, 'an updated confirmation cannot delete an old selection')
    await page.locator('.primary-clean').click()
    await page.getByRole('dialog').getByRole('button', { name: '确认清理', exact: true }).click()
    await page.locator('.daily-note').filter({ hasText: '已放入回收站' }).waitFor()
    await page.getByRole('dialog', { name: '确认清理', exact: true }).waitFor({ state: 'hidden' })
    assert.deepEqual(await page.evaluate(() => window.fixture.calls), [{ ids: ['audit-safe'], mode: 'recycle', token: 'latest' }])
    assert.equal(await page.locator('.primary-clean').isDisabled(), true, 'a stale post-cleanup snapshot is not actionable')
    assert.equal(await page.getByText('已审查缓存', { exact: true }).count(), 0, 'discard the old row after cleanup')
    await page.getByRole('button', { name: '重新审查', exact: true }).click()
    await page.getByText('重新审查后剩余缓存', { exact: true }).waitFor()
    assert.match(await page.locator('.daily-summary').innerText(), /可清理 2\.0 MB/)
    assert.equal(await page.getByText('已审查缓存', { exact: true }).count(), 0)
    await page.setViewportSize({ width: 720, height: 850 })
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 2), false)
    await page.screenshot({ path: path.join(output, 'audit-review.png'), fullPage: true })
    const desktop = await browser.newPage({ userAgent: 'TrashVoid Electron/44.9.1', viewport: { width: 1180, height: 850 } })
    await desktop.addInitScript(init)
    await desktop.goto('http://127.0.0.1:' + server.httpServer.address().port + '/__audit-review')
    await desktop.getByText('已审查缓存', { exact: true }).waitFor()
    await desktop.getByRole('button', { name: '重新审查', exact: true }).click()
    await desktop.waitForFunction(() => window.fixture.scanReady)
    assert.equal(await desktop.evaluate(() => window.fixture.manualScans), 1)
    assert.equal(await desktop.evaluate(() => window.fixture.scans), 0)
    await desktop.evaluate(() => window.fixture.changed(window.fixture.snapshot('background', 10 * 1024 * 1024)))
    assert.equal(await desktop.getByText('已审查缓存', { exact: true }).count(), 0, 'a background preview cannot replace a fresh empty desktop scan')
    assert.ok(await desktop.locator('.primary-clean').isDisabled())
    assert.deepEqual(errors, [])
    console.log(JSON.stringify({ passed: true, output, checks: ['saved results load immediately', 'background results update automatically',
      'refresh replaces totals', 'updated confirmations close safely', 'cleanup carries the reviewed token', 'stale results disable cleanup', 'narrow layout'] }))
  } finally { await browser?.close(); await server.close() }
}
run().catch(error => { console.error(error); process.exitCode = 1 })
