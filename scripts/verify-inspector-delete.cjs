const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const path = require('node:path')
const os = require('node:os')
const { createServer } = require('vite')
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'C:/Users/qsrgu/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright')

async function run() {
  const output = await fs.mkdtemp(path.join(os.tmpdir(), 'tv-inspector-delete-'))
  const server = await createServer({ cacheDir: path.join(output, 'vite-cache'), server: { host: '127.0.0.1', port: 0, watch: null }, plugins: [{
    name: 'inspector-delete-fixture', configureServer(server) {
      server.middlewares.use('/__inspector-delete', async (_req, res) => {
        const html = `<html><head><meta charset="utf-8"></head><body><div id="fixture" style="max-width:480px;margin:24px"></div><script type="module">
import {createApp,h,ref} from 'vue';import ElementPlus from 'element-plus';import 'element-plus/dist/index.css';import '/src/styles.css';import FileInspector from '/src/components/FileInspector.vue';
const state=window.inspectorDeleteFixture={locations:[],inspectCalls:[],cancelled:[],stall:false,inspectionError:''};const disabled=ref(false),visible=ref(true);window.setInspectorDisabled=value=>disabled.value=value;window.setInspectorVisible=value=>visible.value=value;
window.trashVoidAPI={aiSettings:async()=>({enabled:false}),onAiSettingsChanged:()=>()=>{},onFolderSizeProgress:()=>()=>{},showItemInFolder:async target=>{state.locations.push(target);return true},
cancelInspection:async id=>{state.cancelled.push(id);return true},
inspectFile:async (target,requestId)=>{state.inspectCalls.push({target,requestId});if(state.stall)await new Promise(resolve=>state.finishInspection=resolve);if(state.inspectionError)throw Error(state.inspectionError);const protectedFile=target.includes('basebrd');return {id:protectedFile?'protected-id':'ordinary-id',name:protectedFile?'basebrd.dll':'discard.zip',path:target,kind:'file',bytes:59200,canDelete:!protectedFile,
what:protectedFile?'Windows 的程序组件。':'自己下载的压缩包。',impact:protectedFile?'此项目受保护，建议保留。':'确认不再需要后可以移入回收站。',actionReason:protectedFile?'Windows 程序组件受保护，不允许在这里删除。':''}}};
createApp({setup(){return()=>visible.value?h(FileInspector,{disabled:disabled.value}):null}}).use(ElementPlus).mount('#fixture');
</script></body></html>`
        res.setHeader('Content-Type', 'text/html; charset=utf-8')
        res.end(await server.transformIndexHtml('/__inspector-delete', html))
      })
    }
  }] })
  await server.listen()
  const browser = await chromium.launch({ channel: 'msedge', headless: true })
  try {
    const page = await browser.newPage({ viewport: { width: 820, height: 760 } }), errors = []
    page.setDefaultTimeout(12000); page.on('pageerror', error => errors.push(error.message))
    page.setDefaultNavigationTimeout(45000)
    await page.goto('http://127.0.0.1:' + server.httpServer.address().port + '/__inspector-delete')
    const actions = page.locator('.inspector-actions')
    async function analyze(target) {
      await page.getByRole('textbox', { name: '文件或文件夹完整路径' }).fill(target)
      await page.getByRole('button', { name: '看用途', exact: true }).click()
      await page.locator('.inspector-item-title strong').filter({ hasText: target.includes('basebrd') ? 'basebrd.dll' : 'discard.zip' }).waitFor()
    }
    const target = 'C:\\Users\\Tester\\Downloads\\discard.zip'
    await analyze(target)
    const locate = actions.getByRole('button', { name: '位置', exact: true })
    assert.equal(await actions.getByRole('button').count(), 1)
    assert.ok(await page.locator('.inspector-result').getByRole('region', { name: 'AI 助手识别', exact: true }).isVisible())
    await locate.click()
    assert.deepEqual(await page.evaluate(() => window.inspectorDeleteFixture.locations), [target])
    await page.evaluate(() => window.setInspectorDisabled(true))
    assert.equal(await locate.isDisabled(), true)
    await page.evaluate(() => window.setInspectorDisabled(false))
    await page.evaluate(() => { window.inspectorDeleteFixture.stall = true })
    await page.getByRole('textbox', { name: '文件或文件夹完整路径' }).fill('C:\\Windows\\Branding\\Basebrd\\basebrd.dll')
    const beforeInspect = await page.evaluate(() => window.inspectorDeleteFixture.inspectCalls.length)
    await page.getByRole('button', { name: '看用途', exact: true }).click()
    await page.getByRole('button', { name: '取消识别', exact: true }).waitFor()
    assert.equal(await page.locator('.inspector-item-title').count(), 0, 'old result is hidden while inspecting')
    await page.locator('.file-inspector form').evaluate(form => form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })))
    assert.equal(await page.evaluate(() => window.inspectorDeleteFixture.inspectCalls.length), beforeInspect + 1)
    await page.getByRole('button', { name: '取消识别', exact: true }).click()
    await page.locator('.inspector-error').filter({ hasText: '已取消识别' }).waitFor()
    assert.equal(await page.evaluate(() => window.inspectorDeleteFixture.cancelled.length), 1)
    await page.evaluate(() => { window.inspectorDeleteFixture.stall = false })
    await analyze(target)
    await page.evaluate(async () => { window.inspectorDeleteFixture.finishInspection(); await new Promise(resolve => setTimeout(resolve, 50)) })
    assert.equal(await page.locator('.inspector-item-title strong').textContent(), 'discard.zip', 'late cancelled result cannot replace the new result')
    await page.evaluate(() => { window.inspectorDeleteFixture.inspectionError = '识别超时，已停止。请稍后重试。' })
    await page.getByRole('button', { name: '看用途', exact: true }).click()
    await page.locator('.inspector-error').filter({ hasText: '识别超时' }).waitFor()
    assert.equal(await page.getByRole('button', { name: '看用途', exact: true }).isEnabled(), true)
    await page.evaluate(() => { window.inspectorDeleteFixture.inspectionError = ''; window.inspectorDeleteFixture.stall = true })
    await page.getByRole('button', { name: '看用途', exact: true }).click()
    await page.getByRole('button', { name: '取消识别', exact: true }).waitFor()
    await page.evaluate(() => window.setInspectorVisible(false))
    await page.waitForFunction(() => window.inspectorDeleteFixture.cancelled.length === 2)
    await page.evaluate(() => { window.inspectorDeleteFixture.stall = false; window.inspectorDeleteFixture.finishInspection(); window.setInspectorVisible(true) })
    assert.equal(await page.locator('.inspector-item-title').count(), 0)
    await analyze(target)
    assert.deepEqual(errors, [])
    console.log(JSON.stringify({ passed: true, checks: ['direct location for the inspected path', 'disabled state blocks location',
      'cancel inspection', 'duplicate submit blocked', 'old result hidden while inspecting', 'late result cannot overwrite new inspection',
      'timeout restores controls', 'leaving inspector cancels its own request'],
      realFileMutations: 0, output }))
  } finally { await browser.close(); await server.close() }
}
run().catch(error => { console.error(error); process.exitCode = 1 })
