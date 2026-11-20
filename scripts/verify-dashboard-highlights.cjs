// The indexed scanner reports per-rule totals instead of an item list. The
// single-column daily page must render those totals directly as the 首要清理
// rows, and the summary line + selection bar must agree with them.
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { createServer } = require('vite')
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'C:/Users/qsrgu/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright')

const MB = 1024 ** 2
const groups = [
  { key: 'safe', totalItems: 1200, totalBytes: 73.8 * MB, items: [],
    rules: [{ name: '浏览器网页缓存', path: 'C:\Users\Tester\AppData\Local\Microsoft\Windows\INetCache', count: 800, bytes: 50 * MB }, { name: 'Windows 更新下载缓存', path: 'C:\Windows\SoftwareDistribution\Download', count: 400, bytes: 23.8 * MB }] },
  { key: 'caution', totalItems: 2, totalBytes: 1024, items: [] }
]
const indexedCleanup = {
  token: 'highlight-token',
  summary: {
    groups: [
      { key: '0:0', risk: 'safe', label: '浏览器网页缓存', count: 800, bytes: 50 * MB, selectedCount: 800, selectedBytes: 50 * MB },
      { key: '1:0', risk: 'safe', label: 'Windows 更新下载缓存', count: 400, bytes: 23.8 * MB, selectedCount: 400, selectedBytes: 23.8 * MB },
      { key: '2:0', risk: 'caution', label: '需要确认的下载包', count: 2, bytes: 1024, selectedCount: 0, selectedBytes: 0 }
    ],
    total: 1200,
    bytes: 73.8 * MB,
    cautionCount: 2
  }
}

async function run() {
  const output = await fs.mkdtemp(path.join(os.tmpdir(), 'trashvoid-dashboard-highlights-'))
  const server = await createServer({ cacheDir: path.join(output, 'vite-cache'), server: { host: '127.0.0.1', port: 0, watch: null }, plugins: [{
    name: 'dashboard-highlight-fixture', configureServer(server) {
      server.middlewares.use('/__dashboard-highlights', async (req, res) => {
        const html = `<html><head><meta charset="utf-8"></head><body><div id="fixture"></div><script type="module">
        import {createApp,h} from 'vue';import ElementPlus from 'element-plus';import 'element-plus/dist/index.css';import '/src/styles.css';
        import Dashboard from '/src/views/DashboardView.vue';
        createApp({render:()=>h(Dashboard,window.fixture.props)}).use(ElementPlus).mount('#fixture');
        </script></body></html>`
        res.setHeader('Content-Type', 'text/html; charset=utf-8')
        res.end(await server.transformIndexHtml('/__dashboard-highlights', html))
      })
    }
  }] })
  await server.listen()
  const browser = await chromium.launch({ channel: 'msedge', headless: true })
  try {
    const page = await browser.newPage({ viewport: { width: 1180, height: 900 } })
    const errors = []; page.on('pageerror', error => errors.push(error.message))
    await page.addInitScript(value => {
      const drive = { letter: 'C:', usedGb: 196.3, totalGb: 200, usedBytes: 196.3 * 1024 ** 3, freeBytes: 3.7 * 1024 ** 3 }
      window.fixture = { props: { drives: [drive], drive: 'C:', groups: value.groups, scanReady: true, partial: true,
        scanToken: 'highlight-scan', indexedCleanup: value.indexedCleanup, scanAt: Date.now() } }
      window.auditCleanupCalls = 0
      window.trashVoidAPI = { aiSettings: async () => ({ enabled: false }), onAiSettingsChanged: () => () => {}, onFilesChanged: () => () => {},
        cleanup: async () => { window.cleanupCalls = (window.cleanupCalls || 0) + 1; await new Promise(resolve => setTimeout(resolve, 450)); return { status: 'done', count: 1, bytes: 1024, failed: 0, results: [], deleteMode: 'recycle' } },
        onCleanupProgress: (listener) => { window.cleanupListener = listener; return () => { window.cleanupListener = null } },
        auditCleanup: async () => { window.auditCleanupCalls += 1; await new Promise(resolve => setTimeout(resolve, 500)); return { count: 1, bytes: 1024, failed: 0, deleteMode: 'recycle' } },
        lastQuickAudit: async () => ({ groups: [{ key: 'safe', items: [{ id: 'a', name: '浏览器网页缓存', bytes: 50 * 1024 ** 2, count: 800 }] }], scannedAt: new Date().toISOString(), totalBytes: 0 }) }
    }, { groups, indexedCleanup })
    await page.goto(`http://127.0.0.1:${server.httpServer.address().port}/__dashboard-highlights`)
    await page.locator('.daily-summary').waitFor()

    const summary = await page.locator('.daily-summary').innerText()
    assert.match(summary, /找到 1202 项/, 'the summary counts every reported item')
    assert.match(summary, /可清理 73\.8 MB/, 'the summary reads the reported totals')
    assert.equal(await page.getByText('没有需要一键清理的低风险内容。', { exact: true }).count(), 0, 'no empty-state contradiction')
    assert.equal(await page.getByText('还没有可清理的内容，点「重新审查」看看。', { exact: true }).count(), 0, 'the page is not empty')

    const primary = page.locator('.daily-group').filter({ has: page.getByRole('heading', { name: '首要清理' }) })
    const rows = primary.locator('.daily-row')
    assert.equal(await rows.count(), 2, 'both reported rules are listed')
    assert.match(await rows.nth(0).innerText(), /浏览器网页缓存/)
    assert.match(await rows.nth(0).innerText(), /50\.0 MB/)
    assert.match(await rows.nth(1).innerText(), /Windows 更新下载缓存/)
    assert.match(await rows.nth(1).innerText(), /23\.8 MB/)
    assert.equal(await rows.nth(0).locator('.daily-check').isChecked(), true, '首要清理 rows start checked')

    // The review action is the accent-coloured button on the 首要清理 line.
    const refresh = primary.locator('.refresh-action')
    assert.equal(await refresh.innerText(), '重新审查', 'the review action keeps its label')
    const reviewStyle = await refresh.evaluate(element => {
      const style = getComputedStyle(element)
      const box = element.getBoundingClientRect()
      const heading = element.closest('.daily-group-head').querySelector('h2').getBoundingClientRect()
      return { background: style.backgroundColor, color: style.color, height: Math.round(box.height), right: Math.round(box.right), top: Math.round(box.top), bottom: Math.round(box.bottom), headingTop: Math.round(heading.top), headingBottom: Math.round(heading.bottom) }
    })
    assert.equal(reviewStyle.background, 'rgb(0, 47, 167)', 'the review action uses the blue accent')
    assert.equal(reviewStyle.color, 'rgb(255, 255, 255)', 'the review action reads as a filled primary button')
    assert.ok(reviewStyle.height >= 28 && reviewStyle.height <= 30, `the review action stays compact (${reviewStyle.height}px)`)
    assert.ok(reviewStyle.top < reviewStyle.headingBottom && reviewStyle.bottom > reviewStyle.headingTop, 'the review action shares the 首要清理 line')
    const headBox = await primary.locator('.daily-group-head').boundingBox()
    assert.ok(Math.round(headBox.x + headBox.width) - reviewStyle.right <= 1, `the review action is right-aligned on that line (${Math.round(headBox.x + headBox.width)} vs ${reviewStyle.right})`)
    assert.equal(await page.locator('.windows-cleanup-action').count(), 0, 'the Windows entry stays hidden until a run skips system files')
    assert.equal(await page.getByText('系统组件占用的文件只能由 Windows 自己清理。', { exact: true }).count(), 0)

    const optional = page.locator('.daily-group').filter({ has: page.getByRole('heading', { name: '可选' }) })
    const optionalRows = optional.locator('.daily-row')
    assert.equal(await optionalRows.count(), 1, 'caution totals land in 可选')
    assert.equal(await optionalRows.nth(0).locator('.daily-check').isChecked(), false, '可选 rows start unchecked')

    const bar = await page.locator('.daily-bar').innerText()
    assert.match(bar, /已选 1200 项/, 'the bar counts the checked 首要清理 items')
    assert.match(bar, /共 73\.8 MB/, 'the bar totals the checked bytes')
    assert.match(bar, /确认清理/, 'the primary action is 确认清理')
    assert.doesNotMatch(bar, /开始扫描/, 'the daily page never offers 开始扫描')

    await page.screenshot({ path: path.join(output, 'dashboard-highlights.png'), fullPage: true })
    assert.deepEqual(errors, [], 'no page errors while rendering the page')
    console.log(JSON.stringify({ passed: true, checks: ['summary reads the reported totals', 'rule rows and default checks', 'optional totals unchecked', 'review action is a compact right-aligned blue button', 'windows entry hidden by default', 'selection bar agrees', 'no scan label'], output }))
  } finally { await browser.close(); await server.close() }
}
run().catch(error => { console.error(error); process.exitCode = 1 })
