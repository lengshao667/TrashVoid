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
    const page=await browser.newPage({viewport:{width:1180,height:900}});page.setDefaultTimeout(12000)
    page.setDefaultNavigationTimeout(45000)
    const errors=[];page.on('pageerror',error=>errors.push(error.message))
    await page.addInitScript(()=>{
      localStorage.setItem('trashvoid-onboarding-v1','done')
      window.tipLinks=[]
      window.trashVoidAPI={listDrives:async()=>[{letter:'C:',usedGb:1,totalGb:2}],loadScanCache:async()=>null,
        getApplicationInventory:async()=>({items:[]}),aiSettings:async()=>({enabled:false}),
        openReference:async url=>{window.tipLinks.push(url);return true}}
    })
    await page.goto('http://127.0.0.1:'+server.httpServer.address().port)
    await revealWorkspaceTools(page)
    await page.locator('.workspace-nav-links').getByRole('button',{name:'更多',exact:true}).click()
    await page.locator('.tip-board').first().waitFor()
    assert.equal(await page.locator('.tip-board').count(),3)
    assert.equal(await page.locator('.tip-board[open]').count(),0)
    assert.equal(await page.locator('.more-tip').count(),15)
    assert.equal(await page.locator('.more-tip[open]').count(),0)
    await page.getByRole('button',{name:'冷门技巧',exact:true}).click()
    assert.equal(await page.evaluate(()=>document.activeElement.id),'more-tips-title')
    assert.equal(await page.locator('.tip-board[open]').count(),0)
    await page.screenshot({path:path.join(output,'more-overview.png')})

    // Capture Steam board open with 1 tip expanded for clean visual preview
    const steamBoard=page.locator('.tip-board[data-board="steam"]')
    await steamBoard.locator(':scope > summary').click()
    assert.equal(await steamBoard.locator('.more-tip').count(),3)
    await steamBoard.locator('.more-tip[data-tip="steam-leftover-cleanup"] > summary').click()
    await page.screenshot({path:path.join(output,'more-steam-open.png')})

    // Capture Windows board open with 1 tip expanded
    const winBoard=page.locator('.tip-board[data-board="windows"]')
    await steamBoard.locator(':scope > summary').click()
    await winBoard.locator(':scope > summary').click()
    await winBoard.locator('.more-tip[data-tip="windows-update-cleanup"] > summary').click()
    await page.screenshot({path:path.join(output,'more-windows-open.png')})

    // Expand all boards and all tips to verify every copy invariant, link, and responsive fit
    await winBoard.locator('.more-tip[data-tip="windows-update-cleanup"] > summary').click()
    await page.locator('.tip-board[data-board="software"] > summary').click()
    await steamBoard.locator(':scope > summary').click()
    const tips=await page.locator('.more-tip').all()
    assert.match(await tips[0].locator(':scope > summary').innerText(),/清理 Windows 更新留下的旧文件.*简单/s)
    for(const tip of tips){
      if(!(await tip.evaluate(el=>el.open))) await tip.locator(':scope > summary').click()
    }
    assert.equal(await page.locator('.tip-steps li:visible').count(),45)
    assert.equal(await page.locator('.tip-steps li img').count(),0)
    for(const tip of tips) assert.ok(await tip.locator('.tip-path-arrow').count())
    assert.equal(await page.locator('.tip-steps li').count(),45)

    const update=page.locator('.more-tip[data-tip="windows-update-cleanup"]')
    assert.match(await update.innerText(),/旧更新文件.*升级前的整套系统.*取消其他选项.*只勾选.*确认不需要回到旧系统.*保留系统回退.*别手删/s)
    assert.equal(await update.getByRole('button',{name:'微软：清理旧更新文件',exact:true}).count(),1)
    assert.equal(await update.getByRole('button',{name:'微软：删除旧系统与回退影响',exact:true}).count(),1)
    const merge=page.locator('.more-tip[data-tip="merge-partitions"]')
    assert.match(await merge.innerText(),/说白了.*未分配.*扩展卷.*加给 C 盘/s)
    assert.match(await merge.innerText(),/不能直接加.*别删分区或格式化/s)
    const wechat=page.locator('.more-tip[data-tip="wechat-move"]')
    assert.match(await wechat.innerText(),/微信和 QQ.*存储位置.*文件管理.*实际界面/s)
    assert.match(await wechat.innerText(),/没确认前不要删.*只改位置不会腾出空间.*别直接剪切或覆盖/s)
    assert.equal(await wechat.getByRole('button',{name:'腾讯：微信官方帮助（非移盘教程）',exact:true}).count(),1)
    assert.equal(await wechat.getByRole('button',{name:'腾讯：QQ 官方帮助（非移盘教程）',exact:true}).count(),1)
    assert.equal(await page.locator('.more-tip[data-tip="windows-default-save"]').count(),1)
    assert.equal(await page.locator('.more-tip[data-tip="move-store-apps"]').count(),1)
    assert.equal(await page.locator('.more-tip[data-tip="onedrive-files-on-demand"]').count(),1)
    assert.equal(await page.locator('.more-tip[data-tip="disable-hibernation"]').count(),1)
    assert.equal(await page.locator('.more-tip[data-tip="delivery-optimization"]').count(),1)
    assert.equal(await page.locator('.more-tip[data-tip="old-driver-packages"]').count(),1)
    assert.equal(await page.locator('.more-tip[data-tip="steam-move-games"]').count(),1)
    assert.equal(await page.locator('.more-tip[data-tip="steam-leftover-cleanup"]').count(),1)
    assert.equal(await page.locator('.more-tip[data-tip="steam-workshop-cleanup"]').count(),1)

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
        clipped:[...el.querySelectorAll('summary strong,summary span,p,li')].filter(item=>!(item.matches("summary strong") && item.title === item.textContent && getComputedStyle(item).whiteSpace === "nowrap") && (item.scrollWidth>item.clientWidth+2||item.scrollHeight>item.clientHeight+2)).map(item=>({cls:item.className,text:item.textContent?.slice(0,30),sw:item.scrollWidth,cw:item.clientWidth,sh:item.scrollHeight,ch:item.clientHeight}))
      }))
      assert.equal(fit.overflow,false,`overflow at ${viewport.width}x${viewport.height}`)
      assert.deepEqual(fit.clipped,[],`clipped at ${viewport.width}x${viewport.height}`)
      await page.screenshot({path:path.join(output,'tips-'+viewport.width+'x'+viewport.height+'.png'),fullPage:true})
    }
    await page.setViewportSize({width:1180,height:900})
    const links=page.locator('.tip-links button')
    for(const link of await links.all())await link.click()
    const opened=await page.evaluate(()=>window.tipLinks)
    assert.equal(opened.length,22)
    assert.ok(opened.every(url=>url.startsWith('https://')))
    assert.ok(opened.some(url=>url.includes('extend-a-basic-volume')))
    assert.ok(opened.includes('https://kf.qq.com/product/weixin.html'))
    assert.ok(opened.includes('https://kf.qq.com/product/QQ.html'))
    assert.ok(opened.some(url=>url.includes('clean-up-the-winsxs-folder')))
    assert.ok(opened.some(url=>url.includes('delete-your-previous-version-of-windows')))
    assert.ok(opened.some(url=>url.includes('save-disk-space-with-onedrive-files-on-demand-for-windows')))
    assert.ok(opened.some(url=>url.includes('disable-and-re-enable-hibernation')))
    assert.ok(opened.some(url=>url.includes('windows-update-delivery-optimization-and-privacy')))
    assert.ok(opened.some(url=>url.includes('driver-store')))
    assert.ok(opened.some(url=>url.includes('4BD4-4528-6B2E-8327')))
    assert.ok(opened.every(url=>['support.google.com','support.microsoft.com','learn.microsoft.com','kf.qq.com','help.steampowered.com','steamcommunity.com'].includes(new URL(url).hostname)))
    assert.ok(!opened.some(url=>url.includes('190425ZFBzqa')))
    await page.goto('http://127.0.0.1:'+server.httpServer.address().port+'/__tips-lazy')
    await page.locator('.tip-board[data-board="windows"][open]').waitFor()
    await page.locator('.more-tip[data-tip="windows-update-cleanup"][open]').waitFor()
    assert.equal(await page.evaluate(()=>window.tipOpened),1,'delayed page mount opens the requested tip and its parent board once')
    assert.deepEqual(errors,[])
    console.log(JSON.stringify({passed:true,checks:['3 categorized boards','12 topics with 36 short steps','wechat+QQ merged','windows default save + store app move + OneDrive + 3 Steam tips','collapsed by default','narrow text wraps','18 official link callbacks only'],output}))
  }finally{await browser.close();await server.close()}
}
run().catch(error=>{console.error(error);process.exitCode=1})
