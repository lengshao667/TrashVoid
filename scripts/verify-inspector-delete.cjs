const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const path = require('node:path')
const os = require('node:os')
const { createServer } = require('vite')
const { fileMenu } = require('./fixtures/file-menu.cjs')
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'C:/Users/qsrgu/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright')

async function run() {
  const output = await fs.mkdtemp(path.join(os.tmpdir(), 'tv-inspector-delete-'))
  const server = await createServer({ cacheDir: path.join(output, 'vite-cache'), server: { host: '127.0.0.1', port: 0, watch: null }, plugins: [{
    name: 'inspector-delete-fixture', configureServer(server) {
      server.middlewares.use('/__inspector-delete', async (_req, res) => {
        const html = `<html><head><meta charset="utf-8"></head><body><div id="fixture" style="max-width:480px;margin:24px"></div><script type="module">
import {createApp,h,ref} from 'vue';import ElementPlus from 'element-plus';import 'element-plus/dist/index.css';import '/src/styles.css';import FileInspector from '/src/components/FileInspector.vue';
const state=window.inspectorDeleteFixture={calls:[],inspectCalls:[],cancelled:[],changed:0,fail:false,stall:false,inspectionError:''};const disabled=ref(false),visible=ref(true);window.setInspectorDisabled=value=>disabled.value=value;window.setInspectorVisible=value=>visible.value=value;
window.trashVoidAPI={aiSettings:async()=>({enabled:false}),onAiSettingsChanged:()=>()=>{},onFolderSizeProgress:()=>()=>{},showItemInFolder:async()=>{},
cancelInspection:async id=>{state.cancelled.push(id);return true},
inspectFile:async (target,requestId)=>{state.inspectCalls.push({target,requestId});if(state.stall)await new Promise(resolve=>state.finishInspection=resolve);if(state.inspectionError)throw Error(state.inspectionError);const protectedFile=target.includes('basebrd');return {id:protectedFile?'protected-id':'ordinary-id',name:protectedFile?'basebrd.dll':'discard.zip',path:target,kind:'file',bytes:59200,canDelete:!protectedFile,
what:protectedFile?'Windows 的程序组件。':'自己下载的压缩包。',impact:protectedFile?'此项目受保护，建议保留。':'确认不再需要后可以移入回收站。',actionReason:protectedFile?'Windows 程序组件受保护，不允许在这里删除。':''}},
trashInspectedFile:async id=>{if(id!=='ordinary-id')throw Error('Protected deletion must never be requested');state.calls.push(id);if(state.fail)throw Error('测试文件已变化，没有删除。');return {success:true}}};
createApp({setup(){return()=>visible.value?h(FileInspector,{disabled:disabled.value,onChanged:()=>state.changed++}):null}}).use(ElementPlus).mount('#fixture');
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
    const actions = page.locator('.inspector-actions'), dialog = page.getByRole('dialog').filter({ hasText: 'discard.zip' })
    async function analyze(target) {
      await page.getByRole('textbox', { name: '文件或文件夹完整路径' }).fill(target)
      await page.getByRole('button', { name: '看用途', exact: true }).click()
      await page.locator('.inspector-item-title strong').filter({ hasText: target.includes('basebrd') ? 'basebrd.dll' : 'discard.zip' }).waitFor()
    }
    async function requestDelete() {
      const menu = await fileMenu(page, actions)
      await menu.getByRole('button', { name: /^删除/ }).click()
      await dialog.waitFor()
    }
    const target = 'C:\\Users\\Tester\\Downloads\\discard.zip'
    await analyze(target); await requestDelete()
    assert.deepEqual(await page.evaluate(() => window.inspectorDeleteFixture.calls), [])
    await dialog.getByRole('button', { name: '取消', exact: true }).click(); await dialog.waitFor({ state: 'hidden' })
    assert.deepEqual(await page.evaluate(() => window.inspectorDeleteFixture.calls), [])
    await requestDelete(); await page.evaluate(() => window.setInspectorDisabled(true))
    await dialog.getByRole('button', { name: '移入回收站', exact: true }).click(); await dialog.waitFor({ state: 'hidden' })
    assert.deepEqual(await page.evaluate(() => window.inspectorDeleteFixture.calls), [])
    await page.evaluate(() => window.setInspectorDisabled(false))
    await requestDelete(); await dialog.getByRole('button', { name: '移入回收站', exact: true }).click()
    await page.locator('.inspector-advice').filter({ hasText: '已放入回收站' }).waitFor()
    assert.deepEqual(await page.evaluate(() => window.inspectorDeleteFixture.calls), ['ordinary-id'])
    assert.equal(await page.evaluate(() => window.inspectorDeleteFixture.changed), 1)
    assert.equal(await (await fileMenu(page, actions)).getByRole('button', { name: /^删除/ }).count(), 0)
    await page.keyboard.press('Escape')
    await analyze('C:\\Windows\\Branding\\Basebrd\\basebrd.dll')
    const protectedMenu = await fileMenu(page, actions)
    assert.equal(await protectedMenu.getByRole('button', { name: /^删除/ }).isDisabled(), true)
    assert.match(await protectedMenu.locator('.data-action-note').textContent(), /受保护|保留/)
    await page.screenshot({ path: path.join(output, 'protected-menu.png'), fullPage: true })
    assert.deepEqual(await page.evaluate(() => window.inspectorDeleteFixture.calls), ['ordinary-id'])
    await page.keyboard.press('Escape'); await analyze(target)
    await page.evaluate(() => { window.inspectorDeleteFixture.fail = true })
    await requestDelete(); await dialog.getByRole('button', { name: '移入回收站', exact: true }).click()
    await page.locator('.inspector-error').filter({ hasText: '没有删除' }).waitFor()
    assert.equal(await page.locator('.inspector-advice').filter({ hasText: '已放入回收站' }).count(), 0)
    assert.equal(await page.evaluate(() => window.inspectorDeleteFixture.changed), 1)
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
    console.log(JSON.stringify({ passed: true, checks: ['menu deletion action', 'confirmation before request', 'cancel preserves file', 'busy change blocks confirmation',
      'confirmed recycle request', 'moved item cannot delete twice', 'Windows component disabled with reason', 'failure never reports success',
      'cancel inspection', 'duplicate submit blocked', 'old result hidden while inspecting', 'late result cannot overwrite new inspection',
      'timeout restores controls', 'leaving inspector cancels its own request'],
      realFileMutations: 0, output }))
  } finally { await browser.close(); await server.close() }
}
run().catch(error => { console.error(error); process.exitCode = 1 })
