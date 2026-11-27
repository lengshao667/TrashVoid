const { revealWorkspaceTools } = require('./fixtures/workspace-nav.cjs')
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { createServer } = require('vite')
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'C:/Users/qsrgu/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright')
const { createFileInspector } = require('../electron/file-inspector')
const { createAiService } = require('./fixtures/legacy-ai-service.cjs')

async function run() {
  const targets=process.argv.slice(2)
  if(targets.length!==3||targets.some(target=>!path.isAbsolute(target)))throw Error('Pass the three explicit local file paths; this is a read-only test')
  const output=await fs.mkdtemp(path.join(os.tmpdir(),'tv-storage-explanations-'))
  const inspector=createFileInspector({listRegisteredApps:async()=>[],trashItem:()=>assert.fail('No real trash')})
  const {coreAdvice,corePurpose}=await import('../src/utils/core-explanation.mjs')
  const ai=createAiService({directory:output})
  const before=await Promise.all(targets.map(target=>fs.stat(target)))
  const items=[]
  for(const target of targets){
    const item=await inspector.inspect(target,1),features=await ai.preview(target)
    assert.equal(item.canDelete,false);assert.equal(features.localDescription,item.what)
    items.push(item)
  }
  const server=await createServer({cacheDir:path.join(output,'vite-cache'),server:{host:'127.0.0.1',port:0}});await server.listen()
  const browser=await chromium.launch({channel:'msedge',headless:true})
  try {
    const page=await browser.newPage({viewport:{width:1180,height:900}});page.setDefaultTimeout(12000)
    const errors=[];page.on('pageerror',error=>errors.push(error.message))
    await page.addInitScript(({items})=>{
      localStorage.setItem('trashvoid-onboarding-v1','done')
      window.storageActions={scan:0,trash:0,ai:0}
      window.trashVoidAPI={listDrives:async()=>[{letter:'C:',usedGb:1,totalGb:2}],loadScanCache:async()=>null,
        getApplicationInventory:async()=>({items:[]}),aiSettings:async()=>({enabled:false}),
        inspectFile:async target=>{const item=items.find(item=>item.path.toLowerCase()===target.toLowerCase());if(!item)throw Error('Test path outside scope');return structuredClone(item)},
        scanDrive:async()=>{window.storageActions.scan++;throw Error('No scan allowed')},
        trashInspectedFile:async()=>{window.storageActions.trash++;throw Error('No trash allowed')},
        aiAutoExplain:async()=>{window.storageActions.ai++;throw Error('No model request allowed')}}
    },{items})
    await page.goto('http://127.0.0.1:'+server.httpServer.address().port)
    await revealWorkspaceTools(page)
    await page.getByRole('button', { name: '文件识别', exact: true }).click()
    for(const [index,item] of items.entries()){
      await page.locator('.inspector-inputs input').fill(item.path)
      await page.getByRole('button',{name:'看用途',exact:true}).click()
      await page.locator('.inspector-result').getByText(item.name,{exact:true}).waitFor()
      assert.equal((await page.locator('.inspector-purpose').innerText()).trim(),corePurpose(item.what))
      assert.equal((await page.locator('.inspector-advice .copy-label').filter({ hasText: /^建议$/ }).innerText()).trim(),'建议')
      assert.ok((await page.locator('.inspector-advice').filter({ has: page.getByText('建议', { exact: true }) }).innerText()).includes(coreAdvice(item)))
      assert.match(coreAdvice(item),/^(?:不能|暂不)/)
      assert.deepEqual(await page.locator('.inspector-actions').getByRole('button').allTextContents(), ['位置'])
      await page.keyboard.press('Escape')
      for(const viewport of [{width:1180,height:900},{width:960,height:600}]){
        await page.setViewportSize(viewport)
        const clipped=await page.locator('.inspector-result').evaluate(el=>[...el.querySelectorAll('p')].some(item=>item.scrollWidth>item.clientWidth+2||item.scrollHeight>item.clientHeight+2))
        assert.equal(clipped,false)
        await page.locator('.inspector-result').screenshot({path:path.join(output,'file-'+index+'-'+viewport.width+'.png')})
      }
    }
    assert.deepEqual(await page.evaluate(()=>window.storageActions),{scan:0,trash:0,ai:0})
    assert.deepEqual(errors,[])
    for(const [index,target] of targets.entries()){
      const after=await fs.stat(target)
      assert.equal(after.size,before[index].size);assert.equal(after.mtimeMs,before[index].mtimeMs)
    }
    console.log(JSON.stringify({passed:true,liveFilesMetadataOnly:true,checks:['local and AI preview share the role','real Vue rendering keeps complete purpose and a conservative cleaning conclusion','protected data has no recycle action','short-window wrapping','no scan/delete/model request','original files unchanged'],output}))
  }finally{await browser.close();await server.close()}
}
run().catch(error=>{console.error(error);process.exitCode=1})
