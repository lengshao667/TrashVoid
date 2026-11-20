const { revealWorkspaceTools } = require('./fixtures/workspace-nav.cjs')
const assert=require('node:assert/strict')
const fs=require('node:fs/promises')
const os=require('node:os')
const path=require('node:path')
const {createServer}=require('vite')
const {chromium}=require(process.env.PLAYWRIGHT_MODULE||'C:/Users/qsrgu/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright')
async function run(){
  const output=await fs.mkdtemp(path.join(os.tmpdir(),'trashvoid-storage-tips-'))
  const server=await createServer({cacheDir:path.join(output,'vite-cache'),server:{host:'127.0.0.1',port:0},plugins:[{name:'tips-lazy-fixture',configureServer(server){
    server.middlewares.use('/__tips-lazy',async(req,res)=>{
      const html=`<html><body><div id="fixture"></div><script type="module">
import {createApp,defineAsyncComponent,h} from 'vue';import ElementPlus from 'element-plus';import 'element-plus/dist/index.css';import '/src/styles.css';
const View=defineAsyncComponent(async()=>{await new Promise(resolve=>setTimeout(resolve,300));return import('/src/views/MoreView.vue')});
window.tipOpened=0;createApp({render:()=>h(View,{focusTip:true,onTipOpened:()=>window.tipOpened++})}).use(ElementPlus).mount('#fixture');
</script></body></html>`
      res.setHeader('Content-Type','text/html');res.end(await server.transformIndexHtml('/__tips-lazy',html))
    })
  }}]});await server.listen()
  const browser=await chromium.launch({channel:'msedge',headless:true})
  try{
    const page=await browser.newPage();page.setDefaultTimeout(12000)
    page.setDefaultNavigationTimeout(45000)
    const errors=[];page.on('pageerror',error=>errors.push(error.message))
    await page.addInitScript(()=>{
      localStorage.setItem('trashvoid-onboarding-v1','done')
      window.tipLinks=[]
      window.trashVoidAPI={listDrives:async()=>[{letter:'C:',usedGb:1,totalGb:2}],loadScanCache:async()=>null,
        getApplicationInventory:async()=>({items:[]}),aiSettings:async()=>({enabled:false}),
        openAiSource:async url=>{window.tipLinks.push(url);return true}}
    })
    await page.goto('http://127.0.0.1:'+server.httpServer.address().port)
    await revealWorkspaceTools(page)
    await page.locator('.workspace-nav-links').getByRole('button',{name:'更多',exact:true}).click()
    await page.locator('.more-tip').first().waitFor()
    assert.equal(await page.locator('.more-tip').count(),6)
    assert.match(await page.locator('.more-tip').first().locator('summary').innerText(),/清理 Windows 更新留下的旧文件.*简单/s)
    assert.equal(await page.locator('.more-tip[open]').count(),0)
    await page.getByRole('button',{name:'冷门技巧',exact:true}).click()
    assert.equal(await page.evaluate(()=>document.activeElement.id),'more-tips-title')
    assert.equal(await page.locator('.more-tip[open]').count(),0)
    await page.screenshot({path:path.join(output,'more-overview.png')})
    for(const tip of await page.locator('.more-tip').all())await tip.locator('summary').click()
    assert.equal(await page.locator('.tip-steps li').count(),18)
    const update=page.locator('.more-tip').filter({hasText:'清理 Windows 更新留下的旧文件'})
    assert.match(await update.innerText(),/不是卸载已经装好的更新.*这两者不是一回事.*取消其他选项.*只勾选.*确认不需要回到旧系统.*不能再用.*回退.*不要手动删除/s)
    assert.equal(await update.getByRole('button',{name:'微软：清理旧更新文件',exact:true}).count(),1)
    assert.equal(await update.getByRole('button',{name:'微软：删除旧系统与回退影响',exact:true}).count(),1)
    const merge=page.locator('.more-tip').filter({hasText:'给 C 盘增加容量'})
    assert.match(await merge.innerText(),/说白了.*不同区域.*未分配.*增加容量/s)
    assert.match(await merge.innerText(),/不能直接加.*不要删分区或格式化/s)
    const wechat=page.locator('.more-tip').filter({hasText:'把微信占用的空间挪出 C 盘'})
    assert.match(await wechat.innerText(),/存储位置.*文件管理.*实际界面/s)
    assert.match(await wechat.innerText(),/没确认前不要删.*腾讯官方.*移盘教程.*没有搬移旧文件/s)
    assert.equal(await wechat.getByRole('button',{name:'腾讯：微信官方帮助（非移盘教程）',exact:true}).count(),1)
    assert.equal(await page.locator('.cache-hints').count(),0)
    const tools=page.locator('.more-tools')
    assert.equal(await tools.getByRole('button',{name:'微信缓存',exact:true}).count(),1)
    assert.equal(await tools.getByRole('button',{name:'QQ 缓存',exact:true}).count(),1)
    await tools.getByRole('button',{name:'微信缓存',exact:true}).click()
    const wechatGuide=page.getByRole('dialog',{name:'微信清理指引',exact:true})
    await wechatGuide.waitFor()
    await page.waitForTimeout(300)
    await page.screenshot({path:path.join(output,'cache-guide.png')})
    assert.match(await wechatGuide.innerText(),/左下角.*设置.*文件管理.*存储空间.*缓存清理入口/s)
    assert.match(await wechatGuide.innerText(),/注意：.*不要删除聊天记录/s)
    await wechatGuide.getByRole('button',{name:'Close',exact:true}).or(wechatGuide.locator('.el-dialog__headerbtn')).first().click()
    await wechatGuide.waitFor({state:'hidden'})
    assert.match(await page.locator('.more-sources').innerText(),/仅使用对应软件或系统的官方资料/)
    assert.ok(!(await page.locator('.more-tips').innerText()).includes('华为'))
    for(const viewport of [{width:1180,height:900},{width:960,height:600},{width:390,height:600}]){
      await page.setViewportSize(viewport)
      const fit=await page.locator('.more-tips').evaluate(el=>({
        overflow:document.documentElement.scrollWidth>innerWidth+2,
        clipped:[...el.querySelectorAll('summary strong,summary span,p,li')].some(item=>item.scrollWidth>item.clientWidth+2||item.scrollHeight>item.clientHeight+2)
      }))
      assert.equal(fit.overflow,false);assert.equal(fit.clipped,false)
      await page.screenshot({path:path.join(output,'tips-'+viewport.width+'x'+viewport.height+'.png'),fullPage:true})
    }
    await page.setViewportSize({width:1180,height:900})
    const links=page.locator('.tip-links button')
    for(const link of await links.all())await link.click()
    const opened=await page.evaluate(()=>window.tipLinks)
    assert.equal(opened.length,9)
    assert.ok(opened.every(url=>url.startsWith('https://')))
    assert.ok(opened.some(url=>url.includes('extend-a-basic-volume')))
    assert.ok(opened.includes('https://kf.qq.com/product/weixin.html'))
    assert.ok(opened.some(url=>url.includes('clean-up-the-winsxs-folder')))
    assert.ok(opened.some(url=>url.includes('delete-your-previous-version-of-windows')))
    assert.ok(opened.every(url=>['support.google.com','support.microsoft.com','learn.microsoft.com','kf.qq.com'].includes(new URL(url).hostname)))
    assert.ok(!opened.some(url=>url.includes('190425ZFBzqa')))
    await page.goto('http://127.0.0.1:'+server.httpServer.address().port+'/__tips-lazy')
    await page.locator('.more-tip[data-tip="windows-update-cleanup"][open]').waitFor()
    assert.equal(await page.evaluate(()=>window.tipOpened),1,'delayed page mount opens the requested tip once')
    assert.deepEqual(errors,[])
    console.log(JSON.stringify({passed:true,checks:['six topics with old update cleanup first','plain definitions','18 short steps','separate update and OS rollback warnings','collapsed by default','narrow text wraps','nine official link callbacks only'],output}))
  }finally{await browser.close();await server.close()}
}
run().catch(error=>{console.error(error);process.exitCode=1})
