const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { createServer } = require('vite')
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'C:/Users/qsrgu/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright')

async function run() {
  const output = await fs.mkdtemp(path.join(os.tmpdir(), 'trashvoid-cleanup-completeness-'))
  const server = await createServer({ cacheDir: path.join(output, 'vite-cache'), server: { host: '127.0.0.1', port: 0, watch: null }, plugins: [{
    name: 'cleanup-completeness-fixture', configureServer(server) {
      server.middlewares.use('/__cleanup-completeness', async (req, res) => {
        const html = `<html><head><meta charset="utf-8"></head><body><div id="fixture"></div><script type="module">
          import {createApp,h,ref} from 'vue';import ElementPlus from 'element-plus';import 'element-plus/dist/index.css';import '/src/styles.css';
          import CleanupView from '/src/views/CleanupView.vue';import ResultView from '/src/views/ResultView.vue';
          createApp({setup(){const result=ref(null);return()=>result.value?h(ResultView,{...result.value,onRecycle:()=>window.fixture.recycle++}):h(CleanupView,{groups:window.fixture.groups,scanToken:'fixture',scanStats:[{tooNewFiles:3,excludedByPattern:2,matchedFiles:2501,softwareRunning:true,servicesRunning:true,ruleCompatibilityStatus:'unknown'}],scanTruncations:[{id:'cache',ruleRoot:'C:/Fixture',ruleLabel:'测试缓存',reason:'unreadable',unreadableCount:1}],onDone:value=>result.value=value});}}).use(ElementPlus).mount('#fixture');
        </script></body></html>`
        res.setHeader('Content-Type', 'text/html; charset=utf-8')
        res.end(await server.transformIndexHtml('/__cleanup-completeness', html))
      })
    }
  }] })
  await server.listen()
  const browser = await chromium.launch({ channel: 'msedge', headless: true })
  try {
    const page = await browser.newPage({ viewport: { width: 1180, height: 850 } })
    const errors = []; page.on('pageerror', error => errors.push(error.message))
    await page.addInitScript(() => {
      const items = Array.from({ length: 2501 }, (_, i) => ({ id: String(i), name: `cache-${i}.tmp`, path: `C:/Fixture/cache-${i}.tmp`, bytes: 10, risk: 'safe', ruleId: 'fixture.cache', ruleLabel: '测试缓存' }))
      window.fixture = { groups: [{ key: 'safe', items }], calls: [], recycle: 0 }
      window.trashVoidAPI = {
        onCleanupProgress: () => () => {}, listCleanupExclusions: async () => [], aiSettings: async () => ({ enabled: false }),
        cleanup: async (token, ids) => {
          window.fixture.calls.push({ token, ids })
          return { count: ids.length, bytes: ids.length * 10, diskSpaceChange: { status: 'measured', drives: [{ drive: 'C:', changeBytes: 0 }] }, results: items.filter(item => ids.includes(item.id)).map(item => ({ ...item, status: 'trashed', count: 1 })) }
        }
      }
    })
    await page.goto(`http://127.0.0.1:${server.httpServer.address().port}/__cleanup-completeness`)
    await page.locator('.cleanup-bar').getByText(/2501 个文件/).waitFor()
    await page.locator('.cleanup-summary summary').click()
    await page.getByText(/3 个文件还没达到保留期限/).waitFor()
    await page.getByText(/2 个文件不符合/).waitFor()
    await page.getByText('部分缓存所属软件仍在运行，关闭后才能清理', { exact: true }).waitFor()
    await page.getByText('Windows 更新相关服务仍在运行或状态未确认，对应内容暂不清理', { exact: true }).waitFor()
    await page.getByText('部分软件版本没有通过当前规则的核对，对应内容不作为低风险自动清理', { exact: true }).waitFor()
    await page.locator('.plan-toggle').click()
    assert.equal(await page.locator('.cleanup-item').count(), 40)
    await page.locator('.cleanup-pagination .btn-next').click()
    await page.getByText('cache-40.tmp', { exact: true }).waitFor()
    await page.getByRole('button', { name: '调整项目', exact: true }).click()
    const dialog = page.getByRole('dialog', { name: '调整本次清理', exact: true })
    await dialog.locator('summary').first().click()
    assert.equal(await dialog.locator('.choice-file').count(), 40)
    await dialog.locator('.cleanup-pagination .btn-next').click()
    await dialog.getByText('cache-40.tmp', { exact: true }).waitFor()
    await dialog.getByRole('button', { name: '完成调整', exact: true }).click()
    for (const width of [1180, 680, 390]) {
      await page.setViewportSize({ width, height: 850 })
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 2), `cleanup overflow at ${width}`)
    }
    await page.getByRole('button', { name: '确认清理', exact: true }).click()
    await page.locator('.result-body').waitFor()
    await page.getByRole('region', { name: '磁盘可用空间变化' }).getByText(/没有变化/).waitFor()
    assert.equal(await page.evaluate(() => window.fixture.calls[0].ids.length), 2501)
    assert.equal(await page.locator('.result-item').count(), 50)
    await page.locator('.el-pagination .btn-next').click()
    await page.getByText('cache-50.tmp', { exact: true }).waitFor()
    await page.getByRole('button', { name: '查看回收站占用', exact: true }).click()
    assert.equal(await page.evaluate(() => window.fixture.recycle), 1)
    assert.deepEqual(errors, [])
    console.log(JSON.stringify({ passed: true, checks: ['2501 selected IDs survive both pagers', '40 cleanup and 50 result rows', '390px cleanup fits', 'recycle navigation event'], output }))
  } finally { await browser.close(); await server.close() }
}
run().catch(error => { console.error(error); process.exitCode = 1 })
