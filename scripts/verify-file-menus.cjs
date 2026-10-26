const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const path = require('node:path')
const os = require('node:os')
const { createServer } = require('vite')
const { fileMenu, fileAction } = require('./fixtures/file-menu.cjs')
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'C:/Users/qsrgu/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright')

async function run() {
  const output = await fs.mkdtemp(path.join(os.tmpdir(), 'trashvoid-file-menus-'))
  const server = await createServer({ cacheDir: path.join(output, 'vite-cache'), server: { host: '127.0.0.1', port: 0, watch: null }, plugins: [{
    name: 'file-menu-fixture', configureServer(server) {
      server.middlewares.use('/__file-menus', async (req, res) => {
        const html = `<html><head><meta charset="utf-8"><style>body{margin:24px}#fixture{max-width:720px;margin:auto}.fixture-table{overflow:hidden;border:1px solid #e6e8ee;border-radius:6px}.fixture-row{display:grid;grid-template-columns:minmax(0,1fr) 90px 80px;gap:12px;align-items:center;padding:16px;border-bottom:1px solid #e6e8ee}.fixture-title{font-size:14px;font-weight:600}.fixture-size{font-size:13px}.fixture-spacer{height:900px}</style></head><body><div id="fixture"></div><script type="module">
import {createApp,h,reactive,defineComponent,onBeforeUnmount} from "vue";import ElementPlus from "element-plus";import "element-plus/dist/index.css";import "/src/styles.css";import FileActionMenu from "/src/components/FileActionMenu.vue";
const state=reactive({opened:0,deleted:0,unmounted:0,busy:false,finished:false});window.menuFixture=state;
const PendingAction=defineComponent({setup(){onBeforeUnmount(()=>state.unmounted++);return()=>h('button',{disabled:state.busy,onClick:async()=>{state.busy=true;await new Promise(resolve=>window.finishMenuTask=resolve);state.finished=true;state.busy=false}},'识别')}});
createApp({setup(){const row=(key)=>h('div',{class:'fixture-row',id:key},[h('span',{class:'fixture-title'},key==='first'?'示例文件.zip':'靠近页面底部的文件.bin'),h('span',{class:'fixture-size'},'128 MB'),h('div',{class:'data-actions'},h(FileActionMenu,{context:key},{default:()=>[h('button',{onClick:()=>state.opened++},'位置'),h(PendingAction),h('button',{disabled:true,onClick:()=>state.deleted++},'移入回收站')]}))]);return()=>[h('h1','文件操作'),h('div',{class:'fixture-table'},row('first')),h('div',{class:'fixture-spacer'}),h('div',{class:'fixture-table'},row('last'))]}}).use(ElementPlus).mount('#fixture');</script></body></html>`
        res.setHeader('Content-Type', 'text/html; charset=utf-8')
        res.end(await server.transformIndexHtml('/__file-menus', html))
      })
    }
  }] })
  await server.listen()
  const browser = await chromium.launch({ channel: 'msedge', headless: true })
  try {
    const page = await browser.newPage({ viewport: { width: 1180, height: 800 } }), errors = []
    page.setDefaultTimeout(12000); page.on('pageerror', error => errors.push(error.message))
    page.setDefaultNavigationTimeout(45000)
    await page.goto('http://127.0.0.1:' + server.httpServer.address().port + '/__file-menus')
    const row = page.locator('#first'), trigger = row.getByRole('button', { name: '选项', exact: true })
    await trigger.waitFor()
    assert.equal(await row.getByRole('button').count(), 1, 'only the options trigger remains at the original bar')
    assert.equal(await trigger.getAttribute('aria-expanded'), 'false')
    const id = await trigger.getAttribute('aria-controls')
    assert.ok(id)
    await trigger.focus(); await page.keyboard.press('ArrowDown')
    const menu = page.locator('[id="' + id + '"]')
    await menu.waitFor({ state: 'visible' })
    await page.waitForFunction(() => document.activeElement?.textContent === '位置')
    await page.keyboard.press('ArrowDown')
    assert.equal(await page.evaluate(() => document.activeElement.textContent), '识别')
    await page.keyboard.press('End')
    assert.equal(await page.evaluate(() => document.activeElement.textContent), '识别', 'keyboard navigation skips disabled delete')
    await page.keyboard.press('Escape')
    await menu.waitFor({ state: 'hidden' })
    assert.equal(await trigger.evaluate(el => el === document.activeElement), true)
    await fileAction(page, row, '位置')
    await menu.waitFor({ state: 'hidden' })
    assert.equal(await page.evaluate(() => window.menuFixture.opened), 1)
    await fileAction(page, row, '识别')
    await menu.waitFor({ state: 'hidden' })
    assert.equal(await page.evaluate(() => window.menuFixture.unmounted), 0)
    assert.ok(await (await fileMenu(page, row)).getByRole('button', { name: '识别', exact: true }).isDisabled())
    await page.getByRole('heading', { name: '文件操作', exact: true }).click()
    await menu.waitFor({ state: 'hidden' })
    await page.evaluate(() => window.finishMenuTask())
    await page.waitForFunction(() => window.menuFixture.finished)
    assert.equal(await page.evaluate(() => window.menuFixture.unmounted), 0, 'closing the dropdown must not detach a pending action')
    await page.setViewportSize({ width: 1180, height: 800 })
    await fileMenu(page, row)
    await page.keyboard.press('Escape')
    await page.setViewportSize({ width: 390, height: 800 })
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), 'a closing popover must not retain old window coordinates and cause overflow')
    for (const width of [1180, 960, 620, 390]) {
      await page.setViewportSize({ width, height: 800 })
      const open = await fileMenu(page, row)
      const bounds = await open.boundingBox(), reference = await trigger.boundingBox()
      assert.ok(bounds.y >= reference.y + reference.height - 1, 'open downward when there is room')
      assert.ok(bounds.x >= 0 && bounds.x + bounds.width <= width && bounds.y + bounds.height <= 800)
      assert.ok(await open.getByRole('button', { name: '移入回收站', exact: true }).isDisabled())
      assert.ok(await row.evaluate(el => { const cell = el.querySelector('.data-actions').getBoundingClientRect(), button = el.querySelector('.file-action-trigger').getBoundingClientRect(); return button.left >= cell.left && button.right <= cell.right + 1 }))
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1))
      await page.screenshot({ path: path.join(output, 'menu-' + width + '.png') })
      await page.keyboard.press('Escape')
    }
    const last = page.locator('#last'), lastTrigger = last.locator('.file-action-trigger')
    await lastTrigger.scrollIntoViewIfNeeded()
    const bottomMenu = await fileMenu(page, last), bounds = await bottomMenu.boundingBox()
    assert.ok(bounds.y >= 0 && bounds.y + bounds.height <= 800, 'edge menus are not clipped by table or window')
    await page.screenshot({ path: path.join(output, 'bottom-edge.png') })
    assert.equal(await page.evaluate(() => window.menuFixture.deleted), 0)
    assert.deepEqual(errors, [])
    console.log(JSON.stringify({ passed: true, checks: ['single trigger in original cell', 'downward dropdown', 'keyboard and Escape', 'outside click', 'disabled delete', 'pending actions survive collapse', 'four window widths', 'bottom edge and table overflow'], externalCalls: 0, fileMutations: 0, output }))
  } finally { await browser.close(); await server.close() }
}
run().catch(error => { console.error(error); process.exitCode = 1 })
