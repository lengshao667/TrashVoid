const path = require('node:path')
const fs = require('node:fs/promises')
const assert = require('node:assert/strict')
const { chromium } = require('C:/Users/qsrgu/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright')
const { scanCapacity } = require('../electron/capacity-scanner')
async function run() {
  const output = path.resolve(__dirname, '../build/guide-capacity-qa')
  await fs.mkdir(output, { recursive: true })
  const fixture = await fs.mkdtemp(path.join(output, 'fixture-'))
  await fs.mkdir(path.join(fixture, '资料'))
  await fs.writeFile(path.join(fixture, '资料', 'example.txt'), Buffer.alloc(11))
  await fs.writeFile(path.join(fixture, 'root.bin'), Buffer.alloc(19))
  const { createServer } = require('vite')
  const server = await createServer({ server: { host: '127.0.0.1', port: 5184, strictPort: true } })
  await server.listen()
  const browser = await chromium.launch({ channel: 'msedge', headless: true })
  try {
    const page = await browser.newPage({ viewport: { width: 1180, height: 850 } })
    const errors = []
    page.on('pageerror', error => errors.push(error.message))
    await page.exposeFunction('capacityFixture', async () => ({ ...await scanCapacity(fixture), drive: { usedBytes: 50, freeBytes: 50 }, usedSpaceDifference: 20 }))
    await page.addInitScript(() => {
      window.scanCalls = 0
      window.trashVoidAPI = {
        listDrives: async () => [{ letter: 'C:', label: '测试盘', totalGb: 100, usedGb: 50 }],
        loadScanCache: async () => null,
        scanDrive: async () => { window.scanCalls++; return {} },
        onScanProgress: () => () => {}, onCleanupProgress: () => () => {},
        onCapacityProgress: () => () => {}, scanCapacity: () => window.capacityFixture(), cancelCapacity: () => {},
        getSchedule: async () => ({ enabled: false, frequency: 'weekly', time: '12:00' }),
        onRecycleProgress: () => () => {}, onTransferProgress: () => () => {}
      }
    })
    await page.goto('http://127.0.0.1:5184')
    await page.getByRole('dialog', { name: '日常清理从这里开始' }).waitFor()
    await page.screenshot({ path: path.join(output, 'first-guide.png'), fullPage: true })
    for (let index = 0; index < 4; index++) await page.getByRole('button', { name: '下一步', exact: true }).click()
    await page.getByRole('button', { name: '开始使用', exact: true }).click()
    assert.equal(await page.evaluate(() => window.scanCalls), 0)
    await page.reload()
    await page.getByRole('button', { name: '更多工具', exact: true }).waitFor()
    assert.equal(await page.locator('.first-guide').count(), 0)
    await page.getByRole('button', { name: '更多工具', exact: true }).hover()
    await page.getByRole('menuitem', { name: '设置与定期清理' }).click()
    await page.getByRole('button', { name: '重新观看新手指引' }).click()
    await page.getByRole('dialog', { name: '日常清理从这里开始' }).waitFor()
    await page.setViewportSize({ width: 390, height: 844 })
    await page.getByRole('button', { name: '下一步', exact: true }).click()
    await page.waitForFunction(() => {
      const box = document.querySelector('.guide-card').getBoundingClientRect()
      return box.left >= 0 && box.right <= innerWidth && box.bottom <= innerHeight
    })
    await page.screenshot({ path: path.join(output, 'guide-narrow.png'), fullPage: true })
    await page.keyboard.press('Escape')
    await page.setViewportSize({ width: 1180, height: 850 })
    await page.getByRole('button', { name: /空间去哪了/ }).click()
    await page.getByRole('button', { name: '开始完整统计' }).click()
    await page.getByText('30 B', { exact: true }).waitFor()
    assert.equal(await page.locator('.space-row').count(), 2)
    await page.getByRole('button', { name: '查看下一级' }).click()
    await page.getByRole('button', { name: '返回磁盘根目录' }).waitFor()
    assert.match(await page.locator('.space-row').textContent(), /example.txt/)
    await page.getByRole('button', { name: '返回磁盘根目录' }).click()
    await page.screenshot({ path: path.join(output, 'capacity.png'), fullPage: true })
    await page.getByRole('button', { name: '返回主页' }).click()
    await page.getByRole('button', { name: /空间去哪了/ }).click()
    await page.getByText('30 B', { exact: true }).waitFor()
    assert.deepEqual(errors, [])
    console.log(JSON.stringify({ status: 'passed', checks: ['first-run guide', 'five steps without actions', 'persistent dismissal', 'settings replay', 'narrow viewport', 'Escape', 'complete capacity', 'directory breakdown', 'snapshot retained'], output }))
  } finally {
    await browser.close(); await server.close()
    assert.ok(fixture.startsWith(output + path.sep))
    await fs.rm(fixture, { recursive: true, force: true })
  }
}
run().catch(error => { console.error(error); process.exitCode = 1 })
