const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { createServer } = require('vite')
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'C:/Users/qsrgu/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright')
async function run() {
  const output = await fs.mkdtemp(path.join(os.tmpdir(), 'tv-record-ui-'))
  const server = await createServer({ cacheDir: path.join(output, 'vite-cache'), server: { host: '127.0.0.1', port: 0, watch: null }, plugins: [{
    name: 'record-maintenance-fixture', configureServer(server) {
      server.middlewares.use('/__record-maintenance', async (_req, res) => {
        const html = `<html><head><meta charset="utf-8"></head><body><div id="fixture"></div><script type="module">
        import {createApp,h} from 'vue';import ElementPlus from 'element-plus';import 'element-plus/dist/index.css';import '/src/styles.css';
        import Settings from '/src/components/ScanRecordSettings.vue';createApp({render:()=>h(Settings)}).use(ElementPlus).mount('#fixture');
        </script></body></html>`
        res.setHeader('Content-Type', 'text/html'); res.end(await server.transformIndexHtml('/__record-maintenance', html))
      })
    }
  }] })
  let browser
  try {
    await server.listen(); browser = await chromium.launch({ channel: 'msedge', headless: true })
    const page = await browser.newPage({ viewport: { width: 720, height: 850 } })
    page.setDefaultTimeout(15000); page.setDefaultNavigationTimeout(45000)
    const errors = []; page.on('pageerror', error => errors.push(error.message))
    await page.addInitScript(() => {
      window.fixture = { calls: 0, clears: 0, all: false, busy: false }
      window.trashVoidAPI = {
        scanRecordInfo: async () => ({ bytes: 100, recordBytes: window.fixture.all ? 0 : 1024, busy: window.fixture.busy,
          recordGroups: [{ label: '旧全盘索引', bytes: 1024, expiredBytes: window.fixture.calls ? 0 : 1024 }], recordWarnings: ['unknown record'] }),
        maintainRecords: async () => { window.fixture.calls++; return { recycledCount: 1, recycledBytes: 1024, warnings: ['record in use'] } },
        clearScanRecords: async all => { window.fixture.clears++; window.fixture.all = all === true }
      }
    })
    await page.goto('http://127.0.0.1:' + server.httpServer.address().port + '/__record-maintenance', { waitUntil: 'domcontentloaded' })
    await page.getByText(/已确认占用/).waitFor()
    assert.match(await page.locator('.scan-record-settings').innerText(), /已确认占用/)
    await page.getByRole('button', { name: '整理记录', exact: true }).click()
    await page.getByRole('dialog').getByRole('button', { name: '取消', exact: true }).click()
    assert.equal(await page.evaluate(() => window.fixture.calls), 0)
    await page.getByRole('button', { name: '整理记录', exact: true }).click()
    const dialog = page.getByRole('dialog')
    assert.match(await dialog.innerText(), /卸载恢复记录、忽略项和设置会保留/)
    await dialog.getByRole('button', { name: '开始整理', exact: true }).click()
    await page.getByText(/已移入回收站 1 组记录/).waitFor()
    assert.equal(await page.evaluate(() => window.fixture.calls), 1)
    assert.equal(await page.evaluate(() => window.fixture.clears), 1)
    assert.match(await page.locator('.scan-record-settings').innerText(), /未能整理，已保留/)
    await dialog.waitFor({ state: 'hidden' })
    const deleteAll = page.getByRole('button', { name: '全部删除', exact: true })
    await deleteAll.click()
    await dialog.getByRole('button', { name: '取消', exact: true }).click()
    assert.equal(await page.evaluate(() => window.fixture.clears), 1)
    await dialog.waitFor({ state: 'hidden' })
    await deleteAll.click()
    await dialog.getByRole('button', { name: '全部删除', exact: true }).click()
    await page.getByText('已确认占用 0 B').waitFor()
    assert.deepEqual(await page.evaluate(() => [window.fixture.calls, window.fixture.clears, window.fixture.all]), [1, 2, true])
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 2), false)
    await page.screenshot({ path: path.join(output, 'record-maintenance.png'), fullPage: true })
    assert.deepEqual(errors, [])
    console.log(JSON.stringify({ passed: true, output, checks: ['classified record usage', 'explicit protection boundaries', 'cancel sends no request', 'recycle confirmation', 'honest failures and no free-space claim', 'explicit full clear refreshes usage', 'narrow layout'] }))
  } finally { await browser?.close(); await server.close() }
}
run().catch(error => { console.error(error); process.exitCode = 1 })
