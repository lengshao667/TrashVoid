const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { createServer } = require('vite')
const { fileMenu, fileAction, localRecognition, aiRecognition } = require('./fixtures/file-menu.cjs')
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'C:/Users/qsrgu/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright')

async function run() {
  const output = await fs.mkdtemp(path.join(os.tmpdir(), 'tv-file-workflows-'))
  const server = await createServer({ cacheDir: path.join(output, 'cache'), server: { host: '127.0.0.1', port: 0, watch: null }, plugins: [{
    name: 'file-workflow-fixture', configureServer(server) {
      server.middlewares.use('/__file-workflow', async (req, res) => {
        const html = `<html><head><meta charset="utf-8"></head><body><div id="fixture"></div><script type="module">
import {createApp,h,ref} from 'vue';import ElementPlus from 'element-plus';import 'element-plus/dist/index.css';import '/src/styles.css';
import Advanced from '/src/views/AdvancedView.vue';import Search from '/src/views/SearchView.vue';import Space from '/src/views/SpaceView.vue';import Inspector from '/src/components/FileInspector.vue';import Residue from '/src/components/UninstallResiduePanel.vue';import LocalButton from '/src/components/LocalExplainButton.vue';
const mode=new URLSearchParams(location.search).get('mode'),state=window.workflowFixture={inspections:[],previews:0,aiCalls:0,aiEnabled:false,opened:0,deleteCalls:[],recoveryIds:[],locationFail:false,locationFalse:false,deleteFail:false,deferLocal:false,localFail:false};let filesChanged=()=>{};
const file={id:'fixture-file',name:'test.tmp',path:'C:\\\\FixtureOnly\\\\test.tmp',kind:'file',bytes:200000000,canDelete:true,roleKind:'personal-data',risk:'safe',ruleId:'fixture.cache',ruleLabel:'测试缓存',what:'这是本地识别的测试文件。',plainSummary:'这是本地识别的测试文件。',impact:'删除后这份副本会从原位置移走。',action:'trash-after-confirm',itemType:'file',preferenceKey:'test'};
const protectedFile={...file,id:'protected',name:'protected.sys',path:'C:\\\\Windows\\\\System32\\\\protected.sys',canDelete:false,roleKind:'system-data',reason:'Windows 文件受保护，请通过系统功能管理。',actionLabel:'受保护'};
const drive={letter:'C:',usedBytes:300000000,totalGb:256,usedGb:100};
const preview={token:'residue-token',name:'测试应用',warnings:[],items:[{id:file.id,name:file.name,target:file.path,kind:'file',bytes:file.bytes,selectable:true,reason:'已核对的卸载残留。'}]};
window.addEventListener('trashvoid-open-recovery',e=>state.recoveryIds.push(e.detail?.id));
window.trashVoidAPI={aiSettings:async()=>({enabled:state.aiEnabled,autoExplain:false}),onFilesChanged:callback=>{filesChanged=callback;return()=>{}},inspectFile:async target=>{state.inspections.push(target);if(state.deferLocal)return new Promise(resolve=>state.localResolve=resolve);if(state.localFail)throw Error('本地读取失败，请重试');const result={...(target.includes('protected')?protectedFile:file),path:target,name:target.endsWith('second.tmp')?'second.tmp':file.name};state.lastInspection=result;return result},
aiPreview:async()=>({objectType:'文件',kind:'personal-data',preserve:false,localDescription:file.what,pathShape:'<系统盘>\\\\<目录>\\\\<文件>'}),describeApplication:async()=>{state.previews++;return{objectType:'应用',software:'测试应用',softwarePurposeSummary:'这是本地登记的测试应用。'}},
assistantRecognize:async (_id,target)=>{state.aiCalls++;state.assistantTarget=target;if(target.kind==='category')return{text:'这是可重新生成的缓存。'};return new Promise(resolve=>state.aiResolve=resolve)},
cancelAssistantRecognition:async id=>{state.cancelledAssistant=id},
aiAnalyze:()=>{state.aiCalls++;return new Promise(resolve=>state.aiResolve=resolve)},aiAnalyzeApplication:()=>{state.aiCalls++;return new Promise(resolve=>state.aiResolve=resolve)},
showItemInFolder:async()=>{state.opened++;if(state.locationFail)throw Error('测试位置打开失败');return !state.locationFalse},openRecycleBin:async()=>{state.opened++;return true},
getApplicationInventory:async()=>({phase:'complete',items:[{id:'app',name:'测试应用',location:file.path,bytes:file.bytes,publisher:'测试发布者',identityVerified:true,uninstallAvailable:false}]}),getApplicationDetails:async()=>({items:[]}),
findLargeFiles:async()=>({token:'large-token',items:[file,protectedFile],scannedFiles:2}),cancelAdvancedScan:async()=>true,findDuplicates:async()=>({token:'duplicates',groups:[{id:'dup',name:file.name,files:[file.path,file.path+'.copy'],copies:[file,{...file,id:'copy',path:file.path+'.copy'}],bytes:file.bytes,count:2}]}),
searchLocal:async()=>({items:[file,protectedFile],checked:2}),cancelSearch:async()=>true,onSearchProgress:()=>()=>{},onCleanupProgress:()=>()=>{},onResidueProgress:()=>()=>{},
trashLargeFile:async(token,id)=>{if(state.deleteFail)throw Error('测试删除失败，原文件保留');state.deleteCalls.push(id);return{success:true}},trashSearch:async id=>{if(state.deleteFail)throw Error('测试删除失败，原文件保留');state.deleteCalls.push(id);filesChanged();return{success:true}},trashInspectedFile:async id=>{if(state.deleteFail)throw Error('测试删除失败，原文件保留');state.deleteCalls.push(id);return{success:true}},
cleanUninstallResidue:async(token,ids)=>{if(state.deleteFail)throw Error('测试删除失败，原文件保留');state.deleteCalls.push(...ids);return{cleaned:ids.length,skipped:0,backupId:'captured-backup',results:ids.map(id=>({name:id,message:'已放入回收站。'}))}}};
const target=ref(file.path),residue=ref(preview);window.changeLocalTarget=value=>target.value=value;window.changeTrashTarget=()=>{if(mode==='search')file.path='C:/FixtureOnly/changed.tmp';else if(state.lastInspection)state.lastInspection.path='C:/FixtureOnly/changed.tmp'};
let View,props={};if(mode==='search')View=Search;else if(mode.startsWith('space')){View=Space;props={drive:'C:',capacitySnapshot:{drive,roots:[{...file,files:1,summary:file.what}],bytes:file.bytes,files:1,issues:[],unreadable:0,linksSkipped:0}}}else if(mode==='inspector'){View=Inspector;props={initialPath:file.path}}else if(mode==='residue')View=Residue;else if(mode==='local')View=LocalButton;else if(mode==='category'){View=LocalButton;props={path:file.path,category:{name:'浏览器缓存',bytes:2048,reason:'浏览器会按需重新生成。'}}}else{View=Advanced;props={initialFeature:mode==='apps'?'apps':mode==='duplicates'?'duplicates':'large'}}
createApp({render:()=>mode==='local'?h(View,{path:target.value}):mode==='residue'?h(View,{preview:residue.value,onRescan:()=>{residue.value={...preview,token:'new-token',items:[]}}}):h(View,props)}).use(ElementPlus).mount('#fixture');
</script></body></html>`
        res.setHeader('Content-Type', 'text/html;charset=utf-8')
        res.end(await server.transformIndexHtml('/__file-workflow', html))
      })
    }
  }] })
  await server.listen()
  const browser = await chromium.launch({ channel: 'msedge', headless: true }), checks = []
  const url = 'http://127.0.0.1:' + server.httpServer.address().port + '/__file-workflow?mode='
  async function fixture(mode) {
    const page = await browser.newPage({ viewport: { width: 1180, height: 800 } }), errors = []
    page.setDefaultTimeout(12000); page.on('pageerror', e => errors.push(e.message))
    page.setDefaultNavigationTimeout(45000)
    await page.goto(url + mode)
    if (['search', 'large', 'duplicates'].includes(mode)) {
      if (mode !== 'search') await page.getByRole('button', { name: '开始扫描', exact: true }).click()
    }
    let bar
    if (mode === 'search') { await page.locator('form').getByRole('button', { name: '搜索', exact: true }).click(); bar = page.locator('.search-result').filter({ hasText: 'test.tmp' }).first() }
    else if (mode === 'space-directory') bar = page.locator('.directory-list .data-row').first()
    else if (mode === 'apps') { await page.locator('.application-expand').first().click(); bar = page.locator('.application-actions') }
    else if (mode === 'duplicates') bar = page.locator('.duplicate-group .data-actions').first()
    else if (mode === 'inspector') bar = page.locator('.inspector-actions')
    else if (mode === 'residue') bar = page.locator('.residue-delete').first()
    else bar = page.locator('.large-file-entry').filter({ hasText: 'test.tmp' }).first()
    if (mode !== 'local' && mode !== 'category') await bar.waitFor()
    return { page, bar, errors }
  }
  try {
    for (const mode of ['search', 'large', 'duplicates', 'apps', 'space-directory']) {
      const { page, bar, errors } = await fixture(mode)
      const targetBar = bar
      const dialog = await localRecognition(page, targetBar, mode === 'apps' ? '分析' : '识别')
      await page.waitForFunction(() => window.workflowFixture.aiCalls === 1)
      assert.ok(await dialog.getByText(/正在识别/).isVisible())
      if (mode === 'large') {
        for (const width of [1180, 620, 390]) { await page.setViewportSize({ width, height: 800 }); assert.ok(await dialog.evaluate(el => el.getBoundingClientRect().right <= innerWidth + 1)); await page.screenshot({ path: path.join(output, 'local-' + width + '.png') }) }
      }
      await dialog.getByRole('button', { name: '知道了', exact: true }).click()
      assert.deepEqual(errors, [], mode); checks.push(mode + '-starts-AI-with-one-click')
      await page.close()
    }
    for (const mode of ['search', 'large', 'space-directory', 'inspector']) {
      const { page, bar, errors } = await fixture(mode)
      for (const kind of ['locationFail', 'locationFalse']) {
        await page.evaluate(key => { window.workflowFixture.locationFail = false; window.workflowFixture.locationFalse = false; window.workflowFixture[key] = true }, kind)
        if (mode === 'inspector') await bar.getByRole('button', { name: '位置', exact: true }).click()
        else await fileAction(page, bar, '位置')
        await page.locator('.el-message__content,[role=alert]').filter({ hasText: /失败|无法打开/ }).first().waitFor()
      }
      assert.deepEqual(errors, [], mode); checks.push(mode + '-location-error-and-false')
      await page.close()
    }
    for (const mode of ['search', 'large']) {
      const { page, bar, errors } = await fixture(mode)
      await fileAction(page, bar, mode === 'residue' ? '删除 test.tmp' : '删除（移入回收站）')
      const confirm = page.getByRole('dialog', { name: '确认删除文件', exact: true })
      assert.match(await confirm.textContent(), /目标：.*test\.tmp.*位置：.*FixtureOnly.*影响：.*回收站/s)
      assert.equal((await page.evaluate(() => window.workflowFixture.deleteCalls)).length, 0)
      await confirm.getByRole('button', { name: '取消', exact: true }).click()
      assert.equal((await page.evaluate(() => window.workflowFixture.deleteCalls)).length, 0)
      await fileAction(page, bar, mode === 'residue' ? '删除 test.tmp' : '删除（移入回收站）')
      await confirm.getByRole('button', { name: '移入回收站', exact: true }).click()
      await page.getByRole('button', { name: '查看回收站', exact: true }).waitFor()
      assert.equal((await page.evaluate(() => window.workflowFixture.deleteCalls)).length, 1)
      if (mode === 'residue') { await page.getByRole('button', { name: '恢复记录', exact: true }).click(); assert.deepEqual(await page.evaluate(() => window.workflowFixture.recoveryIds), ['captured-backup']) }
      else { await page.getByRole('button', { name: '查看回收站', exact: true }).click(); assert.equal(await page.evaluate(() => window.workflowFixture.opened), 1) }
      assert.deepEqual(errors, [], mode); checks.push(mode + '-same-trash-confirmation-and-feedback')
      await page.close()
    }
    for (const mode of ['search', 'large']) {
      const { page, bar, errors } = await fixture(mode)
      await page.evaluate(() => { window.workflowFixture.deleteFail = true })
      await fileAction(page, bar, mode === 'residue' ? '删除 test.tmp' : '删除（移入回收站）')
      await page.getByRole('dialog', { name: '确认删除文件', exact: true }).getByRole('button', { name: '移入回收站', exact: true }).click()
      await page.locator('.el-message__content,[role=alert]').filter({ hasText: '测试删除失败' }).first().waitFor()
      assert.equal(await page.locator('.file-action-feedback').count(), 0, 'failure never gives a successful recycle notification')
      assert.deepEqual(await page.evaluate(() => window.workflowFixture.deleteCalls), [])
      assert.deepEqual(errors, []); checks.push(mode + '-failed-delete-retains-file')
      await page.close()
    }
    {
      const { page, errors } = await fixture('residue')
      const menu = await fileMenu(page, page.locator('.residue-row').first())
      assert.equal(await menu.getByRole('button', { name: /删除|回收站/ }).count(), 0, 'residue rows delete through the selection bar')
      await menu.getByRole('button', { name: '识别', exact: true }).waitFor()
      await page.keyboard.press('Escape')
      assert.deepEqual(errors, []); checks.push('residue-row-menu-offers-location-and-recognition-only')
      await page.close()
    }
    for (const mode of ['search']) {
      const { page, bar, errors } = await fixture(mode)
      await fileAction(page, bar, '删除（移入回收站）')
      const dialog = page.getByRole('dialog', { name: '确认删除文件', exact: true })
      await page.evaluate(() => window.changeTrashTarget())
      await dialog.getByRole('button', { name: '移入回收站', exact: true }).click()
      assert.deepEqual(await page.evaluate(() => window.workflowFixture.deleteCalls), [], 'a changed confirmation target cannot be deleted')
      assert.deepEqual(errors, []); checks.push(mode + '-changed-target-blocked')
      await page.close()
    }
    {
      const { page, errors } = await fixture('local')
      await page.evaluate(() => { window.workflowFixture.deferLocal = true })
      await page.getByRole('button', { name: '识别', exact: true }).click()
      await page.waitForFunction(() => !!window.workflowFixture.localResolve)
      await page.evaluate(() => { window.workflowFixture.deferLocal = false; window.changeLocalTarget('C:/FixtureOnly/second.tmp') })
      await page.getByRole('button', { name: '识别', exact: true }).click()
      const dialog = page.getByRole('dialog', { name: '文件识别', exact: true })
      await dialog.locator('.local-heading h3').filter({ hasText: 'second.tmp' }).waitFor()
      await page.evaluate(() => window.workflowFixture.localResolve({ name: 'OLD LOCAL TARGET', what: 'OLD LOCAL ANSWER', path: 'C:/FixtureOnly/old.tmp' }))
      await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))))
      assert.equal(await page.getByText('OLD LOCAL TARGET', { exact: true }).count(), 0)
      await dialog.getByRole('button', { name: '知道了', exact: true }).click()
      await page.evaluate(() => { window.workflowFixture.localFail = true })
      await page.getByRole('button', { name: '识别', exact: true }).click()
      await dialog.getByRole('alert').waitFor()
      await page.evaluate(() => { window.workflowFixture.localFail = false })
      await dialog.getByRole('button', { name: '重试', exact: true }).click()
      await dialog.locator('.local-heading').waitFor()
      assert.deepEqual(errors, []); checks.push('late-local-result-ignored', 'local-retry-without-AI')
      await page.close()
    }
    {
      const { page, errors } = await fixture('category')
      await page.evaluate(() => { window.workflowFixture.localFail = true })
      await page.getByRole('button', { name: '识别', exact: true }).click()
      const dialog = page.getByRole('dialog', { name: '文件识别', exact: true })
      await dialog.getByText('浏览器缓存', { exact: true }).waitFor()
      assert.deepEqual(await page.evaluate(() => window.workflowFixture.inspections), [])
      assert.ok(await dialog.getByRole('button', { name: '位置', exact: true }).isVisible())
      await page.evaluate(() => { window.workflowFixture.aiEnabled = true })
      const ai = dialog.getByRole('region', { name: 'AI 助手识别', exact: true })
      await ai.getByText('这是可重新生成的缓存。').waitFor()
      assert.deepEqual(await page.evaluate(() => window.workflowFixture.assistantTarget), {
        kind: 'category', name: '浏览器缓存', description: '浏览器会按需重新生成。'
      })
      assert.deepEqual(await page.evaluate(() => window.workflowFixture.inspections), [])
      assert.deepEqual(errors, []); checks.push('cleanup-category-passes-only-label-and-description')
      await page.close()
    }
    const { page, bar, errors } = await fixture('large')
    const protectedMenu = await fileMenu(page, page.locator('.large-file-entry').filter({ hasText: 'protected.sys' }))
    assert.equal(await protectedMenu.getByRole('button', { name: '删除（移入回收站）', exact: true }).count(), 0)
    await page.keyboard.press('Escape')
    await page.evaluate(() => { window.workflowFixture.aiEnabled = true })
    const dialog = await aiRecognition(page, bar)
    await page.waitForFunction(() => !!window.workflowFixture.aiResolve)
    assert.equal(await page.locator('.large-file-entry').count(), 2, 'AI stays on the current page')
    await dialog.getByRole('button', { name: '取消', exact: true }).click()
    assert.ok(await page.evaluate(() => window.workflowFixture.cancelledAssistant))
    await page.evaluate(() => window.workflowFixture.aiResolve({ text: 'OLD-CLOSED-DIALOG-ANSWER', sources: [] }))
    await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))))
    assert.equal(await page.locator('.assistant-result').count(), 0)
    assert.deepEqual(errors, []); checks.push('protected-delete-disabled', 'closed-AI-ignored', 'no-dashboard-jump')
    await page.close()
    console.log(JSON.stringify({ passed: true, checks, actualFileOperations: 0, externalModelCalls: 0, output }))
  } finally { await browser.close(); await server.close() }
}
run().catch(error => { console.error(error); process.exitCode = 1 })
