const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { createServer } = require('vite')
const { fileAction } = require('./fixtures/file-menu.cjs')
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'C:/Users/qsrgu/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright')

async function run() {
  const output = await fs.mkdtemp(path.join(os.tmpdir(), 'tv-scan-progress-'))
  const server = await createServer({ cacheDir: path.join(output, 'cache'), server: { host: '127.0.0.1', port: 0, watch: null }, plugins: [{
    name: 'scan-progress-fixture', configureServer(server) {
      server.middlewares.use('/__scan-progress', async (_req, res) => {
        const html = `<html><head><meta charset="utf-8"></head><body><div id="fixture"></div><script type="module">
import {createApp,h,ref} from 'vue';import ElementPlus from 'element-plus';import 'element-plus/dist/index.css';import '/src/styles.css';
import Progress from '/src/components/ScanProgress.vue';import Dashboard from '/src/views/DashboardView.vue';import Advanced from '/src/views/AdvancedView.vue';import Monitor from '/src/views/DiskMonitorView.vue';import Leftovers from '/src/views/LeftoversView.vue';import Space from '/src/views/SpaceView.vue';import Search from '/src/views/SearchView.vue';import Inspector from '/src/components/FileInspector.vue';import Local from '/src/components/LocalExplainButton.vue';import Uninstall from '/src/components/ApplicationUninstallDialog.vue';
const mode=new URLSearchParams(location.search).get('mode'),percentage=ref(null),state=window.scanFixture={pending:{},callbacks:{},mutations:0};
const hold=(key,result)=>new Promise((resolve,reject)=>state.pending[key]={finish:value=>resolve(value??result),fail:()=>reject(Error('测试扫描失败，原文件不变。'))});
window.finishScan=(key,value)=>state.pending[key].finish(value);window.failScan=key=>state.pending[key].fail();window.setPercentage=value=>percentage.value=value;state.emitted=[];
const drive={letter:'C:',usedGb:1,totalGb:2,usedBytes:1000,freeBytes:1000},folder={id:'folder',name:'测试文件夹',path:'C:/FixtureOnly/Folder',kind:'folder',bytes:1000,folderBytes:1000,canDelete:false,what:'测试目录。',hasChildren:true,files:2};
const capacity={drive,capacityToken:'capacity',roots:[folder],bytes:1000,files:2,issues:[],scannedAt:new Date().toISOString(),unreadable:0,linksSkipped:0};
window.trashVoidAPI={aiSettings:async()=>({enabled:false}),onAiSettingsChanged:()=>()=>{},onFilesChanged:cb=>{state.callbacks.files=cb;return()=>{}},
scanDrive:(_drive,id)=>{state.scanId=id;return hold('daily',{drive,cleanupGroups:[],scanToken:'daily'})},onScanProgress:cb=>{state.callbacks.daily=cb;return()=>{}},cancelScan:async()=>state.pending.daily.finish(),
findLargeFiles:()=>hold('large',{items:[],scannedFiles:4,token:'large'}),findDuplicates:()=>hold('duplicates',{groups:[],scannedFiles:4,token:'duplicates'}),cancelAdvancedScan:async()=>true,
getRecycleBinInfo:()=>hold('recycle',{count:0,bytes:0,eligibleCount:0,eligibleBytes:0}),getReportData:()=>hold('report',{drive:'C:',generatedAt:new Date().toISOString(),largeFiles:[],duplicates:[]}),
getApplicationInventory:()=>hold('inventory',{items:[{id:'app',name:'测试应用',bytes:1000}],phase:'basic'}),getApplicationDetails:()=>hold('apps',{items:[{id:'app',name:'测试应用',bytes:1000}]}),
diskMonitorReport:async()=>({drive:'C:',enabled:false,recorded:false,groups:[],phase:'idle',files:0}),onDiskMonitorChanged:cb=>{state.callbacks.monitor=cb;return()=>{}},diskMonitorCheck:()=>{state.callbacks.monitor({drive:'C:',phase:'checking',files:293});return hold('monitor',{phase:'idle'})},cancelDiskMonitor:async()=>state.pending.monitor.finish(),
uninstallResidueHistory:async()=>({records:[{id:'history',name:'测试应用',installed:false,removedAt:Date.now()}]}),inspectUninstallHistory:()=>hold('residue',{name:'测试应用',token:'residue',items:[],warnings:[]}),findLeftovers:()=>hold('old',{items:[],warnings:[]}),
scanCapacity:(_drive,id)=>{state.capacityId=id;return hold('capacity',capacity)},onCapacityProgress:cb=>{state.callbacks.capacity=cb;return()=>{}},cancelCapacity:async()=>state.pending.capacity?.finish(),getCapacityChildren:()=>hold('directory',{children:[],totalChildren:0}),
searchLocal:()=>hold('search',{items:[],checked:5}),onSearchProgress:cb=>{state.callbacks.search=cb;return()=>{}},cancelSearch:async()=>state.pending.search.finish(),
inspectFile:()=>hold('inspect',folder),onFolderSizeProgress:cb=>{state.callbacks.folder=cb;return()=>{}},measureInspectedFolder:()=>hold('folderSize',{bytes:1000,partial:false,cancelled:false,unreadableCount:0,skipped:0}),cancelFolderSize:async()=>state.pending.folderSize.finish({bytes:1000,partial:true,cancelled:true}),
prepareApplicationUninstall:async()=>({available:true,name:'测试应用',token:'uninstall',description:'测试卸载入口。'}),executeApplicationUninstall:async()=>({id:'job',state:'removed',message:'测试完成',canInspectRemainder:true}),applicationUninstallRemainder:()=>hold('remainder',{items:[],warnings:[],token:'remainder'}),
trashInspectedFile:async()=>{state.mutations++;throw Error('No real deletion is permitted')}};
let View,props={};if(mode==='contract')View=Progress;else if(mode==='daily'){View=Dashboard;props={drives:[drive],drive:'C:'}}else if(['large','duplicates','apps','recycle','reports'].includes(mode)){View=Advanced;props={initialFeature:mode,drive:'C:'}}else if(mode==='monitor')View=Monitor;else if(mode==='leftovers')View=Leftovers;else if(mode==='space'||mode==='directory'){View=Space;props={drive:'C:',capacitySnapshot:mode==='directory'?capacity:null}}else if(mode==='search')View=Search;else if(mode==='inspector')View=Inspector;else if(mode==='local'){View=Local;props={path:folder.path}}else if(mode==='uninstall')View=Uninstall;
createApp({render:()=>h(View,mode==='contract'?{percentage:percentage.value,label:'正在扫描文件',detail:'已检查 20 个文件'}:{...props,onScanDone:value=>state.emitted.push(['daily',value]),onCapacityDone:value=>state.emitted.push(['capacity',value])})}).use(ElementPlus).mount('#fixture');window.scanFixtureMounted=true;
</script></body></html>`
        res.setHeader('Content-Type', 'text/html; charset=utf-8')
        res.end(await server.transformIndexHtml('/__scan-progress', html))
      })
    }
  }] })
  await server.listen()
  const browser = await chromium.launch({ channel: 'msedge', headless: true }), checks = []
  const url = 'http://127.0.0.1:' + server.httpServer.address().port + '/__scan-progress?mode='
  async function fixture(mode) {
    const page = await browser.newPage({ viewport: { width: 1180, height: 800 } }), errors = []
    page.setDefaultTimeout(12000); page.on('pageerror', error => errors.push(error.message))
    page.setDefaultNavigationTimeout(45000)
    await page.goto(url + mode); await page.waitForFunction(() => window.scanFixtureMounted)
    if (['large', 'duplicates', 'search', 'space', 'monitor', 'leftovers'].includes(mode)) {
      if (['large', 'duplicates'].includes(mode)) await page.getByRole('button', { name: '开始扫描', exact: true }).click()
    }
    return { page, errors }
  }
  async function pending(page, key) { await page.waitForFunction(key => Boolean(window.scanFixture.pending[key]), key) }
  async function unknown(page) {
    const bar = page.locator('.scan-progress-track').first()
    await bar.waitFor(); assert.equal(await bar.getAttribute('aria-valuenow'), null)
    assert.equal(await page.locator('.scan-progress-percent').count(), 0)
    assert.equal(await bar.evaluate(el => getComputedStyle(el).height), '5px')
    assert.equal(await bar.locator('.scan-progress-fill').evaluate(el => getComputedStyle(el).backgroundColor), 'rgb(0, 47, 167)')
  }
  async function finish(page, key) { await page.evaluate(key => window.finishScan(key), key) }
  async function waitingGame(page) {
    await page.locator('.loading-runner').waitFor()
    assert.equal(await page.locator('.runner-track.is-running').count(), 0, 'waiting alone never starts the game')
    await page.locator('.runner-control').click()
    await page.locator('.runner-track.is-running').waitFor()
  }
  async function clean(page, errors, name) {
    await page.waitForFunction(() => !document.querySelector('.scan-progress'))
    assert.deepEqual(errors, []); assert.equal(await page.evaluate(() => window.scanFixture.mutations), 0)
    checks.push(name); await page.close()
  }
  try {
    {
      const { page, errors } = await fixture('contract'); await unknown(page)
      for (const [input, expected] of [[0, 0], [70, 70], [100, 100], [-10, 0], [120, 100]]) {
        await page.evaluate(value => window.setPercentage(value), input)
        await page.waitForFunction(value => document.querySelector('[role="progressbar"]').getAttribute('aria-valuenow') === String(value), expected)
      }
      await page.evaluate(() => window.setPercentage(Number.NaN)); await unknown(page)
      await page.emulateMedia({ reducedMotion: 'reduce' })
      assert.equal(await page.locator('.scan-progress-fill').evaluate(el => getComputedStyle(el).animationName), 'none')
      for (const width of [1180, 620, 390]) {
        await page.setViewportSize({ width, height: 800 })
        assert.ok(await page.locator('.scan-progress').evaluate(el => el.getBoundingClientRect().right <= innerWidth + 1))
      }
      await page.screenshot({ path: path.join(output, 'unknown-narrow.png') })
      assert.deepEqual(errors, []); checks.push('known percentage, honest unknown state, shared styling and reduced motion'); await page.close()
    }
    for (const mode of ['large', 'duplicates']) {
      const { page, errors } = await fixture(mode); await pending(page, mode); await unknown(page)
      await waitingGame(page)
      assert.equal(await page.locator('.el-skeleton').count(), 0)
      await page.setViewportSize({ width: 390, height: 700 })
      await page.screenshot({ path: path.join(output, mode + '-pending.png') })
      await finish(page, mode); await clean(page, errors, mode + ' scan completion')
    }
    for (const mode of ['recycle', 'reports']) {
      const { page, errors } = await fixture(mode), key = mode === 'reports' ? 'report' : 'recycle'
      if (mode === 'reports') await page.getByRole('button', { name: '导出 HTML', exact: true }).click()
      await pending(page, key); await unknown(page); await finish(page, key)
      await clean(page, errors, mode + ' file statistics')
    }
    {
      const { page, errors } = await fixture('large'); await pending(page, 'large'); await unknown(page)
      await page.evaluate(() => window.failScan('large'))
      await page.getByText('分析没有完成', { exact: true }).waitFor()
      await clean(page, errors, 'failed scan stops without fake completion')
    }
    {
      const { page, errors } = await fixture('apps'); await pending(page, 'inventory'); await unknown(page)
      await waitingGame(page)
      await finish(page, 'inventory'); await pending(page, 'apps'); await unknown(page)
      assert.equal(await page.locator('.loading-runner').count(), 0, 'once apps are visible, enrichment does not keep the game')
      assert.match(await page.locator('.scan-progress').innerText(), /补充应用包/)
      await finish(page, 'apps'); await clean(page, errors, 'application registration and file enrichment')
    }
    {
      const { page, errors } = await fixture('monitor')
      await page.getByRole('button', { name: '记录起点', exact: true }).click(); await pending(page, 'monitor'); await unknown(page)
      await waitingGame(page)
      assert.match(await page.locator('.scan-progress').innerText(), /293 个文件/)
      await page.evaluate(() => window.scanFixture.callbacks.monitor({ drive: 'C:', phase: 'checking', scanPhase: '正在比较上次记录', files: 50, workDone: 50, workTotal: 200 }))
      await page.waitForFunction(() => document.querySelector('.scan-progress-track').getAttribute('aria-valuenow') === '25')
      await page.evaluate(() => window.scanFixture.callbacks.monitor({ drive: 'C:', phase: 'checking', scanPhase: '正在保存记录', files: 200 }))
      await unknown(page)
      assert.equal(await page.getByRole('heading', { name: '尚无磁盘记录', exact: true }).count(), 0)
      await page.getByRole('button', { name: '停止检查', exact: true }).click()
      await clean(page, errors, 'monitor live counts and stop without contradictory empty state')
    }
    for (const key of ['old', 'residue']) {
      const { page, errors } = await fixture('leftovers')
      await page.getByRole('button', { name: key === 'old' ? '检查旧目录' : '查看残留', exact: true }).click()
      await pending(page, key); await unknown(page); await finish(page, key)
      await clean(page, errors, key + ' residue check')
    }
    for (const mode of ['space', 'directory']) {
      const { page, errors } = await fixture(mode), key = mode === 'space' ? 'capacity' : 'directory'
      if (mode === 'space') await page.getByRole('button', { name: '开始统计', exact: true }).click()
      else {
        await page.locator('.directory-list .space-item-open').first().click()
      }
      await pending(page, key); await unknown(page)
      await waitingGame(page)
      if (mode === 'space') {
        await page.evaluate(() => window.scanFixture.callbacks.capacity({ scanId: window.scanFixture.capacityId, files: 42, directories: 3, bytes: 1000 }))
        assert.match(await page.locator('.scan-progress').innerText(), /42 个文件/)
      }
      await finish(page, key); await clean(page, errors, mode + ' metadata scan')
    }
    {
      const { page, errors } = await fixture('search'); await page.locator('form').getByRole('button', { name: '搜索', exact: true }).click()
      await pending(page, 'search'); await unknown(page)
      await waitingGame(page)
      await page.evaluate(() => window.scanFixture.callbacks.search({ phase: '正在搜索', checked: 51, found: 0 }))
      // The live count is printed once, inside the progress line; the status span
      // only carries the finished/hint state so the sentence never repeats.
      assert.equal(await page.locator('.search-status').count(), 0)
      assert.match(await page.locator('.scan-progress').innerText(), /51 个文件/)
      await page.evaluate(() => window.scanFixture.callbacks.search({ phase: '正在搜索文件', checked: 50, found: 0, workDone: 50, workTotal: 200 }))
      await page.waitForFunction(() => document.querySelector('.scan-progress-track').getAttribute('aria-valuenow') === '25')
      await page.evaluate(() => window.scanFixture.callbacks.search({ phase: '正在核对应用', checked: 200, found: 0 }))
      await unknown(page)
      await page.getByRole('button', { name: '停止', exact: true }).click()
      await clean(page, errors, 'search live counts and cancellation')
    }
    {
      const { page, errors } = await fixture('inspector')
      await page.getByRole('textbox', { name: '文件或文件夹完整路径' }).fill('C:/FixtureOnly/Folder')
      await page.getByRole('button', { name: '看用途', exact: true }).click(); await pending(page, 'inspect'); await unknown(page)
      await finish(page, 'inspect'); await pending(page, 'folderSize')
      assert.equal(await page.getByRole('button', { name: /完整统计文件夹大小|重新统计文件夹大小/ }).count(), 0, 'folder size starts automatically and the manual buttons are gone')
      await unknown(page)
      await page.evaluate(() => window.scanFixture.callbacks.folder({ id: 'folder', examined: 55, files: 52, folders: 3, bytes: 1000 }))
      assert.match(await page.locator('.scan-progress').innerText(), /55 项.*52 个文件/)
      await page.getByRole('button', { name: '取消统计', exact: true }).click()
      await clean(page, errors, 'inspection and full folder counts with cancellation')
    }
    {
      const { page, errors } = await fixture('local'); await page.getByRole('button', { name: '识别', exact: true }).click()
      await pending(page, 'inspect'); await unknown(page); await finish(page, 'inspect')
      await clean(page, errors, 'local explanation reads')
    }
    {
      const { page, errors } = await fixture('uninstall')
      await page.evaluate(() => window.dispatchEvent(new CustomEvent('trashvoid-uninstall-request', { detail: { name: '测试应用', reference: { source: 'applications', id: 'app' } } })))
      await page.getByRole('button', { name: '开始卸载', exact: true }).click(); await pending(page, 'remainder'); await unknown(page)
      await finish(page, 'remainder'); await clean(page, errors, 'post-uninstall file inspection')
    }
    {
      const { page, errors } = await fixture('daily'); await page.getByRole('button', { name: '重新审查', exact: true }).click(); await pending(page, 'daily')
      await page.evaluate(() => window.scanFixture.callbacks.daily({ scanId: window.scanFixture.scanId, progress: 70, phase: '正在统计：Videos' }))
      await page.waitForFunction(() => document.querySelector('.daily-progress').getAttribute('aria-valuenow') === '70')
      await page.waitForFunction(() => {
        const track = document.querySelector('.daily-progress').getBoundingClientRect()
        const fill = document.querySelector('.daily-progress span').getBoundingClientRect()
        return Math.abs(fill.width / track.width - .7) < .01
      })
      assert.match(await page.locator('.daily-status').innerText(), /正在统计：Videos 70%/, 'the status line carries the real percentage')
      assert.equal(await page.locator('.primary-clean').getAttribute('aria-label'), '正在扫描…', 'the scan does not take over the cleanup button')
      await page.screenshot({ path: path.join(output, 'daily-70.png') }); await finish(page, 'daily')
      await clean(page, errors, 'daily real percentage in one place only')
    }
    for (const mode of ['daily', 'space', 'search']) {
      const { page, errors } = await fixture(mode), key = mode === 'space' ? 'capacity' : mode
      if (mode === 'daily') await page.getByRole('button', { name: '重新审查', exact: true }).click()
      else if (mode === 'space') await page.getByRole('button', { name: '开始统计', exact: true }).click()
      else await page.locator('form').getByRole('button', { name: '搜索', exact: true }).click()
      await pending(page, key)
      await page.evaluate(() => window.scanFixture.callbacks.files())
      if (mode === 'search') {
        await page.evaluate(() => window.scanFixture.callbacks.search({ phase: '迟到的搜索进度', items: [{ id: 'stale', name: 'STALE' }] }))
        await finish(page, key)
        await page.getByText('文件记录已更新，请主动重新搜索所选范围。', { exact: true }).waitFor()
      } else {
        await page.getByText(mode === 'daily' ? '文件已经变化，请重新审查。' : '文件已经变化，请重新统计。', { exact: true }).waitFor()
      }
      await page.waitForTimeout(350)
      assert.equal(await page.getByText('STALE', { exact: true }).count(), 0)
      assert.deepEqual(await page.evaluate(() => window.scanFixture.emitted), [], 'invalidated work cannot publish an old result')
      await clean(page, errors, mode + ' ignores invalidated scan results')
    }
    {
      const { page, errors } = await fixture('daily'); await page.getByRole('button', { name: '重新审查', exact: true }).click(); await pending(page, 'daily')
      await page.evaluate(() => { window.finishScan('daily'); setTimeout(() => window.scanFixture.callbacks.files(), 10) })
      await page.waitForTimeout(350)
      assert.deepEqual(await page.evaluate(() => window.scanFixture.emitted), [], 'a result waiting for its animation cannot reappear after a file change')
      await clean(page, errors, 'daily ignores invalidation during completion delay')
    }
    console.log(JSON.stringify({ passed: true, checks, fileMutations: 0, externalCalls: 0, output }))
  } finally { await browser.close(); await server.close() }
}
run().catch(error => { console.error(error); process.exitCode = 1 })
