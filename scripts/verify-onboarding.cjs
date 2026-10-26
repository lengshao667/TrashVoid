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
          assert.match(await card.innerText(),/等待时显示小游戏.*关闭后只显示加载进度/s)
          await page.screenshot({path:path.join(output,scenario.state+'-settings-'+scenario.width+'x'+scenario.height+'.png')})
        }
        if(steps[index].overview){
          await page.waitForFunction(()=>document.querySelectorAll('.guide-highlight,.guide-arrow line').length===0)
          assert.equal(await card.locator('.guide-start-list li').count(),steps[index].routes.length)
          if(target==='welcome'){
            assert.match(await card.innerText(),/用途说明.*清理建议.*AI 解释.*仅供参考.*不准确或不完整.*自行确认.*先保留.*先备份/s)
            assert.equal(await card.getByRole('heading',{name:'推荐使用顺序',exact:true}).count(),1)
            assert.equal(await card.locator('ol.guide-start-list').count(),1)
            assert.deepEqual(await card.locator('.guide-route-heading span').allTextContents(),['新手指引','设置 → AI','空间 → 清理建议','卸载残留','更多 → 冷门技巧'])
            assert.match(await card.locator('.guide-start-list').innerText(),/可选.*可能收费.*不配置.*本地说明.*先选择文件夹或磁盘范围.*开始统计.*仍占空间.*个人设置先保留/s)
            assert.equal(await card.getByRole('button',{name:'上一步',exact:true}).isDisabled(),true)
            assert.deepEqual(await page.evaluate(()=>window.guideActions),{scan:0,cleanup:0,inspect:0,ai:0})
          }else if(target==='start'){
            assert.match(await card.innerText(),/日常清理.*搜索.*空间.*磁盘监管.*应用.*重复文件.*大文件.*冷门技巧/s)
            assert.match(await card.innerText(),/保留的一份.*确认不用.*适用条件/s)
            const leftoversRoute=card.locator('.guide-start-list li').filter({hasText:'卸载残留'})
            assert.match(await leftoversRoute.innerText(),/卸载后留下.*先查看残留.*检查旧目录.*归属不明.*保留/s)
          }else{
            assert.match(await card.innerText(),/当前页面.*AI 进一步识别.*配置并授权.*名称.*完整位置.*取消.*不会删除.*清理恢复记录.*不会重装应用.*灰色删除按钮.*不要绕过系统保护/s)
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
          await card.getByText(steps[index].note,{exact:true}).waitFor()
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
          if(target==='actions')await body.evaluate(el=>{el.scrollTop=el.scrollHeight})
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
          assert.equal(await card.locator('#first-guide-text').innerText(),'日常清理用来处理缓存和临时文件。')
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
        if(target==='monitor')assert.match(await card.innerText(),/增加.*增加时间段.*先选择.*文件夹.*检查此范围.*第一次.*下次检查相同文件夹.*不会在后台自动扫描/s)
        if(target==='leftovers')assert.match(await card.innerText(),/卸载后留下.*缓存.*遗漏.*确认不用.*个人设置.*保留/s)
        if(target==='settings')assert.match(await card.innerText(),/开启定期清理.*设定的时间.*自动清理部分.*配置 AI.*查找资料.*文件和应用的用途/s)
        assert.doesNotMatch(await card.innerText(),/程序自身信息|配套文件|更新标记|关闭再开启|改进方案/)
        if(target==='inspect'||target==='settings')await page.screenshot({path:path.join(output,scenario.state+'-'+target+'-'+scenario.width+'x'+scenario.height+'.png'),fullPage:false})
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
    await page.locator('.workspace-nav-links').getByRole('button',{name:'设置',exact:true}).click()
    assert.equal(await page.getByRole('button',{name:/新手指引/}).count(),0,'settings has no duplicate guide entry')
    await page.locator('.workspace-nav-links').getByRole('button',{name:'更多',exact:true}).click()
    const replay=page.locator('.more-tools').getByRole('button',{name:'新手指引',exact:true})
    assert.equal(await replay.count(),1)
    assert.equal(await page.getByRole('button',{name:/新手指引/}).count(),1,'More is the only manual launcher')
    await replay.click()
    await page.getByText('新手指引 1 / '+targets.length,{exact:true}).waitFor()
    assert.equal(await page.locator('.guide-card').getByRole('heading',{name:'使用前请注意',exact:true}).count(),1,'manual replay includes the same disclaimer')
    await page.getByRole('button',{name:'跳过',exact:true}).click()
    await page.locator('.first-guide').waitFor({state:'detached'})
    assert.deepEqual(errors,[])
    console.log(JSON.stringify({passed:true,checks:['opening reference-only disclaimer and optional five-step order','function and action copy, no implementation/change notes','13 current feature targets and three overview screens','four shared workflows; seven goal-to-entry mappings','all three overviews have no stale highlight or feature buttons','fresh/ready/empty states','missing drive fallback','Klein blue','short and narrow windows','keyboard, returning to the opening disclaimer, finish and Escape','scroll/overflow restored','More replay includes the disclaimer; no settings entry','no file or AI actions'],output}))
  }finally{await browser.close();await server.close()}
}
run().catch(error=>{console.error(error);process.exitCode=1})
