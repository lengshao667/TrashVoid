const path = require('path')
const fs = require('fs')

const PLAYWRIGHT = 'C:/Users/qsrgu/AppData/Local/OpenAI/Codex/runtimes/cua_node/ebe20bea09b80502/bin/node_modules/playwright'
const { _electron } = require(PLAYWRIGHT)

const OUT = 'C:/Users/qsrgu/Documents/Codex/2026-08-21/zh-w/work/shots'
const EXE = path.resolve(__dirname, '../node_modules/.pnpm/electron@28.3.3/node_modules/electron/dist/electron.exe')

fs.mkdirSync(OUT, { recursive: true })

async function overflowReport(page, label) {
  const data = await page.evaluate(() => {
    const w = window.innerWidth
    const h = window.innerHeight
    const offenders = []
    for (const el of document.querySelectorAll('body *')) {
      const r = el.getBoundingClientRect()
      if (r.width === 0 && r.height === 0) continue
      if (r.right > w + 2 || r.left < -2 || r.bottom > h + 2 || r.top < -2) {
        offenders.push({
          tag: el.tagName,
          cls: String(el.className || '').slice(0, 60),
          text: (el.textContent || '').trim().slice(0, 24),
          rect: [Math.round(r.left), Math.round(r.top), Math.round(r.right), Math.round(r.bottom)]
        })
      }
    }
    return { inner: [w, h], scrollW: document.documentElement.scrollWidth, offenders: offenders.slice(0, 12), total: offenders.length }
  })
  console.log('OVERFLOW ' + label + ' ' + JSON.stringify(data))
}

async function shot(page, label) {
  const file = path.join(OUT, label + '.png')
  await page.screenshot({ path: file })
  await overflowReport(page, label)
  console.log('SHOT ' + label + ' -> ' + file)
}

async function goScan(page) {
  await page.waitForSelector('text=开始体检', { timeout: 8000 })
  await page.getByRole('button', { name: '开始体检' }).click()
  await page.waitForSelector('text=开始扫描', { timeout: 8000 })
}

async function goCleanup(page) {
  await page.getByRole('button', { name: '开始扫描' }).click()
  await page.waitForSelector('text=查看清理清单', { timeout: 20000 })
  await page.getByRole('button', { name: '查看清理清单' }).click()
  await page.waitForSelector('text=清理清单', { timeout: 8000 })
}

async function goResult(page) {
  await page.locator('.cleanup-item', { hasText: '系统临时文件' }).locator('.el-checkbox').click()
  await page.getByRole('button', { name: '开始吞噬' }).click()
  await page.waitForSelector('text=本次吃掉', { timeout: 8000 })
}

async function goAdvanced(page) {
  await page.getByRole('button', { name: '进入进阶模式' }).click()
  await page.waitForSelector('text=重复文件', { timeout: 8000 })
}

async function run() {
  const app = await _electron.launch({
    executablePath: EXE,
    args: ['.'],
    env: { ...process.env, VITE_DEV_SERVER_URL: 'http://127.0.0.1:5173' },
    timeout: 30000
  })
  const page = await app.firstWindow()
  page.on('console', (msg) => {
    if (msg.type() === 'error') console.log('PAGEERROR ' + msg.text())
  })
  page.on('pageerror', (err) => console.log('PAGEERROR ' + err.message))
  await page.waitForLoadState('domcontentloaded')
  await page.waitForTimeout(800)

  await shot(page, 'desktop-welcome')
  await goScan(page)
  await shot(page, 'desktop-scan')
  await goCleanup(page)
  await shot(page, 'desktop-cleanup')
  await goResult(page)
  await shot(page, 'desktop-result')
  await goAdvanced(page)
  await shot(page, 'desktop-advanced')

  await page.setViewportSize({ width: 390, height: 844 })
  await page.reload()
  await page.waitForLoadState('domcontentloaded')
  await page.waitForTimeout(800)
  await shot(page, 'mobile-welcome')
  await goScan(page)
  await goCleanup(page)
  await shot(page, 'mobile-cleanup')
  await goResult(page)
  await shot(page, 'mobile-result')
  await goAdvanced(page)
  await shot(page, 'mobile-advanced')

  await app.close()
  console.log('DONE')
}

run().catch((err) => {
  console.error('FAILED', err)
  process.exit(1)
})