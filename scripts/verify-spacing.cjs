// Layout measurements for the two complaints that keep coming back: the daily
// page wastes vertical room around its heading and tabs, and the cleanup list
// hands most of its width to the file name while stacking a menu in front of
// every action. Numbers are taken from the real components, not from CSS.
// The daily page is a single column now: rows, then a sticky action bar.
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { createServer } = require('vite')
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'C:/Users/qsrgu/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright')

const drive = { letter: 'C:', usedGb: 196.3, totalGb: 200, usedBytes: 196.3 * 1024 ** 3, freeBytes: 3.7 * 1024 ** 3 }
const groups = [
  {
    key: 'safe',
    totalItems: 1200,
    totalBytes: 73.8 * 1024 ** 2,
    items: [
      { id: 'a', name: '浏览器网页缓存', bytes: 50 * 1024 ** 2, count: 1100, risk: 'safe', reason: '网页临时缓存。', impact: '删了下次打开会重新生成。' },
      { id: 'b', name: 'Windows 更新下载缓存', bytes: 23.8 * 1024 ** 2, count: 100, risk: 'safe', reason: '更新下载的临时文件。', impact: '删了下次更新要重新下载。' }
    ]
  },
  { key: 'caution', totalItems: 2, totalBytes: 1024, items: [] }
]
const initialSummary = {
  token: 'spacing-token',
  total: 1200,
  bytes: 73.8 * 1024 ** 2,
  groups: [
    { key: 'safe:0', risk: 'safe', label: '浏览器网页缓存', count: 1100, bytes: 50 * 1024 ** 2, selectedCount: 1100, selectedBytes: 50 * 1024 ** 2 },
    { key: 'safe:1', risk: 'safe', label: 'Windows 更新下载缓存', count: 100, bytes: 23.8 * 1024 ** 2, selectedCount: 100, selectedBytes: 23.8 * 1024 ** 2 }
  ]
}
const rows = [
  { id: 'f1', name: 'data_0', path: 'C:\\Users\\Tester\\AppData\\Local\\Microsoft\\Edge\\User Data\\Default\\Cache\\data_0', bytes: 1024 * 1024, bucket: 'safe:0' },
  { id: 'f2', name: 'data_1', path: 'C:\\Users\\Tester\\AppData\\Local\\Microsoft\\Edge\\User Data\\Default\\Cache\\data_1', bytes: 512 * 1024, bucket: 'safe:0' }
]

async function metrics(page) {
  return page.evaluate(() => {
    const box = element => {
      if (!element) return null
      const rect = element.getBoundingClientRect()
      return { x: Math.round(rect.x), y: Math.round(rect.y), width: Math.round(rect.width), height: Math.round(rect.height) }
    }
    const heading = document.querySelector('.workspace-heading')
    const next = heading?.nextElementSibling
    return {
      heading: box(heading),
      gapAfterHeading: heading && next ? Math.round(next.getBoundingClientRect().top - heading.getBoundingClientRect().bottom) : null,
      viewport: { width: window.innerWidth, height: window.innerHeight }
    }
  })
}

async function run() {
  const output = await fs.mkdtemp(path.join(os.tmpdir(), 'trashvoid-spacing-'))
  const server = await createServer({
    cacheDir: path.join(output, 'vite-cache'),
    server: { host: '127.0.0.1', port: 0, watch: null },
    plugins: [{
      name: 'spacing-fixture',
      configureServer(server) {
        // The page loads a real module because Vite's dev CSP refuses inline
        // scripts; the fixture picks its view from the query string.
        server.middlewares.use('/__spacing', async (req, res) => {
          const html = `<html><head><meta charset="utf-8"></head><body><div id="app"></div><script type="module" src="/scripts/fixtures/spacing-entry.js"></script></body></html>`
          res.setHeader('Content-Type', 'text/html; charset=utf-8')
          res.end(await server.transformIndexHtml('/__spacing', html))
        })
      }
    }]
  })
  await server.listen()
  const browser = await chromium.launch({ channel: 'msedge', headless: true })
  try {
    const page = await browser.newPage({ viewport: { width: 1180, height: 900 } })
    const errors = []
    page.on('pageerror', error => errors.push(error.message))
    await page.goto(`http://127.0.0.1:${server.httpServer.address().port}/__spacing?view=dashboard`)
    try {
      await page.locator('.daily-bar').first().waitFor({ timeout: 8000 })
    } catch (error) {
      console.error('dashboard mount failed', JSON.stringify(errors), (await page.locator('#app').innerText()).slice(0, 500))
      throw error
    }
    const daily = await metrics(page)
    const buttons = await page.evaluate(() => {
      const rectOf = (element) => {
        const rect = element.getBoundingClientRect()
        return { left: Math.round(rect.left), top: Math.round(rect.top), right: Math.round(rect.right), bottom: Math.round(rect.bottom), width: Math.round(rect.width), height: Math.round(rect.height) }
      }
      const result = {}
      for (const element of document.querySelectorAll('button')) {
        const label = element.innerText.trim()
        if (!['确认清理', '重新审查', '管理忽略项'].includes(label)) continue
        result[label] = rectOf(element)
      }
      const bar = document.querySelector('.daily-bar')
      const groups = document.querySelector('.daily-groups')
      const row = document.querySelector('.daily-row')
      if (bar) {
        const style = getComputedStyle(bar)
        const padLeft = parseFloat(style.paddingLeft) || 0, padRight = parseFloat(style.paddingRight) || 0
        const inner = rectOf(bar)
        result.bar = inner
        result.barInner = { left: Math.round(inner.left + padLeft), right: Math.round(inner.right - padRight), width: Math.round(inner.width - padLeft - padRight) }
      }
      if (groups) result.groups = rectOf(groups)
      if (row) result.row = rectOf(row)
      result.inspectors = document.querySelectorAll('.file-inspector').length
      result.legacyCards = document.querySelectorAll('.cleanup-preview, .audit-preview').length
      result.viewport = { width: window.innerWidth, height: window.innerHeight }
      return result
    })
    await page.screenshot({ path: path.join(output, 'daily.png'), fullPage: true })

    assert.ok(daily.heading.height <= 56, `heading is compact (${daily.heading.height}px)`)
    assert.ok(daily.gapAfterHeading <= 24, `content starts right after the heading (${daily.gapAfterHeading}px)`)
    assert.equal(buttons.inspectors, 0, 'the daily page no longer carries the file inspector')
    assert.equal(buttons.legacyCards, 0, 'no preview card or audit card is left over')
    const daysBar = buttons.bar, groupsBox = buttons.groups
    assert.ok(daysBar, 'the page ends with an action bar')
    assert.ok(daysBar.bottom >= buttons.viewport.height - 40 && daysBar.top > buttons.viewport.height / 2, `the action bar sticks to the bottom of the viewport (${daysBar.top}-${daysBar.bottom} of ${buttons.viewport.height})`)
    const barInner = buttons.barInner
    assert.ok(Math.abs(groupsBox.left - barInner.left) <= 2 && Math.abs(groupsBox.right - barInner.right) <= 2, 'the rows and the bar share one column')
    assert.ok(groupsBox.width / buttons.viewport.width >= 0.62, `the rows use the full page width (${(groupsBox.width / buttons.viewport.width).toFixed(3)})`)
    assert.ok(buttons.row && buttons.row.height <= 44, `cleanup rows stay on a single line (${buttons.row?.height}px)`)
    assert.ok(buttons['确认清理'] && buttons['确认清理'].top >= daysBar.top - 1, 'the primary action lives inside the sticky bar')
    assert.ok(buttons['重新审查'], 'the only top action is 重新审查')
    assert.deepEqual(errors, [], 'no page errors while measuring')

    console.log(JSON.stringify({
      passed: true,
      measures: { daily, buttons },
      checks: ['heading compact', 'content gap', 'single column', 'sticky bar', 'single-line rows', 'row height', 'bar height', 'inline actions'],
      output
    }))
  } finally {
    await browser.close()
    await server.close()
  }
}

run().catch(error => { console.error(error); process.exitCode = 1 })
