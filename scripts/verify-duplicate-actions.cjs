const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const path = require('node:path')
const os = require('node:os')
const { createServer } = require('vite')
const { fileMenu, fileAction } = require('./fixtures/file-menu.cjs')
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'C:/Users/qsrgu/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright')

async function run() {
  const output = await fs.mkdtemp(path.join(os.tmpdir(), 'tv-duplicate-actions-'))
  const server = await createServer({ cacheDir: path.join(output, 'vite-cache'), server: { host: '127.0.0.1', port: 0, watch: null }, plugins: [{
    name: 'duplicate-actions-fixture', configureServer(server) {
      server.middlewares.use('/__duplicate-actions', async (req, res) => {
        const html = `<html><head><meta charset="utf-8"></head><body><div id="fixture"></div><script type="module">
import {createApp,h,ref} from 'vue';import ElementPlus from 'element-plus';import 'element-plus/dist/index.css';import '/src/styles.css';import AdvancedView from '/src/views/AdvancedView.vue';
const group=(id, permissions)=>{const copies=permissions.map((canDelete,i)=>({id:id+i,path:'C:\\\\Users\\\\Tester\\\\Downloads\\\\'+id+'-'+i+'.mp4',bytes:1024,canDelete,plainSummary:'内容相同的测试视频。'}));return{id,name:id+'.mp4',files:copies.map(copy=>copy.path),copies,count:copies.length,bytes:1024,reclaimableBytes:1024*(copies.length-1)}};
const state={calls:[],locations:[],scans:0,partial:true,expired:false,paged:false,pageReads:[],copyReads:[]};window.duplicateFixture=state;
const bigGroup=i=>{const all=group('paged-'+i,Array(123).fill(true));return{...all,copies:all.copies.slice(0,50),files:all.files.slice(0,50),copiesTotal:123,globalCanDelete:true}};
window.trashVoidAPI={aiSettings:async()=>({enabled:false}),showItemInFolder:async target=>state.locations.push(target),cancelAdvancedScan:async()=>{},
findDuplicates:async()=>{state.scans++;if(state.paged)return{token:'paged-token',paged:true,total:61,groups:Array.from({length:50},(_,i)=>bigGroup(i))};return{token:state.expired?null:'token-'+state.scans,scannedFiles:9,sourceNote:'已跳过 2 个共享同一份数据的文件位置，不计为可清理副本。副本大小不是实际释放空间，移入回收站后仍占空间。',groups:[group('personal',[true,true,true]),group('protected',[false,true,true]),group('unknown',[true,undefined])] }},
duplicatesPage:async(token,offset)=>{state.pageReads.push(offset);return{total:61,groups:Array.from({length:Math.min(50,61-offset)},(_,i)=>bigGroup(i+offset))}},
duplicateCopiesPage:async(token,id,offset)=>{state.copyReads.push(offset);return{total:123,copies:group(id,Array(123).fill(true)).copies.slice(offset,offset+50)}},
trashDuplicates:async(token,id,keepPath)=>{assertRequest(token,id,keepPath);state.calls.push({token,id,keepPath});if(state.partial){state.partial=false;return{count:1,failed:1,status:'partial',remainingFiles:[keepPath,'C:\\\\Users\\\\Tester\\\\Downloads\\\\personal-2.mp4']}}return{count:1,failed:0,status:'done'}}};
function assertRequest(token,id,keepPath){if(!/^token-/.test(token)||id!=='personal'||!keepPath.endsWith('personal-1.mp4'))throw Error('Unexpected deletion scope')}
createApp({setup(){const drive=ref('C:');window.setDuplicateDrive=value=>drive.value=value;return()=>h(AdvancedView,{drive:drive.value,initialFeature:'duplicates'})}}).use(ElementPlus).mount('#fixture');
</script></body></html>`
        res.setHeader('Content-Type', 'text/html; charset=utf-8')
        res.end(await server.transformIndexHtml('/__duplicate-actions', html))
      })
    }
  }] })
  await server.listen()
  const browser = await chromium.launch({ channel: 'msedge', headless: true })
  try {
    const page = await browser.newPage({ viewport: { width: 1180, height: 800 } }), errors = []
    page.setDefaultTimeout(12000); page.on('pageerror', error => errors.push(error.message))
    page.setDefaultNavigationTimeout(45000)
    await page.goto('http://127.0.0.1:' + server.httpServer.address().port + '/__duplicate-actions')
    assert.equal(await page.evaluate(() => window.duplicateFixture.scans), 0)
    await page.getByRole('button', { name: '开始扫描', exact: true }).click()
    await page.getByText('可整理大小', { exact: true }).waitFor()
    assert.match(await page.locator('.panel-note').innerText(), /共享同一份数据.*回收站后仍占空间/)
    const personal = page.locator('.duplicate-group').filter({ has: page.locator('.duplicate-summary .data-title', { hasText: 'personal.mp4' }) })
    const protectedGroup = page.locator('.duplicate-group').filter({ has: page.locator('.duplicate-summary .data-title', { hasText: 'protected.mp4' }) })
    const unknown = page.locator('.duplicate-group').filter({ has: page.locator('.duplicate-summary .data-title', { hasText: 'unknown.mp4' }) })
    const dialog = page.getByRole('dialog', { name: '确认删除其余副本' })
    await personal.waitFor()
    await fileAction(page, personal.locator('.duplicate-summary'), '查看副本')
    const copies = personal.locator('.duplicate-copy')
    assert.equal(await copies.count(), 3)
    await copies.nth(1).locator('.el-radio').click()
    const groupDelete = personal.locator('.duplicate-summary').getByRole('button', { name: '删除其余副本', exact: true })
    assert.ok(await groupDelete.isEnabled())
    const copyMenu = await fileMenu(page, copies.nth(2))
    assert.ok(await copyMenu.getByRole('button', { name: '位置', exact: true }).isEnabled())
    assert.ok(await copyMenu.getByRole('button', { name: '识别', exact: true }).isEnabled())
    assert.equal(await copyMenu.getByRole('button', { name: '删除其余副本', exact: true }).count(), 0, 'a copy row offers no deletion of its own')
    const deleteColor = await groupDelete.evaluate(el => getComputedStyle(el).color)
    const locationColor = await copyMenu.getByRole('button', { name: '位置', exact: true }).evaluate(el => getComputedStyle(el).color)
    assert.notEqual(deleteColor, locationColor, 'delete has a distinct danger color')
    await copyMenu.getByRole('button', { name: '位置', exact: true }).click()
    assert.match(await page.evaluate(() => window.duplicateFixture.locations[0]), /personal-2\.mp4$/)

    await groupDelete.click()
    await dialog.waitFor()
    assert.match(await dialog.innerText(), /personal-1\.mp4.*其余 2 个副本全部移入回收站/)
    assert.match(await dialog.innerText(), /不是只删除点开菜单的这一份/)
    await dialog.getByRole('button', { name: '取消', exact: true }).click()
    await dialog.waitFor({ state: 'hidden' })
    assert.equal(await page.evaluate(() => window.duplicateFixture.calls.length), 0)
    for (const width of [1180, 768]) {
      await page.setViewportSize({ width, height: 800 })
      const menu = await fileMenu(page, copies.nth(1)), box = await menu.boundingBox()
      assert.ok(box.x >= 0 && box.x + box.width <= width && box.y >= 0 && box.y + box.height <= 800)
      await page.screenshot({ path: path.join(output, 'copy-menu-' + width + '.png') })
      await page.keyboard.press('Escape')
    }
    await page.setViewportSize({ width: 1180, height: 800 })
    await groupDelete.click()
    await dialog.getByRole('button', { name: '删除其余副本', exact: true }).click()
    await page.waitForFunction(() => window.duplicateFixture.calls.length === 1)
    await page.waitForFunction(() => document.querySelector('.duplicate-group')?.querySelectorAll('.duplicate-copy').length === 2)
    assert.ok(await copies.nth(0).getByRole('radio').isChecked(), 'keeper survives a partial deletion')
    assert.match(await copies.nth(0).innerText(), /personal-1\.mp4/)
    assert.match(await copies.nth(1).innerText(), /personal-2\.mp4/)
    await fileAction(page, personal.locator('.duplicate-summary'), '删除其余副本')
    await dialog.waitFor()
    assert.match(await dialog.innerText(), /其余 1 个副本全部移入回收站/)
    await dialog.getByRole('button', { name: '删除其余副本', exact: true }).click()
    await personal.waitFor({ state: 'detached' })
    assert.equal(await page.evaluate(() => window.duplicateFixture.calls.length), 2)
    assert.ok((await page.evaluate(() => window.duplicateFixture.calls)).every(call => call.keepPath.endsWith('personal-1.mp4')))

    const protectedSummary = protectedGroup.locator('.duplicate-summary')
    assert.ok(await protectedSummary.getByRole('button', { name: '删除其余副本', exact: true }).isEnabled(), 'protected keeper is not a deletion target')
    await protectedSummary.getByRole('button', { name: '查看副本', exact: true }).click()
    await protectedGroup.locator('.duplicate-copy').nth(1).locator('.el-radio').click()
    assert.match(await protectedSummary.innerText(), /受保护或无法核实/)
    let menu = await fileMenu(page, unknown.locator('.duplicate-summary'))
    assert.equal(await menu.getByRole('button', { name: '删除其余副本', exact: true }).count(), 0, 'the options menu never carries the destructive action')
    assert.ok(await unknown.locator('.duplicate-summary').getByRole('button', { name: '删除其余副本', exact: true }).isDisabled())
    await page.keyboard.press('Escape')

    await page.getByRole('button', { name: '重新扫描此范围', exact: true }).click()
    await personal.waitFor()
    if (await copies.count() === 0) await fileAction(page, personal.locator('.duplicate-summary'), '查看副本')
    await copies.nth(1).locator('.el-radio').click()
    await personal.locator('.duplicate-summary').getByRole('button', { name: '删除其余副本', exact: true }).click()
    await dialog.waitFor()
    await page.evaluate(() => window.setDuplicateDrive('D:'))
    assert.equal(await page.evaluate(() => window.duplicateFixture.scans), 2, 'changing drives invalidates confirmation without automatically rescanning')
    await dialog.getByRole('button', { name: '删除其余副本', exact: true }).click()
    await dialog.waitFor({ state: 'hidden' })
    await page.getByText('保留项或结果已变化，请重新选择副本。', { exact: true }).waitFor()
    assert.equal(await page.evaluate(() => window.duplicateFixture.calls.length), 2, 'stale confirmation cannot call deletion')
    await page.evaluate(() => window.duplicateFixture.expired = true)
    await page.getByRole('button', { name: '开始扫描', exact: true }).click()
    await page.waitForFunction(() => window.duplicateFixture.scans >= 3)
    const expiredSummary = personal.locator('.duplicate-summary')
    assert.ok(await expiredSummary.getByRole('button', { name: '删除其余副本', exact: true }).isDisabled())
    assert.match(await expiredSummary.innerText(), /结果已失效/)
    await page.evaluate(() => { window.duplicateFixture.expired = false; window.duplicateFixture.paged = true })
    await page.getByRole('button', { name: '重新扫描此范围', exact: true }).click()
    await page.getByText('paged-0.mp4', { exact: true }).waitFor()
    await page.locator('.el-pagination').first().locator('.btn-next').click()
    await page.getByText('paged-60.mp4', { exact: true }).waitFor()
    const paged = page.locator('.duplicate-group').first()
    await fileAction(page, paged.locator('.duplicate-summary'), '查看副本')
    assert.equal(await paged.locator('.duplicate-copy').count(), 50)
    await paged.locator('.el-pagination .btn-next').click()
    await paged.locator('.duplicate-copy').nth(1).locator('.el-radio').click()
    await paged.locator('.el-pagination .btn-prev').click()
    await paged.locator('.duplicate-summary').getByRole('button', { name: '删除其余副本', exact: true }).click()
    await dialog.waitFor()
    assert.match(await dialog.innerText(), /paged-50-51\.mp4.*其余 122 个副本全部移入回收站/)
    await dialog.getByRole('button', { name: '取消', exact: true }).click()
    assert.deepEqual(await page.evaluate(() => window.duplicateFixture.pageReads), [50])
    assert.deepEqual(await page.evaluate(() => window.duplicateFixture.copyReads), [50, 0])
    assert.equal(await page.evaluate(() => window.duplicateFixture.calls.length), 2, 'paging cannot trigger actual deletion')
    assert.deepEqual(errors, [])
    console.log(JSON.stringify({ passed: true, checks: ['delete entry in every expanded copy', 'shared group action', 'non-first keeper', 'all other copies', 'cancel makes no call', 'partial failure and retry', 'protected keeper allowed', 'protected and unknown targets blocked', 'stale confirmation blocked', 'expired token blocked', 'danger color', 'two window widths', 'location preserved'], fileMutations: 0, externalCalls: 0, output }))
  } finally { await browser.close(); await server.close() }
}
run().catch(error => { console.error(error); process.exitCode = 1 })
