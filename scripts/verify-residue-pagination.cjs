const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { createServer } = require('vite')
const { fileAction } = require('./fixtures/file-menu.cjs')
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'C:/Users/qsrgu/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright')

async function run() {
  const output = await fs.mkdtemp(path.join(os.tmpdir(), 'trashvoid-residue-pagination-'))
  const server = await createServer({ cacheDir: path.join(output, 'vite-cache'), server: { host: '127.0.0.1', port: 0, watch: null }, plugins: [{
    name: 'residue-pagination-fixture', configureServer(server) {
      server.middlewares.use('/__residue-pagination', async (req, res) => {
        const html = `<html><head><meta charset="utf-8"></head><body><div id="fixture"></div><script type="module">
        import {createApp,h,ref} from 'vue';import ElementPlus from 'element-plus';import 'element-plus/dist/index.css';import '/src/styles.css';import Panel from '/src/components/UninstallResiduePanel.vue';
        createApp({setup(){const token=ref('fixture');window.fixture.reset=()=>token.value='fixture-new';return()=>h(Panel,{preview:{token:token.value,items:window.fixture.items,warnings:[]}});}}).use(ElementPlus).mount('#fixture');
        </script></body></html>`
        res.setHeader('Content-Type', 'text/html; charset=utf-8')
        res.end(await server.transformIndexHtml('/__residue-pagination', html))
      })
    }
  }] })
  await server.listen()
  const browser = await chromium.launch({ channel: 'msedge', headless: true })
  try {
    const page = await browser.newPage({ viewport: { width: 1180, height: 850 } })
    const errors = []; page.on('pageerror', error => errors.push(error.message))
    await page.addInitScript(() => {
      window.fixture = { calls: [], items: Array.from({ length: 350 }, (_, i) => ({ id: String(i), name: `module-${i}.dll`, target: `C:/Fixture/module-${i}.dll`, kind: 'file', bytes: 1024, selectable: i !== 349, reason: i === 349 ? '用户设置，保留。' : '已核对的旧程序文件。' })) }
      window.trashVoidAPI = { cleanUninstallResidue: async (token, ids) => {
        window.fixture.calls.push({ token, ids })
        return { cleaned: ids.length, skipped: 0, results: [], backupId: 'fixture-backup' }
      } }
    })
    await page.goto(`http://127.0.0.1:${server.httpServer.address().port}/__residue-pagination`)
    await page.getByText(/共 350 项 · 349 项可选/).waitFor()
    assert.equal(await page.locator('.residue-table .residue-row').count(), 50)
    await page.locator('.residue-row').filter({ has: page.getByText('module-0.dll', { exact: true }) }).locator('.el-checkbox').click()
    await page.locator('.el-pagination .btn-next').click()
    await page.locator('.residue-row').filter({ has: page.getByText('module-50.dll', { exact: true }) }).locator('.el-checkbox').click()
    await page.locator('.el-pager li.number').filter({ hasText: /^7$/ }).click()
    await page.locator('.residue-row').filter({ has: page.getByText('module-300.dll', { exact: true }) }).locator('.el-checkbox').click()
    assert.equal(await page.getByRole('checkbox', { name: '选择 module-349.dll', exact: true }).isDisabled(), true)
    const operation = page.locator('.residue-actions')
    await operation.getByRole('button', { name: '清理所选（3）', exact: true }).click()
    const confirm = page.getByRole('dialog', { name: '确认清理所选残留', exact: true })
    for (const name of ['module-0.dll', 'module-50.dll', 'module-300.dll']) assert.match(await confirm.innerText(), new RegExp(name))
    await confirm.getByRole('button', { name: '取消', exact: true }).click()
    assert.equal(await page.evaluate(() => window.fixture.calls.length), 0)
    await operation.getByRole('button', { name: '清理所选（3）', exact: true }).click()
    await confirm.getByRole('button', { name: '确认清理', exact: true }).click()
    await page.getByText('已处理 3 项，0 项未处理。', { exact: true }).waitFor()
    assert.deepEqual(await page.evaluate(() => window.fixture.calls), [{ token: 'fixture', ids: ['0', '50', '300'] }])
    await page.evaluate(() => window.fixture.reset())
    await page.getByText('module-0.dll', { exact: true }).waitFor()
    assert.equal(await page.getByRole('checkbox', { name: '选择 module-0.dll', exact: true }).isChecked(), false)
    for (const width of [1180, 680, 390]) {
      await page.setViewportSize({ width, height: 850 })
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 2), `page overflow at ${width}`)
    }
    assert.deepEqual(errors, [])
    console.log(JSON.stringify({ passed: true, checks: ['350 residues remain available', '50 rendered rows', 'cross-page selection and confirmation', 'protected row disabled', 'new preview resets page and selection', '390px page fits'], output }))
  } finally { await browser.close(); await server.close() }
}
run().catch(error => { console.error(error); process.exitCode = 1 })
