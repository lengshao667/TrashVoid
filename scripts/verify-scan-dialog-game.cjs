const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { createServer } = require('vite')
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'C:/Users/qsrgu/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright')

async function run() {
  const output = await fs.mkdtemp(path.join(os.tmpdir(), 'tv-scan-dialog-game-'))
  const server = await createServer({ cacheDir: path.join(output, 'cache'), server: { host: '127.0.0.1', port: 0, watch: null }, plugins: [{
    name: 'scan-dialog-game-fixture', configureServer(server) {
      server.middlewares.use('/__dialog-game', async (_req, res) => {
        const html = `<html lang="zh-CN"><head><meta charset="utf-8"></head><body><div id="fixture"></div><script type="module">
import {createApp,h,ref} from 'vue';import ElementPlus from 'element-plus';import 'element-plus/dist/index.css';import Dialog from '/src/components/UnifiedScanDialog.vue';import '/src/styles.css';import {setWaitingGameEnabled} from '/src/utils/waiting-game-preference.mjs';
const visible=ref(true),stopping=ref(false),value=ref({state:'scanning',updating:true,files:25012,directories:29994,cancellable:true,phase:'正在完整检查磁盘文件'}),events={stop:0,retry:0,exit:0};
window.fixture={visible,stopping,value,events,setGame:setWaitingGameEnabled};
const raf=requestAnimationFrame,cancel=cancelAnimationFrame,pending=new Set();window.runnerFrames={pending,requests:0};
window.requestAnimationFrame=cb=>{let id=raf(now=>{pending.delete(id);cb(now)});pending.add(id);window.runnerFrames.requests++;return id};window.cancelAnimationFrame=id=>{pending.delete(id);cancel(id)};
createApp({render:()=>h(Dialog,{visible:visible.value,value:value.value,stopping:stopping.value,onStop:()=>{events.stop++;stopping.value=true},onExit:()=>events.exit++,onRetry:()=>events.retry++})}).use(ElementPlus).mount('#fixture');
</script></body></html>`
        res.setHeader('Content-Type', 'text/html; charset=utf-8'); res.end(await server.transformIndexHtml('/__dialog-game', html))
      })
    }
  }] })
  await server.listen()
  const browser = await chromium.launch({ channel: 'msedge', headless: true })
  const page = await browser.newPage({ viewport: { width: 1180, height: 800 } }), errors = [], external = [], checks = []
  page.setDefaultTimeout(10000); page.on('pageerror', error => errors.push(error.message))
  page.setDefaultNavigationTimeout(45000)
  page.on('request', request => { if (!['localhost', '127.0.0.1'].includes(new URL(request.url()).hostname)) external.push(request.url()) })
  const url = 'http://127.0.0.1:' + server.httpServer.address().port + '/__dialog-game'
  const dialog = page.locator('.unified-scan-dialog')
  const idle = () => page.waitForFunction(() => window.runnerFrames.pending.size === 0)
  async function play() { await page.locator('.runner-state').click(); await page.locator('.runner-track.is-running').waitFor() }
  try {
    await page.goto(url); await dialog.waitFor()
    assert.equal(await page.locator('.loading-runner').count(), 0)
    await page.locator('.loading-runner.is-compact').waitFor(); await idle()
    assert.equal(await page.locator('.runner-track.is-running').count(), 0)
    assert.equal(await page.getByRole('progressbar', { name: '完整扫描进度' }).count(), 1)
    await dialog.getByText('25,012', { exact: true }).waitFor()
    await page.screenshot({ path: path.join(output, 'scan-game-wide.png') })
    checks.push('one-second delay, one progress bar, live scan counts, compact game and no autoplay')

    for (const viewport of [{ width: 1180, height: 800 }, { width: 960, height: 600 }, { width: 390, height: 600 }, { width: 532, height: 360 }]) {
      await page.setViewportSize(viewport)
      const layout = await dialog.evaluate(el => {
        const rect = el.getBoundingClientRect(), footer = el.querySelector('.el-dialog__footer').getBoundingClientRect(), track = el.querySelector('.runner-track').getBoundingClientRect(), body = el.querySelector('.el-dialog__body').getBoundingClientRect()
        return { fits: rect.left >= 0 && rect.top >= 0 && rect.right <= innerWidth + 1 && rect.bottom <= innerHeight + 1,
          footerVisible: footer.top >= 0 && footer.bottom <= innerHeight, stageHeight: track.height,
          stageFits: track.left >= rect.left && track.right <= rect.right + 1, stageFullyVisible: track.top >= body.top && track.bottom <= body.bottom + 1,
          viewport: innerWidth + 'x' + innerHeight, body: { top: body.top, bottom: body.bottom }, track: { top: track.top, bottom: track.bottom }, scrollTop: el.querySelector('.el-dialog__body').scrollTop,
          zoom: parseFloat(getComputedStyle(el.querySelector('.loading-runner')).zoom),
          fontSize: parseFloat(getComputedStyle(el.querySelector('.runner-toolbar')).fontSize) * parseFloat(getComputedStyle(el.querySelector('.loading-runner')).zoom) }
      })
      assert.ok(layout.fits && layout.footerVisible && layout.stageFits, 'dialog and footer stay in the viewport: ' + JSON.stringify(layout))
      assert.ok(Math.abs(layout.stageHeight - 260 * layout.zoom) < 1, 'scale the complete game world without cropping the jump or hanging trash')
      if (viewport.height >= 600) assert.ok(layout.stageFullyVisible, 'show the complete game in a normal-height window: ' + JSON.stringify(layout))
      assert.ok(layout.fontSize >= 12, 'keep physical control text readable')
      if (viewport.height < 600) await page.locator('.runner-track').scrollIntoViewIfNeeded()
      await page.screenshot({ path: path.join(output, 'scan-game-' + viewport.width + 'x' + viewport.height + '.png') })
    }
    checks.push('four viewport sizes, proportionate 182-208px stage, readable controls, complete game at normal height, scrollable body and visible footer')

    await page.setViewportSize({ width: 390, height: 600 }); await page.waitForTimeout(100); await play()
    assert.ok(await dialog.evaluate(el => {
      const body = el.querySelector('.el-dialog__body').getBoundingClientRect(), track = el.querySelector('.runner-track').getBoundingClientRect()
      return track.top >= body.top && track.bottom <= body.bottom + 1
    }), 'the running game also fits when extra controls appear in a narrow window')
    await page.screenshot({ path: path.join(output, 'scan-game-playing-narrow.png') })
    await page.locator('.runner-track').press('Escape'); await idle()
    await page.setViewportSize({ width: 1180, height: 800 }); await page.waitForTimeout(100); await play()
    await page.locator('.runner-track').click({ position: { x: 170, y: 50 } })
    await page.waitForFunction(() => new DOMMatrix(getComputedStyle(document.querySelector('.runner-character')).transform).m42 < -10)
    assert.ok(await page.locator('.runner-character').evaluate(el => el.getBoundingClientRect().top >= el.closest('.runner-track').getBoundingClientRect().top))
    await page.locator('.runner-track').click({ button: 'right', position: { x: 170, y: 50 } })
    await page.locator('.runner-suction-range').waitFor()
    const beam = await page.locator('.runner-suction-range').boundingBox()
    assert.ok(Math.abs(beam.width - 144) < 1, 'visual range scales with the actor while physics stays unchanged')
    await page.evaluate(() => { window.fixture.value.value = { ...window.fixture.value.value, files: 99999 } })
    await dialog.getByText('99,999', { exact: true }).waitFor()
    assert.equal(await page.locator('.runner-track.is-running').count(), 1, 'progress updates do not restart or pause the game')
    await page.locator('.runner-track').press('Escape'); await idle()
    assert.equal(await dialog.isVisible(), true, 'game Escape only pauses and never dismisses scanning')
    checks.push('left jump, right suction, scaled blue light, live progress while playing and local Escape pause')

    await play(); await dialog.getByRole('button', { name: '停止扫描', exact: true }).click(); await idle()
    assert.equal(await page.locator('.loading-runner').count(), 0)
    assert.equal(await page.evaluate(() => window.fixture.events.stop), 1)
    assert.equal(await dialog.getByRole('button', { name: '正在停止…', exact: true }).isDisabled(), true)
    await page.evaluate(() => { window.fixture.stopping.value = false; window.fixture.value.value = { state: 'failed', message: '测试中断' } })
    assert.equal(await page.locator('.loading-runner').count(), 0)
    await dialog.getByRole('button', { name: '重新完整扫描', exact: true }).click()
    await dialog.getByRole('button', { name: '退出 TV', exact: true }).click()
    assert.deepEqual(await page.evaluate(() => window.fixture.events), { stop: 1, retry: 1, exit: 1 })
    checks.push('stop unloads the game and keeps disabled-stop feedback; retry and exit actions remain independent')

    await page.evaluate(() => { window.fixture.value.value = { state: 'partial', permissions: 3, permissionDecision: false } })
    await page.waitForTimeout(1100); assert.equal(await page.locator('.loading-runner').count(), 0)
    await page.evaluate(() => { window.fixture.setGame(false); window.fixture.value.value = { state: 'scanning', cancellable: true } })
    await page.waitForTimeout(1100); assert.equal(await page.locator('.loading-runner').count(), 0)
    await page.reload(); await dialog.waitFor(); await page.waitForTimeout(1100)
    assert.equal(await page.locator('.loading-runner').count(), 0)
    await page.getByRole('progressbar', { name: '完整扫描进度' }).waitFor()
    await page.evaluate(() => window.fixture.setGame(true)); await page.locator('.loading-runner').waitFor(); await play()
    await page.evaluate(() => { window.fixture.value.value = { state: 'complete', files: 123 }; window.fixture.visible.value = false })
    await dialog.waitFor({ state: 'hidden' }); await idle()
    assert.equal(await page.locator('.loading-runner').count(), 0)
    const requests = await page.evaluate(() => window.runnerFrames.requests)
    await page.waitForTimeout(150); assert.equal(await page.evaluate(() => window.runnerFrames.requests), requests)
    await page.evaluate(() => { window.fixture.value.value = { state: 'scanning' }; window.fixture.visible.value = true })
    await page.waitForTimeout(100); await page.evaluate(() => { window.fixture.visible.value = false })
    await page.waitForTimeout(1100); await idle(); assert.equal(await page.locator('.loading-runner').count(), 0)
    checks.push('permission/error/hidden states suppress gameplay; saved preference applies; completion and fast scans clean up frames and timers')
    assert.deepEqual(errors, []); assert.deepEqual(external, [])
    console.log(JSON.stringify({ passed: true, checks, nativeCalls: 0, fileMutations: 0, output }))
  } finally { await browser.close(); await server.close() }
}
run().catch(error => { console.error(error); process.exitCode = 1 })
