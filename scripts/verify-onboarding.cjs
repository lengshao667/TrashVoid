const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { createServer } = require('vite')
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'C:/Users/qsrgu/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright')

async function run() {
  const output=await fs.mkdtemp(path.join(os.tmpdir(),'trashvoid-onboarding-'))
  const server=await createServer({cacheDir:path.join(output,'vite-cache'),server:{host:'127.0.0.1',port:0}});await server.listen()
  const browser=await chromium.launch({channel:'msedge',headless:true})
  try {
    const page=await browser.newPage();page.setDefaultTimeout(12000)
    page.setDefaultNavigationTimeout(45000)
    const errors=[];page.on('pageerror',error=>errors.push(error.message))
    await page.addInitScript(()=>{
      localStorage.removeItem('trashvoid-onboarding-v1')
      const state=new URLSearchParams(location.search).get('state'), drive={letter:'C:',usedGb:1,totalGb:2,usedBytes:1024,freeBytes:1024}
      window.guideActions={scan:0,cleanup:0,inspect:0,ai:0}
      const forbidden=key=>async()=>{window.guideActions[key]++;throw Error('Guide must not execute '+key)}
      window.trashVoidAPI={
        listDrives:async()=>{if(state==='missing')throw Error('test-only unavailable drives');return[drive,{...drive,letter:'D:'}]},
        getApplicationInventory:async()=>({items:[],warnings:[]}),
        loadScanCache:async()=>state==='fresh'||state==='missing'?null:{drive,scanToken:'guide-fixture',cleanupGroups:state==='empty'?[]:[
          {key:'safe',items:[{id:'guide-item',name:'fixture.tmp',path:'C:\\GuideFixture\\fixture.tmp',bytes:1024,risk:'safe',ruleLabel:'测试缓存'}]}
        ]},
        aiSettings:async()=>({enabled:false}),getSchedule:async()=>({enabled:false,registered:false}),
        getScheduleHistory:async()=>({runs:[],totalCount:0,totalBytes:0}),
        scanDrive:forbidden('scan'),cleanup:forbidden('cleanup'),inspectFile:forbidden('inspect'),aiAutoExplain:forbidden('ai')
      }
    })
    const card = page.getByRole('dialog', { name: /./ }).filter({ has: page.locator('.guide-next') })
    const heading = name => card.getByRole('heading', { name, exact: true })
    const next = () => card.locator('.guide-next').click()
    const url = 'http://127.0.0.1:' + server.httpServer.address().port
    for (const width of [1180, 390]) {
      await page.setViewportSize({ width, height: 660 })
      await page.goto(url)
      await heading('推荐使用顺序').waitFor()
      assert.deepEqual(await card.locator('.guide-route-heading span').allTextContents(), ['日常清理', '应用和卸载残留', '更多 → 冷门技巧'])
      assert.equal(await card.locator('.guide-start-list li p').count(), 0)
      for (const name of ['日常清理', '应用', '卸载残留', '磁盘监管', '更多', '工具']) {
        await next()
        await heading(name).waitFor()
        const box = await card.boundingBox()
        assert.ok(box.x >= 0 && box.x + box.width <= width && box.y + box.height <= 660)
      }
      assert.deepEqual(await card.locator('.guide-route-heading span').allTextContents(), ['空间', '搜索', '文件识别', '回收站'])
      await page.screenshot({ path: path.join(output, 'tool-overview-' + width + '.png'), fullPage: true })
      await card.getByRole('button', { name: '跳过工具', exact: true }).click()
      await heading('设置').waitFor()
      await card.getByRole('button', { name: '上一步', exact: true }).click()
      await heading('工具').waitFor()
      await card.getByRole('button', { name: '继续了解', exact: true }).click()
      for (const name of ['空间', '搜索', '文件识别', '回收站']) {
        await heading(name).waitFor()
        await page.locator('.guide-highlight').waitFor()
        await next()
      }
      await heading('设置').waitFor()
      await card.getByRole('button', { name: '开始使用', exact: true }).click()
      assert.equal(await page.locator('.first-guide').count(), 0)
      assert.equal(await page.evaluate(() => localStorage.getItem('trashvoid-onboarding-v1')), 'done')
      assert.deepEqual(await page.evaluate(() => window.guideActions), { scan:0, cleanup:0, inspect:0, ai:0 })
    }
    const sidebar = page.locator('.workspace-nav')
    assert.deepEqual(await sidebar.locator(':scope > .workspace-subnav button').evaluateAll(buttons => buttons.map(el => el.getAttribute('aria-label'))), ['日常清理','应用','卸载残留','磁盘监管'])
    assert.deepEqual(await sidebar.locator('.workspace-tools nav button').evaluateAll(buttons => buttons.map(el => el.getAttribute('aria-label'))), ['空间','搜索','文件识别','回收站'])
    await sidebar.getByRole('button', { name: '更多', exact: true }).click()
    await page.getByRole('button', { name: '新手指引', exact: true }).click()
    await heading('推荐使用顺序').waitFor()
    await page.keyboard.press('Escape')
    await card.waitFor({ state: 'hidden' })
    assert.deepEqual(errors, [])
    console.log(JSON.stringify({ passed: true, checks: ['short recommended order','sidebar grouping','skip to settings','continue through tools','back after skipping','narrow layout','replay and Escape'], output }))
  } finally { await browser.close(); await server.close() }
}
run().catch(error => { console.error(error); process.exitCode = 1 })
