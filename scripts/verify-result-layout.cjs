const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { createServer } = require('vite')
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'C:/Users/qsrgu/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright')

async function run() {
  const output = await fs.mkdtemp(path.join(os.tmpdir(), 'trashvoid-result-layout-'))
  const server = await createServer({ cacheDir: path.join(output, 'vite-cache'), server: { host: '127.0.0.1', port: 0 }, plugins: [{
    name: 'result-layout-fixture', configureServer(server) {
      server.middlewares.use('/__result-layout', async (req, res) => {
        const html = '<html><head><meta charset="utf-8"></head><body><div id="fixture"></div><script type="module">import {createApp,h} from "vue";import ElementPlus from "element-plus";import "element-plus/dist/index.css";import "/src/styles.css";import ResultView from "/src/views/ResultView.vue";const count=Number(new URLSearchParams(location.search).get("count")||0);const results=Array.from({length:count},(_,i)=>({id:String(i),name:"项目缓存_长期文件名_"+i+".tmp",path:"C:\\\\LayoutFixture\\\\项目资料与交付归档\\\\"+"LongUnbrokenProjectIdentifier".repeat(4)+i+".tmp",status:i%2?"trashed":"blocked",message:"测试安全状态：保留原文件，不进行真实磁盘操作。"}));createApp({render:()=>h(ResultView,{count:results.filter(x=>x.status==="trashed").length,results,restoreToken:count?"layout-fixture":null,restoreCount:count?1:0})}).use(ElementPlus).mount("#fixture");</script></body></html>'
        res.setHeader('Content-Type', 'text/html; charset=utf-8')
        res.end(await server.transformIndexHtml('/__result-layout', html))
      })
    }
  }] }); await server.listen()
  const browser = await chromium.launch({ channel: 'msedge', headless: true })
  try {
    const page = await browser.newPage(); const errors = []
    page.on('pageerror', error => errors.push(error.message))
    for (const count of [0, 2, 24]) {
      await page.goto('http://127.0.0.1:' + server.httpServer.address().port + '/__result-layout?count=' + count)
      await page.locator('.result-body h1').waitFor()
      assert.equal(await page.locator('.result-item').getByText(/可打开系统回收站|由 Windows 恢复/).count(),0,'recovery instructions are not repeated in each result')
      if(count) {
        assert.equal(await page.getByText(/可到系统回收站查看/).count(),1,'recovery instructions stay in one summary')
        assert.match(await page.locator('.restore-note').innerText(),/30 分钟内/,'time-limited restoration warning stays visible')
        assert.ok(await page.getByRole('button',{name:'还原本次清理',exact:true}).isVisible())
        assert.match(await page.locator('.result-item').first().innerText(),/没有通过本次安全确认/,'failure reasons remain visible')
      }
      for (const viewport of [{width:960,height:600},{width:1180,height:900},{width:1440,height:1080}]) {
        await page.setViewportSize(viewport); await page.evaluate(() => scrollTo(0, 0))
        const metrics = await page.locator('.result-page').evaluate(el => ({
          height:el.getBoundingClientRect().height, padding:parseFloat(getComputedStyle(el).paddingTop),
          sharedPadding:parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--page-block')),
          titleSize:parseFloat(getComputedStyle(el.querySelector('h1')).fontSize),
          overflow:document.documentElement.scrollWidth>innerWidth+2,
          clipped:[...el.querySelectorAll('.data-title,.data-ellipsis')].some(item=>item.scrollHeight>item.clientHeight+2 || item.scrollWidth>item.clientWidth+2),
          tableMaxHeight:el.querySelector('.result-details') && getComputedStyle(el.querySelector('.result-details')).maxHeight
        }))
        assert.ok(metrics.height>=viewport.height); assert.equal(metrics.padding,metrics.sharedPadding)
        assert.equal(metrics.titleSize,22); assert.equal(metrics.overflow,false); assert.equal(metrics.clipped,false)
        if(count) assert.equal(metrics.tableMaxHeight,'none','long results use page scrolling, not a fixed-height inner list')
        await page.locator('.result-actions').scrollIntoViewIfNeeded()
        const actions = await page.locator('.result-actions').boundingBox()
        assert.ok(actions.y>=0 && actions.y+actions.height<=viewport.height+1,'result actions remain reachable')
        await page.screenshot({path:path.join(output,`result-${count}-${viewport.width}x${viewport.height}.png`),fullPage:true})
      }
    }
    assert.deepEqual(errors,[])
    console.log(JSON.stringify({passed:true,checks:['shared page sizing','short-window actions','empty and long results','unbroken paths remain readable','page-level scrolling'],output}))
  } finally { await browser.close(); await server.close() }
}
run().catch(error=>{console.error(error);process.exitCode=1})
