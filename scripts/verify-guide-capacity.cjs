const { clickWorkspaceTool } = require('./fixtures/workspace-nav.cjs')
const { revealWorkspaceTools } = require('./fixtures/workspace-nav.cjs')
const path = require('node:path')
const fs = require('node:fs/promises')
const assert = require('node:assert/strict')
const { chromium } = require('C:/Users/qsrgu/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright')
const { scanCapacity } = require('../electron/capacity-scanner')
const { fileAction } = require('./fixtures/file-menu.cjs')
async function run() {
  const { onboardingSteps } = await import('../src/data/onboarding.mjs')
  const guideLength = onboardingSteps().length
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
    await page.exposeFunction('capacityFixture', async options => {
      assert.equal(options.root, 'C:\\', 'the selected disk is explicit; filesystem reads stay mapped to the isolated fixture')
      const result = await scanCapacity(fixture)
      for (const row of result.roots) row.hasChildren = (await fs.lstat(row.path)).isDirectory()
      return { ...result, wholeDrive: false, capacityToken: 'isolated-capacity-fixture', drive: { usedBytes: 50, freeBytes: 50 }, usedSpaceDifference: null }
    })
    await page.exposeFunction('capacityChildrenFixture', async directory => {
      const target = path.resolve(directory)
      assert.ok(target === fixture || target.startsWith(fixture + path.sep), 'only isolated fixture descendants may be inspected')
      return { children: (await scanCapacity(target)).roots }
    })
    await page.addInitScript(() => {
      localStorage.setItem('trashvoid-onboarding-v1', 'done')
      window.scanCalls = 0
      window.capacityCalls = 0
      window.trashVoidAPI = {
        listDrives: async () => [{ letter: 'C:', label: '测试盘', totalGb: 100, usedGb: 50 }],
        loadScanCache: async () => null,
        scanDrive: async () => { window.scanCalls++; return {} },
        onScanProgress: () => () => {}, onCleanupProgress: () => () => {},
        onCapacityProgress: () => () => {}, scanCapacity: (_drive, _id, options) => { window.capacityCalls++; return window.capacityFixture(options) }, cancelCapacity: () => {},
        getCapacityChildren: (_token, directory) => window.capacityChildrenFixture(directory),
        getSchedule: async () => ({ enabled: false, frequency: 'weekly', time: '12:00' }),
        onRecycleProgress: () => () => {}, onTransferProgress: () => () => {}
      }
    })
    await page.goto('http://127.0.0.1:5184')
    await revealWorkspaceTools(page)
    await page.getByRole('button', { name: '更多', exact: true }).click()
    await page.getByRole('button', { name: '新手指引', exact: true }).click()
    await page.getByText('新手指引 1 / ' + guideLength, { exact: true }).waitFor()
    await page.screenshot({ path: path.join(output, 'first-guide.png'), fullPage: true })
    for (let index = 0; index < guideLength - 1; index++) await page.locator('.guide-next').click()
    await page.getByRole('button', { name: '开始使用', exact: true }).click()
    assert.equal(await page.evaluate(() => window.scanCalls), 0)
    await page.reload()
    await page.locator('.workspace-nav').waitFor()
    await revealWorkspaceTools(page)
    await page.getByRole('button', { name: '更多', exact: true }).waitFor()
    assert.equal(await page.locator('.first-guide').count(), 0)
    await revealWorkspaceTools(page)
    await page.getByRole('button', { name: '更多', exact: true }).click()
    await page.getByRole('button', { name: '新手指引', exact: true }).click()
    await page.getByText('新手指引 1 / ' + guideLength, { exact: true }).waitFor()
    await page.setViewportSize({ width: 390, height: 844 })
    await page.getByRole('button', { name: '下一步', exact: true }).click()
    await page.waitForFunction(() => {
      const box = document.querySelector('.guide-card').getBoundingClientRect()
      return box.left >= 0 && box.right <= innerWidth && box.bottom <= innerHeight
    })
    await page.screenshot({ path: path.join(output, 'guide-narrow.png'), fullPage: true })
    await page.keyboard.press('Escape')
    await page.setViewportSize({ width: 1180, height: 850 })
    await clickWorkspaceTool(page, '空间')
    assert.equal(await page.evaluate(() => window.capacityCalls), 0, 'opening space does not scan')
    assert.equal(await page.getByRole('button', { name: '开始统计', exact: true }).isDisabled(), false)
    await page.getByRole('button', { name: '开始统计', exact: true }).click()
    await page.locator('.space-browser-footer').filter({ hasText: '30 B' }).waitFor()
    await page.getByText('本次找到的文件共', { exact: false }).waitFor()
    assert.match(await page.locator('.space-measure-note').innerText(), /按文件大小看分布，不代表能释放的空间/)
    assert.equal(await page.locator('.capacity-details').count(), 0)
    assert.equal(await page.locator('.directory-sidebar').count(), 0)
    assert.match(await page.locator('.data-head').innerText(), /文件大小/)
    assert.equal(await page.locator('.space-row').count(), 2)
    await page.locator('.directory-list').getByRole('button', { name: '资料', exact: true }).click()
    await page.locator('.space-breadcrumbs > button').first().waitFor()
    assert.match(await page.locator('.space-row').textContent(), /example.txt/)
    await page.locator('.space-breadcrumbs > button').first().click()
    await page.screenshot({ path: path.join(output, 'capacity.png'), fullPage: true })
    await page.getByRole('button', { name: '日常清理', exact: true }).click()
    await clickWorkspaceTool(page, '空间')
    await page.locator('.space-browser-footer').filter({ hasText: '30 B' }).waitFor()
    assert.equal(await page.evaluate(() => window.capacityCalls), 1, 'returning to the page preserves results without rescanning')
    assert.deepEqual(errors, [])
    console.log(JSON.stringify({ status: 'passed', checks: ['current ' + guideLength + '-step guide', 'no actions during guide', 'persistent dismissal', 'More-only replay', 'narrow viewport', 'Escape', 'complete capacity', 'directory breakdown', 'snapshot retained'], output }))
  } finally {
    await browser.close(); await server.close()
    assert.ok(fixture.startsWith(output + path.sep))
    await fs.rm(fixture, { recursive: true, force: true })
  }
}
run().catch(error => { console.error(error); process.exitCode = 1 })
