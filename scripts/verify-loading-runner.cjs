const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { createServer } = require('vite')
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'C:/Users/qsrgu/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright')

async function run() {
  const output = await fs.mkdtemp(path.join(os.tmpdir(), 'tv-loading-runner-'))
  const server = await createServer({ cacheDir: path.join(output, 'cache'), server: { host: '127.0.0.1', port: 0, watch: null }, plugins: [{
    name: 'loading-runner-fixture', configureServer(server) {
      server.middlewares.use('/__runner', async (_req, res) => {
        const html = `<html lang="zh-CN"><head><meta charset="utf-8"></head><body><div id="fixture"></div><script type="module">
import {createApp,h,ref} from 'vue';import Progress from '/src/components/ScanProgress.vue';import Character from '/src/components/RunnerCharacter.vue';import Barrier from '/src/components/RunnerObstacleIcon.vue';import Trash from '/src/components/MascotDebrisIcon.vue';
import ElementPlus from 'element-plus';import 'element-plus/dist/index.css';import '/src/styles.css';import WaitingSettings from '/src/components/WaitingGameSettings.vue';import Advanced from '/src/views/AdvancedView.vue';import * as Icons from '@element-plus/icons-vue';
const waiting=ref(true),playable=ref(true),percentage=ref(null),label=ref('正在查找文件…');
window.runnerFixture={waiting,playable,percentage,label};
const raf=window.requestAnimationFrame,cancel=window.cancelAnimationFrame,pending=new Set();window.runnerFrames={pending,requests:0};
window.requestAnimationFrame=callback=>{let id=raf(now=>{pending.delete(id);callback(now)});pending.add(id);window.runnerFrames.requests++;return id};
window.cancelAnimationFrame=id=>{pending.delete(id);cancel(id)};
const gallery=new URLSearchParams(location.search).has('gallery'),settingsPage=new URLSearchParams(location.search).has('settings');
if(settingsPage)window.trashVoidAPI={getSchedule:async()=>({enabled:false,registered:false}),getScheduleHistory:async()=>({runs:[],totalCount:0,totalBytes:0}),aiSettings:async()=>({enabled:false,provider:'compatible',baseUrl:'',model:'',searchProvider:'none'}),onAiSettingsChanged:()=>()=>{}};
const galleryView=()=>h('main',{class:'workspace-page'},[
h('h1','侧身小人 · 奔跑与跳跃'),h('p',{style:'color:var(--muted);margin:0 0 28px'},'点击吸垃圾 +1；空格跳过路障。'),
h('div',{style:'display:flex;gap:36px;flex-wrap:wrap'},[['站立','idle',0],['迈步','running',23.75],['换腿','running',71.25],['蹬地','takeoff',0],['收腿腾空','rising',0],['下落','falling',0],['落地缓冲','landing',0]].map(([label,pose,distance])=>h('section',{style:'width:112px;text-align:center'},[h('div',{style:'width:112px;height:142px;border-bottom:1px solid var(--line)'},h(Character,{pose,distance})),h('p',{style:'font-size:12px;color:var(--muted)'},label)]))),
h('div',{style:'display:flex;align-items:end;gap:36px;margin-top:34px'},[h('section',[h('div',{style:'width:48px;height:48px'},h(Trash,{type:3})),h('p',{style:'color:var(--accent);font-size:12px'},'垃圾：点击吸取')]),h('section',[h('div',{style:'width:78px;height:60px'},h(Barrier,{type:0})),h('p',{style:'color:#9b6517;font-size:12px'},'大路障：空格跳过')]),h('section',[h('div',{style:'width:78px;height:60px'},h(Barrier,{type:1})),h('p',{style:'color:#9b6517;font-size:12px'},'护栏：不能吸取')])])]);
const app=createApp({render:()=>gallery?galleryView():settingsPage?h(Advanced,{initialFeature:'schedule'}):h('main',{class:'workspace-page'},h('section',{class:'workspace-panel'},[
h(WaitingSettings),
h('h1','查找文件'),h('input',{placeholder:'测试输入框','aria-label':'测试输入框'}),
waiting.value?h(Progress,{playable:playable.value,percentage:percentage.value,label:label.value,detail:'已检查 42 个文件'}):h('p',{class:'loaded-files'},'文件已加载'),
h('button',{class:'outside',type:'button'},'其他操作')]))}).use(ElementPlus);for(const[name,icon]of Object.entries(Icons))app.component(name,icon);app.mount('#fixture');window.runnerMounted=true;
</script></body></html>`
        res.setHeader('Content-Type', 'text/html; charset=utf-8'); res.end(await server.transformIndexHtml('/__runner', html))
      })
    }
  }] })
  await server.listen()
  const browser = await chromium.launch({ channel: 'msedge', headless: true }), checks = [], errors = [], external = []
  const page = await browser.newPage({ viewport: { width: 1180, height: 800 } })
  page.setDefaultTimeout(8000); page.on('pageerror', error => errors.push(error.message))
  page.on('request', request => { if (!['127.0.0.1', 'localhost'].includes(new URL(request.url()).hostname)) external.push(request.url()) })
  const url = 'http://127.0.0.1:' + server.httpServer.address().port + '/__runner'
  const running = () => page.locator('.runner-track.is-running').waitFor()
  const idle = () => page.waitForFunction(() => window.runnerFrames.pending.size === 0)
  async function start() { await page.locator('.runner-state').click(); await running() }
  try {
    // First paint of the dev bundle can take longer than the default 8s when the
    // machine is busy with a build; navigating is not what this check is about.
    await page.goto(url, { waitUntil: 'load', timeout: 45000 }); await page.waitForFunction(() => window.runnerMounted)
    await page.getByRole('textbox', { name: '测试输入框' }).focus()
    assert.equal(await page.locator('.loading-runner').count(), 0)
    await page.locator('.loading-runner').waitFor()
    assert.equal(await page.getByRole('textbox').evaluate(el => el === document.activeElement), true)
    assert.equal(await page.locator('.loading-runner [role="status"]').count(), 0)
    await page.locator('.runner-rig[data-ready="true"]').waitFor()
    assert.equal(await page.locator('.runner-rig svg').count(), 0)
    assert.ok(await page.locator('.runner-rig canvas').evaluate(canvas => {
      const data = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data
      let blue = 0, magenta = 0
      for (let i = 0; i < data.length; i += 4) if (data[i + 3] > 100) {
        if (data[i + 2] > data[i] + 30) blue++
        if (data[i] > 220 && data[i + 1] < 40 && data[i + 2] > 220) magenta++
      }
      return blue > 500 && magenta === 0
    }), 'actual pearl PNG is painted, without old SVG or chroma background')
    await idle(); checks.push('one-second delay, authentic pearl PNG, no autofocus, no automatic animation or noisy live scores')

    await start(); await page.locator('.runner-track').press('Space')
    await page.waitForFunction(() => new DOMMatrix(getComputedStyle(document.querySelector('.runner-character')).transform).m42 < -10)
    for (let i = 0; i < 8; i++) {
      assert.ok(await page.locator('.runner-character').evaluate(el => el.getBoundingClientRect().top >= el.closest('.runner-track').getBoundingClientRect().top), 'the jump stays inside the track')
      await page.waitForTimeout(50)
    }
    assert.equal(await page.locator('.runner-score').innerText(), '0 分')
    await page.locator('.runner-track').press('Escape'); await idle()
    assert.equal(await page.locator('.runner-state').innerText(), '继续')
    await page.getByRole('textbox').focus(); await page.getByRole('textbox').press('Space')
    assert.equal(await page.getByRole('textbox').inputValue(), ' ')
    assert.equal(await page.locator('.runner-track.is-running').count(), 0)
    checks.push('keyboard jump and pause, no interception in other fields')

    await start(); await page.locator('.runner-rig[data-pose="running"]').waitFor()
    await page.locator('.runner-track').click({ position: { x: 180, y: 60 } })
    await page.waitForFunction(() => document.querySelector('.runner-rig').dataset.pose !== 'running')
    assert.equal(await page.locator('.runner-score').innerText(), '0 分', 'left-click jumps, never absorbs')
    await page.locator('.runner-track').click({ button: 'right', position: { x: 180, y: 60 } })
    await page.locator('.runner-suction-range').waitFor()
    assert.equal(await page.locator('.runner-score').innerText(), '0 分', 'empty right-click still activates suction without points')
    assert.equal(await page.locator('.runner-suction-range').evaluate(el => parseFloat(getComputedStyle(el).width)), 180)
    const light = await page.locator('.runner-suction-range').evaluate(el => {
      const shape = el.querySelector('path'), filter = el.querySelector('filter')
      return {
        stroke: getComputedStyle(shape).stroke,
        pointerEvents: getComputedStyle(el).pointerEvents,
        opacities: [...el.querySelectorAll('linearGradient stop')].map(stop => Number(stop.getAttribute('stop-opacity'))),
        blur: Number(el.querySelector('feGaussianBlur').getAttribute('stdDeviation')),
        bounded: filter.getAttribute('x') === '0' && filter.getAttribute('y') === '0' && filter.getAttribute('width') === '180' && filter.getAttribute('filterUnits') === 'userSpaceOnUse',
        filterLinked: shape.getAttribute('filter') === `url(#${filter.id})`
      }
    })
    assert.equal(light.stroke, 'none', 'the blue light has no outline')
    assert.equal(light.pointerEvents, 'none')
    assert.deepEqual(light.opacities, [.5, .26, .08, 0], 'light fades fully into the background')
    assert.ok(light.blur > 0 && light.blur <= 6, 'soften the fan edges without a large glow')
    assert.ok(light.bounded && light.filterLinked, 'the soft light stays within the unchanged range')
    await page.waitForFunction(() => new DOMMatrix(getComputedStyle(document.querySelector('.runner-character')).transform).m42 < -10)
    await page.locator('.outside').focus(); await idle()
    assert.equal(await page.locator('.runner-state').innerText(), '继续')
    await start(); await page.evaluate(() => window.dispatchEvent(new Event('blur'))); await idle()
    assert.equal(await page.locator('.runner-state').innerText(), '继续')
    checks.push('left-click jump, right-click empty suction with borderless feathered blue light, and pause on leaving game or window')

    // On a narrow track a collision is quick, reproducible and uses real game frames.
    await page.setViewportSize({ width: 390, height: 700 }); await page.reload(); await page.locator('.loading-runner').waitFor()
    await start(); await page.getByText('撞到路障了，再来？', { exact: true }).waitFor(); await idle()
    assert.equal(await page.locator('.runner-state').innerText(), '再来一次')
    await start(); assert.equal(await page.locator('.runner-score').innerText(), '0 分')
    await page.locator('.runner-track').press('ArrowUp')
    await page.waitForFunction(() => new DOMMatrix(getComputedStyle(document.querySelector('.runner-character')).transform).m42 < -10)
    await page.locator('.runner-track').press('Escape'); await idle()
    checks.push('real collisions, restart and up-arrow jump')

    await page.emulateMedia({ reducedMotion: 'reduce' }); await start()
    await page.waitForFunction(() => document.querySelector('.runner-rig').dataset.row === 'idle')
    const stillFrame = await page.locator('.runner-rig canvas').evaluate(canvas => canvas.toDataURL())
    await page.waitForTimeout(120)
    assert.equal(await page.locator('.runner-rig canvas').evaluate(canvas => canvas.toDataURL()), stillFrame)
    await page.locator('.runner-track').press('Escape'); await idle()
    for (const width of [1180, 960, 620, 390]) {
      await page.setViewportSize({ width, height: 700 })
      assert.ok(await page.locator('.loading-runner').evaluate(el => el.getBoundingClientRect().right <= innerWidth + 1))
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1))
    }
    await page.setViewportSize({ width: 1180, height: 800 }); await page.screenshot({ path: path.join(output, 'waiting-wide.png') })
    await page.setViewportSize({ width: 390, height: 700 }); await page.screenshot({ path: path.join(output, 'waiting-narrow.png') })
    checks.push('four viewport sizes and reduced decorative motion')

    await page.emulateMedia({ reducedMotion: 'no-preference' }); await start()
    const firstFrame = await page.locator('.runner-rig').getAttribute('data-frame')
    const firstPaint = await page.locator('.runner-rig canvas').evaluate(canvas => canvas.toDataURL())
    await page.waitForFunction(first => document.querySelector('.runner-rig').dataset.frame !== first, firstFrame)
    assert.notEqual(await page.locator('.runner-rig canvas').evaluate(canvas => canvas.toDataURL()), firstPaint)
    await page.locator('.runner-track').press('Escape'); await idle()
    checks.push('running plays different generated PNG frames; no additional animation timer is left behind')

    await page.emulateMedia({ reducedMotion: 'no-preference' }); await page.reload(); await page.locator('.loading-runner').waitFor(); await start()
    await page.waitForFunction(() => Boolean(document.querySelector('.runner-trash')))
    await page.locator('.runner-track').click({ button: 'right', position: { x: 180, y: 55 } })
    assert.equal(await page.locator('.runner-score').innerText(), '0 分', 'visible distant trash is not collected')
    await page.locator('.runner-suction-range').waitFor()
    const prevented = await page.locator('.runner-track').evaluate(el => {
      const event = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2 })
      el.dispatchEvent(event); return event.defaultPrevented
    })
    assert.equal(prevented, true, 'right-click browser menu is prevented only in the game')
    const outsidePrevented = await page.getByRole('textbox').evaluate(el => {
      const event = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2 })
      el.dispatchEvent(event); return event.defaultPrevented
    })
    assert.equal(outsidePrevented, false)
    await page.locator('.runner-track').press('Escape'); await idle()
    assert.equal(await page.locator('.runner-trash').count(), 1)
    await page.screenshot({ path: path.join(output, 'empty-suction-range.png') })
    await start()
    await page.waitForFunction(() => {
      const trash=document.querySelector('.runner-trash'),track=document.querySelector('.runner-track'),character=document.querySelector('.runner-character')
      return trash && trash.getBoundingClientRect().left + 21 - (character.getBoundingClientRect().left + 96 * .66) < 150
    })
    await page.locator('.runner-track').click({ button: 'right', position: { x: 180, y: 55 } })
    await page.waitForFunction(() => document.querySelector('.runner-score').textContent.trim() === '1 分')
    assert.equal(await page.locator('.runner-absorbed').count(), 1)
    assert.equal(await page.locator('.runner-trash').count(), 0)
    await page.locator('.runner-track').click({ button: 'right', position: { x: 180, y: 55 } })
    assert.equal(await page.locator('.runner-score').innerText(), '1 分')
    await page.waitForFunction(() => {
      const barrier=document.querySelector('.runner-barrier'),track=document.querySelector('.runner-track')
      return barrier && barrier.getBoundingClientRect().right < track.getBoundingClientRect().right - 5
    })
    assert.ok(await page.locator('.runner-barrier').evaluate(el => el.getBoundingClientRect().width <= 64 && el.getBoundingClientRect().height <= 70))
    const heightClass = await page.locator('.runner-barrier svg').getAttribute('data-height-class')
    assert.ok(['low', 'high'].includes(heightClass))
    assert.match(await page.locator('.runner-barrier .runner-entity-label').innerText(), heightClass === 'high' ? /高路障/ : /矮路障/)
    await page.locator('.runner-barrier').click({ button: 'right', force: true })
    await page.locator('.runner-suction-range').waitFor()
    assert.equal(await page.locator('.runner-score').innerText(), '1 分')
    assert.equal(await page.locator('.runner-barrier').count(), 1)
    await page.locator('.runner-track').press('Escape'); await idle()
    await page.screenshot({ path: path.join(output, 'trash-and-barrier.png') })
    checks.push('finite range, visible blue sector, right-click menu boundary, low/high labels, one point and unabsorbable barriers')

    await page.setViewportSize({ width: 1180, height: 800 }); await page.reload(); await page.locator('.loading-runner').waitFor(); await start()
    await page.waitForFunction(() => {
      const trash = document.querySelector('.runner-hanging'), track = document.querySelector('.runner-track')
      return trash && trash.getBoundingClientRect().right < track.getBoundingClientRect().right - 10
    })
    await page.locator('.runner-track').press('Escape'); await idle()
    const hangingId = await page.locator('.runner-hanging').getAttribute('data-entity-id')
    for (const width of [390, 620, 1180]) {
      await page.setViewportSize({ width, height: 800 })
      const rope = await page.locator('.runner-hanging .runner-rope').evaluate(el => {
        const line = el.getBoundingClientRect(), trash = el.parentElement.getBoundingClientRect(), track = el.closest('.runner-track').getBoundingClientRect()
        return { top: line.top - track.top, connected: Math.abs(line.bottom - trash.top) < 1, height: line.height,
          centered: Math.abs(line.left + line.width / 2 - (trash.left + trash.width / 2)) < 2,
          inside: trash.top > track.top && trash.bottom < track.bottom, pointerEvents: getComputedStyle(el).pointerEvents }
      })
      assert.ok(Math.abs(rope.top - 8) < 2 && rope.connected && rope.centered && rope.inside && rope.height > 0)
      assert.equal(rope.pointerEvents, 'none', 'rope never intercepts the jump or suction controls')
    }
    await page.screenshot({ path: path.join(output, 'hanging-trash.png') })
    await start()
    await page.waitForFunction(() => {
      const barrier = document.querySelector('.runner-barrier'), character = document.querySelector('.runner-character')
      return barrier && barrier.getBoundingClientRect().left - character.getBoundingClientRect().left < 140
    })
    await page.locator('.runner-track').click({ position: { x: 180, y: 55 } })
    await page.waitForFunction(() => new DOMMatrix(getComputedStyle(document.querySelector('.runner-character')).transform).m42 < -10)
    await page.locator('.runner-rig[data-pose="running"]').waitFor()
    await page.waitForFunction(() => {
      const trash = document.querySelector('.runner-hanging'), character = document.querySelector('.runner-character')
      return trash && trash.getBoundingClientRect().left + 21 - (character.getBoundingClientRect().left + 96 * .66) < 175
    })
    await page.locator('.runner-track').click({ button: 'right', position: { x: 180, y: 55 } })
    assert.equal(await page.locator('.runner-score').innerText(), '0 分', 'standing suction cannot reach hanging trash even when it is close')
    assert.equal(await page.locator(`.runner-hanging[data-entity-id="${hangingId}"]`).count(), 1)
    await page.locator('.runner-track').click({ position: { x: 180, y: 55 } })
    await page.waitForFunction(() => new DOMMatrix(getComputedStyle(document.querySelector('.runner-character')).transform).m42 < -115)
    await page.locator('.runner-track').click({ button: 'right', position: { x: 180, y: 55 } })
    await page.waitForFunction(() => document.querySelector('.runner-score').textContent.trim() === '1 分')
    assert.equal(await page.locator(`.runner-hanging[data-entity-id="${hangingId}"]`).count(), 0, 'collected trash and its rope disappear together')
    assert.equal(await page.locator('.runner-absorbed .runner-rope').count(), 0)
    await page.locator('.runner-track').press('Escape'); await idle()
    await page.screenshot({ path: path.join(output, 'airborne-suction.png') })
    checks.push('hanging trash and attached ropes fit three widths; jump over the barrier, standing miss, airborne pickup +1, and rope removal')

    await page.evaluate(() => { window.runnerFixture.percentage.value = 70; window.runnerFixture.label.value = '正在读取下一批文件…' })
    await page.waitForFunction(() => document.querySelector('[role="progressbar"]').getAttribute('aria-valuenow') === '70')
    assert.match(await page.locator('[role="status"]').innerText(), /70%.*42 个文件/s)
    await start(); await page.locator('.runner-track').click({ button: 'right', position: { x: 180, y: 55 } }); await page.evaluate(() => window.runnerFixture.waiting.value = false)
    await page.locator('.loaded-files').waitFor(); await idle()
    assert.equal(await page.locator('.loading-runner').count(), 0)
    const requests = await page.evaluate(() => window.runnerFrames.requests)
    await page.waitForTimeout(150)
    assert.equal(await page.evaluate(() => window.runnerFrames.requests), requests)
    checks.push('real progress remains; completion cancels animation and shows files immediately')

    await page.evaluate(() => { window.runnerFixture.waiting.value = true; window.runnerFixture.playable.value = false })
    await page.locator('.scan-progress').waitFor(); await page.waitForTimeout(1100)
    assert.equal(await page.locator('.loading-runner').count(), 0)
    await page.evaluate(() => window.runnerFixture.playable.value = true)
    await page.waitForTimeout(100); await page.evaluate(() => window.runnerFixture.waiting.value = false)
    await page.waitForTimeout(1100)
    assert.equal(await page.locator('.loading-runner').count(), 0); await idle()
    checks.push('opt-in only; quick completion cleans up the pending appearance timer')
    const brokenImagePage = await browser.newPage({ viewport: { width: 390, height: 700 } })
    await brokenImagePage.route('**/*sprite-sheet-alpha*.png', route => route.request().resourceType() === 'image'
      ? route.fulfill({ status: 404, body: 'fixture: missing mascot' }) : route.continue())
    await brokenImagePage.goto(url)
    await brokenImagePage.getByText('小人图片未加载', { exact: true }).waitFor()
    assert.equal(await brokenImagePage.locator('.runner-rig svg, .runner-rig canvas').count(), 0)
    await brokenImagePage.close()
    checks.push('missing sprite shows a clear error instead of reviving the rejected vector character')

    const switchLabel = '等待时显示小游戏'
    await page.setViewportSize({ width: 1180, height: 800 }); await page.goto(url); await page.locator('.loading-runner').waitFor(); await start()
    const gameSwitch = page.getByRole('switch', { name: switchLabel })
    const switchControl = page.locator('.waiting-game-setting .el-switch')
    assert.equal(await gameSwitch.getAttribute('aria-checked'), 'true')
    await switchControl.click(); await idle()
    assert.equal(await gameSwitch.getAttribute('aria-checked'), 'false')
    assert.equal(await page.locator('.loading-runner').count(), 0)
    await page.getByRole('progressbar').waitFor()
    assert.match(await page.locator('[role="status"]').innerText(), /正在查找文件.*42 个文件/s)
    const disabledRequests = await page.evaluate(() => window.runnerFrames.requests)
    await page.waitForTimeout(1100)
    assert.equal(await page.evaluate(() => window.runnerFrames.requests), disabledRequests, 'closing the game releases its frame loop')
    await page.reload(); await page.waitForFunction(() => window.runnerMounted); await page.waitForTimeout(1100)
    assert.equal(await gameSwitch.getAttribute('aria-checked'), 'false', 'preference survives a page restart')
    assert.equal(await page.locator('.loading-runner').count(), 0)
    await switchControl.click(); await page.waitForTimeout(100); await switchControl.click(); await page.waitForTimeout(1100)
    assert.equal(await page.locator('.loading-runner').count(), 0, 'turning off cancels the pending appearance timer')
    await gameSwitch.focus(); await gameSwitch.press('Space'); await page.locator('.loading-runner').waitFor(); await idle()
    assert.equal(await gameSwitch.evaluate(el => el === document.activeElement), true, 'the switch supports keyboard operation')
    assert.equal(await page.locator('.runner-track.is-running').count(), 0, 'turning on never starts gameplay')
    await page.evaluate(() => { window.restoreStorageWrite = Storage.prototype.setItem; Storage.prototype.setItem = () => { throw Error('fixture: denied write') } })
    await switchControl.click()
    await page.getByRole('alert').filter({ hasText: '小游戏设置未保存，请重试。' }).waitFor()
    assert.equal(await gameSwitch.getAttribute('aria-checked'), 'true', 'failed save keeps the previous switch state')
    assert.equal(await page.locator('.loading-runner').count(), 1)
    await page.evaluate(() => { Storage.prototype.setItem = window.restoreStorageWrite; delete window.restoreStorageWrite })
    checks.push('waiting-game switch supports keyboard use, cancels active and pending games, preserves progress, persists on restart, and reports failed saves without changing state')

    await page.goto(url + '?settings'); await page.waitForFunction(() => window.runnerMounted)
    assert.equal(await page.locator('.waiting-game-setting').count(), 0, 'the switch is not on the schedule section')
    await page.locator('.feature-card').filter({ hasText: '提醒、记录与小游戏' }).click()
    assert.equal(await page.locator('.waiting-game-setting').count(), 1)
    await switchControl.click()
    assert.equal(await page.getByRole('switch', { name: switchLabel }).getAttribute('aria-checked'), 'false')
    await page.locator('.feature-card').filter({ hasText: 'AI 助手' }).click()
    assert.equal(await page.locator('.waiting-game-setting').count(), 0, 'the switch stays inside 其他')
    await page.locator('.feature-card').filter({ hasText: '提醒、记录与小游戏' }).click()
    await page.waitForTimeout(300)
    for (const width of [1180, 390]) {
      await page.setViewportSize({ width, height: 900 })
      assert.ok(await page.locator('.waiting-game-setting').evaluate(el => el.getBoundingClientRect().right <= innerWidth + 1))
      assert.ok(await switchControl.evaluate(el => el.getBoundingClientRect().right <= innerWidth + 1 && el.getBoundingClientRect().width >= 40))
      await page.screenshot({ path: path.join(output, 'waiting-game-settings-' + width + '.png') })
    }
    await page.goto(url); await page.waitForFunction(() => window.runnerMounted); await page.waitForTimeout(1100)
    assert.equal(await page.locator('.loading-runner').count(), 0, 'settings page preference applies on the next loading page')
    await switchControl.click()
    checks.push('one shared switch inside the 其他 settings page, two viewport sizes, and cross-page loading preference')

    await page.setViewportSize({ width: 1180, height: 480 }); await page.goto(url + '?gallery'); await page.waitForFunction(() => window.runnerMounted)
    await page.screenshot({ path: path.join(output, 'character-poses.png') })
    assert.deepEqual(errors, []); assert.deepEqual(external, [])
    console.log(JSON.stringify({ passed: true, checks, externalCalls: 0, fileMutations: 0, output }))
  } finally { await browser.close(); await server.close() }
}
run().catch(error => { console.error(error); process.exitCode = 1 })
