const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { createServer } = require('vite')
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'C:/Users/qsrgu/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright')

async function run() {
  const output = await fs.mkdtemp(path.join(os.tmpdir(), 'trashvoid-cleanup-gaps-'))
  const server = await createServer({ cacheDir: path.join(output, 'vite-cache'), server: { host: '127.0.0.1', port: 0, watch: null }, plugins: [{
    name: 'cleanup-gap-fixture', configureServer(server) {
      server.middlewares.use('/__cleanup-gaps', async (req, res) => {
        const html = `<html><head><meta charset="utf-8"></head><body><div id="fixture"></div><script type="module">
        import {createApp,h,ref} from 'vue';import ElementPlus from 'element-plus';import 'element-plus/dist/index.css';import '/src/styles.css';
        import SpaceView from '/src/views/SpaceView.vue';import AdvancedView from '/src/views/AdvancedView.vue';import ResultView from '/src/views/ResultView.vue';
        createApp({setup(){const mode=ref('space');window.fixture.mode=value=>mode.value=value;return()=>mode.value==='space'?h(SpaceView,{drive:'D:'}):mode.value==='recycle'?h(AdvancedView,{initialFeature:'recycle',drive:'C:'}):h(ResultView,{count:1,freedBytes:1048576,results:[],diskSpaceChange:window.fixture.spaceChange});}}).use(ElementPlus).mount('#fixture');
        </script></body></html>`
        res.setHeader('Content-Type', 'text/html; charset=utf-8')
        res.end(await server.transformIndexHtml('/__cleanup-gaps', html))
      })
    }
  }] })
  await server.listen()
  const browser = await chromium.launch({ channel: 'msedge', headless: true })
  try {
    const page = await browser.newPage({ viewport: { width: 1180, height: 850 } })
    const errors = []; page.on('pageerror', error => errors.push(error.message))
    await page.addInitScript(() => {
      const spaceChange = { status: 'partial', drives: [{ drive: 'C:', changeBytes: 0 }, { drive: 'D:', changeBytes: -1048576 }, { drive: 'E:', changeBytes: 2097152 }, { drive: 'F:', changeBytes: null }] }
      window.fixture = { spaceChange, opened: 0, deleted: 0, failOpen: false }
      window.trashVoidAPI = {
        openWindowsStorageSettings: async (...args) => {
          if (args.length) throw Error('No paths or URLs may be forwarded')
          window.fixture.opened++
          return { opened: !window.fixture.failOpen }
        },
        getRecycleBinInfo: async () => ({ token: 'fixture-only', count: 1, bytes: 1048576, eligibleCount: 1, eligibleBytes: 1048576 }),
        emptyRecycleBin: async () => { window.fixture.deleted++; return { count: 1, bytes: 1048576, failed: 0, diskSpaceChange: spaceChange } }
      }
    })
    await page.goto(`http://127.0.0.1:${server.httpServer.address().port}/__cleanup-gaps`)
    await page.locator('.system-cleanup-entry summary').click()
    assert.match(await page.locator('.system-cleanup-entry').innerText(), /TV 不直接删除/)
    assert.match(await page.locator('.system-cleanup-entry').innerText(), /不要误选.*下载/)
    await page.getByRole('button', { name: '打开 Windows 存储设置', exact: true }).click()
    assert.equal(await page.evaluate(() => window.fixture.opened), 1)
    assert.equal(await page.evaluate(() => window.fixture.deleted), 0)
    await page.evaluate(() => { window.fixture.failOpen = true })
    await page.getByRole('button', { name: '打开 Windows 存储设置', exact: true }).click()
    await page.getByText('未能打开，请手动进入“设置 → 系统 → 存储”。', { exact: true }).waitFor()
    for (const width of [1180, 680, 390]) {
      await page.setViewportSize({ width, height: 850 })
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 2))
    }
    await page.evaluate(() => window.fixture.mode('result'))
    const measurement = page.getByRole('region', { name: '磁盘可用空间变化' })
    await measurement.waitFor()
    const text = await measurement.innerText()
    assert.match(text, /C:.*没有变化/s); assert.match(text, /D:.*减少 1.0 MB/s)
    assert.match(text, /E:.*增加 2.0 MB/s); assert.match(text, /F:.*未能读取/s)
    assert.match(text, /不等于 TV 单独释放/)
    await page.setViewportSize({ width: 1180, height: 850 })
    await page.screenshot({ path: path.join(output, 'disk-change-result.png'), fullPage: true })
    await page.evaluate(() => window.fixture.mode('recycle'))
    await page.getByRole('button', { name: '永久删除旧项目', exact: true }).click()
    await page.getByRole('button', { name: '返回检查', exact: true }).click()
    assert.equal(await page.evaluate(() => window.fixture.deleted), 0)
    await page.getByRole('button', { name: '永久删除旧项目', exact: true }).click()
    await page.getByRole('button', { name: '确认永久删除', exact: true }).click()
    await measurement.waitFor()
    assert.equal(await page.evaluate(() => window.fixture.deleted), 1)
    assert.match(await measurement.innerText(), /没有变化/)
    assert.deepEqual(errors, [])
    console.log(JSON.stringify({ passed: true, checks: ['system-cleanup entry with manual selection warnings', 'fixed settings API and failure feedback', '390px layout', 'positive, zero, negative and unavailable disk readings', 'recycle confirmation and measurement'], output }))
  } finally { await browser.close(); await server.close() }
}
run().catch(error => { console.error(error); process.exitCode = 1 })
