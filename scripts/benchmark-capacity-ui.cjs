const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { createServer } = require('vite')
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'C:/Users/qsrgu/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright')

async function run() {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'tv-capacity-ui-bench-'))
  const server = await createServer({ cacheDir: path.join(base, 'vite-cache'), server: { host: '127.0.0.1', port: 0, watch: null }, plugins: [{
    name: 'capacity-ui-benchmark', configureServer(server) {
      server.middlewares.use('/__capacity-bench', async (_req, res) => {
        const html = `<html><body><div id="fixture"></div><script type="module">
import {createApp,h} from 'vue';import ElementPlus from 'element-plus';import 'element-plus/dist/index.css';import '/src/styles.css';import Space from '/src/views/SpaceView.vue';
const all=Array.from({length:600},(_,i)=>({name:'item-'+String(i).padStart(4,'0')+'.tmp',path:'D:\\\\Fixture\\\\item-'+i+'.tmp',bytes:600-i,files:1,kind:'file',children:[],hasChildren:false}));
window.fixturePages=[];window.trashVoidAPI={getCapacityChildren:async(_token,_target,offset=0,limit=30)=>{window.fixturePages.push(offset);return{total:all.length,children:all.slice(offset,offset+limit)}}};
const snapshot={root:'D:\\\\Fixture',drive:{letter:'D:',usedBytes:180300,freeBytes:1000000},capacityToken:'fixture',rootCount:all.length,roots:all.slice(0,30),bytes:180300,files:all.length,issues:[],advice:{groups:[],keptItems:[]}};
createApp({render:()=>h(Space,{drive:'D:',capacitySnapshot:snapshot})}).use(ElementPlus).mount('#fixture');
</script></body></html>`
        res.setHeader('Content-Type', 'text/html'); res.end(await server.transformIndexHtml('/__capacity-bench', html))
      })
    }
  }] })
  await server.listen()
  const browser = await chromium.launch({ channel: 'msedge', headless: true })
  try {
    const page = await browser.newPage({ viewport: { width: 1180, height: 800 } }), errors = []
    page.setDefaultTimeout(20000); page.on('pageerror', error => errors.push(error.message))
    const cdp = await page.context().newCDPSession(page); await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 })
    await page.goto(`http://127.0.0.1:${server.httpServer.address().port}/__capacity-bench`)
    try { await page.getByRole('button', { name: '磁盘目录', exact: true }).click({ timeout: 8000 }) }
    catch (error) { throw Error(`${errors.join('; ')} ${await page.locator('body').innerText()} ${error.message}`) }
    await page.locator('.directory-list .space-row').nth(29).waitFor()
    const samples = []
    const pager = page.getByRole('navigation', { name: '目录结果分页' })
    for (let i = 1; i < 20; i++) {
      const start = performance.now()
      await pager.locator('.btn-next').click()
      await page.locator('.directory-list').getByText('item-' + String(i * 30).padStart(4, '0') + '.tmp', { exact: true }).waitFor()
      if ([1, 9, 19].includes(i)) samples.push({ visitedRows: (i + 1) * 30, renderedRows: await page.locator('.directory-list .space-row').count(), interactionMs: Math.round(performance.now() - start), domElements: await page.locator('body *').count() })
    }
    assert.equal(await page.locator('.directory-list .space-row').count(), 30)
    await pager.locator('.btn-prev').click()
    await page.locator('.directory-list').getByText('item-0540.tmp', { exact: true }).waitFor()
    assert.deepEqual(errors, [])
    console.log(JSON.stringify({ syntheticPreview: true, cpuThrottle: 4, pages: 20, samples, requestedPages: (await page.evaluate(() => window.fixturePages)).length }))
  } finally {
    await browser.close(); await server.close()
    assert.equal(path.dirname(base), os.tmpdir()); assert.ok(path.basename(base).startsWith('tv-capacity-ui-bench-'))
    await fs.rm(base, { recursive: true, force: true })
  }
}
run().catch(error => { console.error(error); process.exitCode = 1 })
