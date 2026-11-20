const assert = require('node:assert/strict')
const path = require('node:path')
const fs = require('node:fs/promises')
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'C:/Users/qsrgu/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright')

async function run() {
  const { createCleanupAnimationCounter } = await import('../src/utils/cleanup-animation.mjs')
  const counter = createCleanupAnimationCounter()
  assert.equal(counter.record({ id: 'a', status: 'failed', count: 1 }), 0)
  assert.equal(counter.record({ id: 'a', status: 'partial', count: 0 }), 0)
  assert.equal(counter.record({ id: 'a', status: 'trashed', count: 2 }), 2)
  assert.equal(counter.record({ id: 'a', status: 'trashed', count: 2 }), 2)
  assert.equal(counter.reconcile(3), 3)
  assert.equal(counter.reset(), 0)
  const output = path.resolve('build/home-animation-qa')
  await fs.mkdir(output, { recursive: true })
  const server = await require('vite').createServer({ server: { host: '127.0.0.1', port: 5191, strictPort: true } })
  await server.listen()
  const browser = await chromium.launch({ channel: 'msedge', headless: true })
  try {
    const page = await browser.newPage({ viewport: { width: 600, height: 460 } })
    const errors = [], workers = []
    page.on('pageerror', e => errors.push(e.message))
    page.on('worker', worker => workers.push(worker.url()))
    await page.addInitScript(() => {
      const original = CanvasRenderingContext2D.prototype.getImageData
      window.mainCanvasReads = 0
      CanvasRenderingContext2D.prototype.getImageData = function (...args) { window.mainCanvasReads++; return original.apply(this, args) }
    })
    await page.goto('http://127.0.0.1:5191')
    await page.evaluate(async () => {
      const { createApp, reactive, h } = await import('/node_modules/.vite/deps/vue.js')
      const { default: Mascot } = await import('/src/components/HomeMascot.vue')
      document.body.innerHTML = '<div id="fixture"></div>'
      document.body.style.cssText = 'margin:0;background:#fff;display:grid;place-items:center;min-height:440px'
      window.animationFixture = reactive({ state: 'idle', swallowCount: 0, size: 300 })
      createApp({ render: () => h('div', [h(Mascot, window.animationFixture), h('p', { id: 'caption' }, '正在整理空间')]) }).mount('#fixture')
    })
    const mascot = page.locator('.home-mascot')
    await mascot.waitFor()
    const bounds = await mascot.boundingBox()
    let workerImage
    for (const state of ['idle', 'scanning', 'ready', 'cleaning']) {
      await page.evaluate(state => { window.animationFixture.state = state }, state)
      await page.waitForTimeout(700)
      if (state === 'ready') {
        await page.locator('.prop-bag[src^="data:image/png"]').waitFor()
        workerImage = await page.locator('.prop-bag').getAttribute('src')
        assert.ok(workers.length > 0, 'the mask must run in a worker')
        assert.equal(await page.evaluate(() => window.mainCanvasReads), 0, 'worker path must not process pixels on the main thread')
      }
      assert.deepEqual(await mascot.boundingBox(), bounds, 'state must not shift layout')
      await page.screenshot({ path: path.join(output, state + '.png') })
    }
    for (const failure of ['unsupported', 'startup']) {
      const fallback = await browser.newPage()
      try {
      await fallback.addInitScript(failure => {
        window.Worker = failure === 'unsupported' ? undefined : class { constructor() { throw Error('fixture worker failure') } }
      }, failure)
      await fallback.goto('http://127.0.0.1:5191')
      await fallback.evaluate(async () => {
        const { createApp, h } = await import('/node_modules/.vite/deps/vue.js')
        const { default: Mascot } = await import('/src/components/HomeMascot.vue')
        document.body.innerHTML = '<div id="fixture"></div>'
        createApp({ render: () => h(Mascot, { state: 'ready' }) }).mount('#fixture')
      })
      await fallback.locator('.prop-bag[src^="data:image/png"]').waitFor()
      const fallbackImage = await fallback.locator('.prop-bag').getAttribute('src')
      assert.equal(await page.evaluate(async ([first, second]) => {
        const pixels = async src => {
          const image = new Image(); image.src = src; await image.decode()
          const canvas = document.createElement('canvas'); canvas.width = image.naturalWidth; canvas.height = image.naturalHeight
          const context = canvas.getContext('2d'); context.drawImage(image, 0, 0)
          return context.getImageData(0, 0, canvas.width, canvas.height).data
        }
        const a = await pixels(first), b = await pixels(second)
        return a.length === b.length && a.every((value, index) => value === b[index])
      }, [workerImage, fallbackImage]), true, 'worker and fallback must render identical pixels')
      } finally { await fallback.close() }
    }
    assert.equal(await page.locator('.debris-flight').count(), 0, 'no swallowing before successful result')
    await page.evaluate(() => { window.animationFixture.swallowCount = 2 })
    await page.locator('.debris-flight').first().waitFor({ state: 'attached' })
    assert.equal(await page.locator('.portal-mouth, .portal-orbit, .event-horizon').count(), 0, 'no second synthetic black hole')
    const portalCenter = await page.locator('.debris-flight').first().evaluate(el => {
      const host = el.closest('.home-mascot'), style = getComputedStyle(el)
      return { x: parseFloat(style.left) / host.clientWidth, y: parseFloat(style.top) / host.clientHeight }
    })
    assert.ok(Math.abs(portalCenter.x - .504) < .005 && Math.abs(portalCenter.y - .595) < .005)
    for (const [name, time] of [['approach', 400], ['swallowed', 1050]]) {
      await page.evaluate(time => {
        document.querySelectorAll('.home-mascot *').forEach(el => el.getAnimations().forEach(a => { a.pause(); a.currentTime = time }))
      }, time)
      await page.screenshot({ path: path.join(output, name + '.png') })
    }
    const rect = await page.locator('.debris-icon').first().boundingBox()
    assert.ok(rect.width < 8, 'trash shrinks into the black hole')
    await page.evaluate(() => { window.animationFixture.state = 'success' })
    await page.waitForTimeout(1400)
    assert.equal(await page.locator('.meal').count(), 0)
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await page.evaluate(() => { window.animationFixture.state = 'cleaning'; window.animationFixture.swallowCount = 4 })
    await page.waitForTimeout(100)
    assert.equal(await page.locator('.meal').count(), 0)
    assert.equal(await page.evaluate(() => document.querySelector('.home-mascot').getAnimations({ subtree: true }).length), 0)
    assert.deepEqual(errors, [])
    console.log('PASS: result counter, fixed layout, all states, shrinking swallow, completion, reduced motion; screenshots:', output)
  } finally { await browser.close(); await server.close() }
}
run().catch(e => { console.error(e); process.exitCode = 1 })
