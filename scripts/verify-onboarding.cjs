const { revealWorkspaceTools } = require('./fixtures/workspace-nav.cjs')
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
    const { onboardingSteps } = await import('../src/data/onboarding.mjs')
    const steps = onboardingSteps(), targets = steps.map(step => step.target)
    for(const scenario of [
      {state:'fresh',width:1180,height:900},{state:'ready',width:960,height:600},
      {state:'empty',width:390,height:600},{state:'missing',width:960,height:600}
    ]){
      await page.setViewportSize({width:scenario.width,height:scenario.height})
      await page.goto('http://127.0.0.1:'+server.httpServer.address().port+'/?state='+scenario.state)
      await page.getByText('新手指引 1 / '+targets.length,{exact:true}).waitFor()
      for(const [index,target] of targets.entries()){
        await page.getByText('新手指引 '+(index+1)+' / '+targets.length,{exact:true}).waitFor()
        await page.waitForFunction(()=>{
          const el=document.querySelector('.guide-card'),rect=el?.getBoundingClientRect()
          return rect&&rect.left>=15&&rect.top>=15&&rect.right<=innerWidth-15&&rect.bottom<=innerHeight-15
        })
        const card=page.locator('.guide-card')
        const metrics=await card.evaluate(el=>({
          clipped:el.scrollWidth>el.clientWidth+2,
          focused:el.contains(document.activeElement),
          buttonColor:getComputedStyle(el.querySelector('.guide-next')).backgroundColor,
          arrowColor:getComputedStyle(document.querySelector('.guide-arrow')).color,
          modal:el.getAttribute('aria-modal')
        }))
        assert.equal(metrics.clipped,false);assert.equal(metrics.focused,true);assert.equal(metrics.modal,'true')
        assert.equal(metrics.buttonColor,'rgb(0, 47, 167)');assert.equal(metrics.arrowColor,'rgb(0, 47, 167)')
        if(target==='settings'){
          assert.match(await card.innerText(),/提醒、记录与小游戏.*空间提醒.*扫描记录.*等待时显示小游戏/s)
          await page.screenshot({path:path.join(output,scenario.state+'-settings-'+scenario.width+'x'+scenario.height+'.png')})
        }
        if(steps[index].overview){
          await page.waitForFunction(()=>document.querySelectorAll('.guide-highlight,.guide-arrow line').length===0)
          assert.equal(await card.locator('.guide-start-list li').count(),steps[index].routes?.length || 0)
          if(target==='welcome'){
            assert.match(await card.innerText(),/用途说明.*AI 解释.*只是参考.*不准确或不完整.*自己确认.*先保留.*先备份/s)
            assert.equal(await card.getByRole('heading',{name:'推荐使用顺序',exact:true}).count(),1)
            assert.equal(await card.locator('ol.guide-start-list').count(),1)
            assert.deepEqual(await card.locator('.guide-route-heading span').allTextContents(),['新手指引','设置 → 智能解释','日常清理','工具 → 更多 → 冷门技巧'])
            assert.match(await card.locator('.guide-start-list').innerText(),/可选.*可能收费.*不配置.*本地说明.*确认清理.*需要权限.*冷门技巧/s)
            assert.equal(await card.getByRole('button',{name:'上一步',exact:true}).isDisabled(),true)
            assert.deepEqual(await page.evaluate(()=>window.guideActions),{scan:0,cleanup:0,inspect:0,ai:0})
          }
          assert.equal(await card.getByRole('button').count(),3,'overview adds no feature/action buttons')
          const overview=await card.evaluate(el=>({
            width:el.getBoundingClientRect().width,
            controlsFit:el.querySelector('.guide-controls').getBoundingClientRect().bottom<=innerHeight-15,
            wrapped:[...el.querySelectorAll('.guide-start-list p,.guide-route-heading')].every(item=>item.scrollWidth<=item.clientWidth+2),
            labelled:el.getAttribute('aria-describedby').includes('first-guide-start')
          }))
          assert.equal(overview.width,Math.min(520,scenario.width-32));assert.equal(overview.controlsFit,true)
          assert.equal(overview.wrapped,true);assert.equal(overview.labelled,true)
          assert.equal(await card.locator('.guide-content').getAttribute('aria-label'),steps[index].title)
          const body=card.locator('.guide-content')
          assert.equal(await body.evaluate(el=>el.scrollTop),0,'a new overview opens at the beginning')
          await body.focus();await page.keyboard.press('End')
          await page.waitForFunction(()=>{const el=document.querySelector('.guide-content');return el.scrollTop+el.clientHeight>=el.scrollHeight-2})
          if(steps[index].note)await card.getByText(steps[index].note,{exact:true}).waitFor()
          await body.evaluate(el=>{el.scrollTop=0})
          if(await body.evaluate(el=>el.scrollHeight>el.clientHeight+2))assert.ok(await card.locator('.guide-scroll-hint').isVisible())
          await card.focus()
          await page.screenshot({path:path.join(output,scenario.state+'-'+target+'-'+scenario.width+'x'+scenario.height+'.png'),fullPage:false})
          if(index>0){
            await card.getByRole('button',{name:'上一步',exact:true}).click()
            await page.getByText('新手指引 '+index+' / '+targets.length,{exact:true}).waitFor()
            assert.equal(await card.locator('.guide-start-list li').count(),steps[index-1].routes?.length || 0,'previous step shows its own content')
            await card.getByRole('button',{name:'下一步',exact:true}).click()
            await page.getByText('新手指引 '+(index+1)+' / '+targets.length,{exact:true}).waitFor()
            assert.equal(await body.evaluate(el=>el.scrollTop),0,'returning to an overview also starts at the beginning')
          }
        }else if(target==='drive'&&scenario.state==='missing'){
          assert.equal(await card.locator('#first-guide-text').innerText(),'这里选择要查看的磁盘，切换磁盘不会自动扫描。')
          assert.equal(await page.locator('.guide-highlight').count(),0,'missing control never gets a stale highlight')
        }else{
          const box=await page.locator('[data-guide="'+target+'"]').boundingBox(), highlight=await page.locator('.guide-highlight').boundingBox()
          assert.ok(box&&highlight&&Math.abs(box.x-highlight.x)<8&&Math.abs(box.y-highlight.y)<8,target+' is correctly highlighted')
        }
        if(target==='drive'){
          await card.getByRole('button',{name:'上一步',exact:true}).click()
          await page.getByText('新手指引 1 / '+targets.length,{exact:true}).waitFor()
          await page.locator('.guide-highlight').waitFor({state:'detached'})
          assert.equal(await card.getByRole('heading',{name:'使用前请注意',exact:true}).count(),1)
          assert.equal(await card.locator('.guide-content').evaluate(el=>el.scrollTop),0)
          await card.getByRole('button',{name:'下一步',exact:true}).click()
          await page.getByText('新手指引 2 / '+targets.length,{exact:true}).waitFor()
        }
        if(target==='scan'){
          assert.match(await card.locator('#first-guide-text').innerText(),/快速审查.*能安全清理的缓存.*确认清理.*需要权限/)
          assert.equal(await card.locator('h2').innerText(),'日常清理')
          const box=await page.locator('.primary-clean').boundingBox()
          await page.mouse.click(box.x+box.width/2,box.y+box.height/2)
          assert.deepEqual(await page.evaluate(()=>window.guideActions),{scan:0,cleanup:0,inspect:0,ai:0},'spotlight cannot activate cleanup')
        }
        if(!steps[index].overview){
          assert.equal(await card.locator('#first-guide-text').innerText(),steps[index].text)
          assert.doesNotMatch(await card.locator('#first-guide-text').innerText(),/[；;]/)
        }
        if(target==='inspect')assert.match(await card.innerText(),/文件和文件夹.*用途.*大小.*删除后.*影响.*保留/s)
        if(target==='monitor')assert.match(await card.innerText(),/增加.*增加的时间段.*检查整个磁盘.*再检查.*多出了什么/s)
        if(target==='apps')assert.match(await card.innerText(),/应用和占用空间.*卸载也在这/s)
        if(target==='leftovers')assert.match(await card.innerText(),/应用卸载后.*空目录.*不会自动删除/s)
        if(target==='settings')assert.match(await card.innerText(),/开启定期审查.*设定的时间.*检查后自动退出.*确认后才处理文件.*配置 AI.*看文件和应用的用途/s)
        assert.doesNotMatch(await card.innerText(),/程序自身信息|配套文件|更新标记|关闭再开启|改进方案/)
        if(target==='inspect'||target==='settings'||target==='leftovers')await page.screenshot({path:path.join(output,scenario.state+'-'+target+'-'+scenario.width+'x'+scenario.height+'.png'),fullPage:false})
        if(index<targets.length-1)await card.getByRole('button',{name:'下一步',exact:true}).click()
      }
      const buttons=await page.locator('.guide-card button:not(:disabled)').count()
      for(let i=0;i<buttons+1;i++){await page.keyboard.press('Tab');assert.ok(await page.locator('.guide-card').evaluate(el=>el.contains(document.activeElement)))}
      if(scenario.state==='fresh')await page.locator('.guide-card').getByRole('button',{name:'开始使用',exact:true}).click()
      else await page.keyboard.press('Escape')
      await page.locator('.first-guide').waitFor({state:'detached'})
      await page.waitForFunction(()=>scrollY===0&&document.body.style.overflow!=='hidden')
      assert.equal(await page.evaluate(()=>localStorage.getItem('trashvoid-onboarding-v1')),'done')
      assert.deepEqual(await page.evaluate(()=>window.guideActions),{scan:0,cleanup:0,inspect:0,ai:0})
    }
    await revealWorkspaceTools(page)
    await page.locator('.workspace-nav-links').getByRole('button',{name:'设置',exact:true}).click()
    assert.equal(await page.getByRole('button',{name:/新手指引/}).count(),0,'settings has no duplicate guide entry')
    await revealWorkspaceTools(page)
    await page.locator('.workspace-nav-links').getByRole('button',{name:'更多',exact:true}).click()
    // Waiting for the page itself keeps this assertion from racing the navigation
    // on a loaded machine, where the tools row is not rendered yet.
    await page.locator('.more-page').waitFor()
    const replay=page.locator('.more-tools').getByRole('button',{name:'新手指引',exact:true})
    await replay.waitFor()
    assert.equal(await replay.count(),1)
    assert.equal(await page.getByRole('button',{name:/新手指引/}).count(),1,'More is the only manual launcher')
    await replay.click()
    await page.getByText('新手指引 1 / '+targets.length,{exact:true}).waitFor()
    assert.equal(await page.locator('.guide-card').getByRole('heading',{name:'使用前请注意',exact:true}).count(),1,'manual replay includes the same disclaimer')
    await page.getByRole('button',{name:'跳过',exact:true}).click()
    await page.locator('.first-guide').waitFor({state:'detached'})
    assert.deepEqual(errors,[])
    console.log(JSON.stringify({passed:true,checks:['opening reference-only disclaimer and optional three-step order','function and action copy, no implementation/change notes','nine feature targets in sidebar order and one overview screen','the overview has no stale highlight or feature buttons','fresh/ready/empty states','missing drive fallback','Klein blue','short and narrow windows','keyboard, returning to the opening disclaimer, finish and Escape','scroll/overflow restored','More replay includes the disclaimer; no settings entry','no file or AI actions'],output}))
  }finally{await browser.close();await server.close()}
}
run().catch(error=>{console.error(error);process.exitCode=1})
