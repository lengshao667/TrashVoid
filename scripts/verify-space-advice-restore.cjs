const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const path = require('node:path')
const os = require('node:os')
const { createServer } = require('vite')
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'C:/Users/qsrgu/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright')
const { buildSpaceAdvice, publicSpaceAdvice } = require('../electron/space-advisor')

async function run() {
  const output = await fs.mkdtemp(path.join(os.tmpdir(), 'tv-advice-restore-ui-'))
  const server = await createServer({ cacheDir: path.join(output, 'vite-cache'), server: { host: '127.0.0.1', port: 0, watch: null } })
  await server.listen()
  const browser = await chromium.launch({ channel: 'msedge', headless: true })
  try {
    const MB = 1024 ** 2
    const advice = publicSpaceAdvice(buildSpaceAdvice({ drive: 'C:', candidates: [{ id: 'video', name: '恢复推荐测试视频.mp4', path: 'C:\\Users\\Tester\\Videos\\很长但普通的测试文件夹名称_ABCDEFGHIJKLMN\\另一个需要换行显示的位置_ABCDEFGHIJKLMN\\恢复推荐测试视频.mp4', bytes: 600 * MB, mtimeMs: Date.now() - 86400000 }],
      apps: [{ id: 'editor', name: '恢复推荐测试应用', location: 'C:\\Apps\\Editor', bytes: 500 * MB, uninstallAvailable: true }] }))
    const page = await browser.newPage({ viewport: { width: 1180, height: 800 } }), errors = []
    page.setDefaultTimeout(15000); page.on('pageerror', error => errors.push(error.message))
    page.setDefaultNavigationTimeout(45000)
    await page.addInitScript(advice => {
      localStorage.setItem('trashvoid-onboarding-v1', 'done')
      const state = window.restoreFixture = { scans: 0, missing: false, expired: false, mutations: 0, restores: [], positions: [] }
      const load = () => JSON.parse(localStorage.getItem('restore-fixture-kept') || '[]')
      const rows = advice.groups.flatMap(group => group.items)
      const drive = { letter: 'C:', usedGb: 30, totalGb: 100 }
      window.trashVoidAPI = {
        listDrives: async () => [drive], loadScanCache: async () => null, getApplicationInventory: async () => ({ items: [], phase: 'complete' }),
        listSpaceAdviceKept: async () => load(), onCapacityProgress: () => () => {},
        scanCapacity: async (_drive, _id, options) => {
          if (options?.root !== 'C:\\') throw Error('explicit scope required')
          const keptItems = load(), keys = new Set(keptItems.map(item => item.key)), token = 'scan-' + (++state.scans)
          return { drive, root: 'C:\\', bytes: 600 * 1024 ** 2, files: 1, roots: [], issues: [], scannedAt: new Date().toISOString(), capacityToken: token, adviceToken: token,
            advice: { ...advice, keptItems, groups: advice.groups.map(group => ({ ...group, items: group.items.filter(item => !keys.has(item.preferenceKey)) })) } }
        },
        keepSpaceAdvice: async (_token, id) => {
          const row = rows.find(item => item.id === id)
          const records = [{ key: row.preferenceKey, name: row.name, path: row.path, itemType: row.itemType }, ...load().filter(item => item.key !== row.preferenceKey)]
          localStorage.setItem('restore-fixture-kept', JSON.stringify(records)); return records
        },
        restoreSpaceAdvice: async (key, token) => {
          state.restores.push({ key, token })
          const records = load().filter(item => item.key !== key); localStorage.setItem('restore-fixture-kept', JSON.stringify(records))
          if (state.expired) return { records, key, status: 'needs-scan', groups: [], message: '推荐设置已恢复，但当前统计已过期。请重新统计后查看。' }
          if (state.missing) return { records, key, status: 'not-recommended', groups: [], message: '推荐设置已恢复，但这个文件已不存在，未加入建议。' }
          return { records, key, status: 'restored', message: '已恢复推荐，项目已重新出现在清理建议中。', groups: advice.groups.map(group => ({ ...group, items: group.items.filter(item => item.preferenceKey === key) })).filter(group => group.items.length) }
        },
        trashSpaceAdvice: async () => { state.mutations++; throw Error('No file deletion allowed') },
        showItemInFolder: async target => { state.positions.push(target); return true },
        prepareApplicationUninstall: async () => { state.mutations++; throw Error('No application uninstall allowed') }
      }
    }, advice)
    async function action(row, name) {
      const trigger = row.locator('.file-action-trigger').first(), id = await trigger.getAttribute('aria-controls')
      await trigger.click()
      await page.locator('[id=' + JSON.stringify(id) + ']').getByRole('button', { name, exact: true }).click()
    }
    const file = page.locator('.advice-list .data-row').filter({ hasText: '恢复推荐测试视频.mp4' })
    const app = page.locator('.advice-list .data-row').filter({ hasText: '恢复推荐测试应用' })
    const keptFile = page.locator('.advice-kept-row').filter({ hasText: '恢复推荐测试视频.mp4' })
    const keptApp = page.locator('.advice-kept-row').filter({ hasText: '恢复推荐测试应用' })
    await page.goto('http://127.0.0.1:' + server.httpServer.address().port)
    await page.getByRole('button', { name: '空间', exact: true }).click()
    await page.getByRole('button', { name: '开始统计', exact: true }).click()
    await file.waitFor(); await action(file, '保留，不再推荐')
    await page.locator('.advice-heading').filter({ hasText: '应用' }).click()
    await action(app, '还在用，不再推荐')
    await page.getByRole('button', { name: '重新统计', exact: true }).click()
    await page.waitForFunction(() => window.restoreFixture.scans === 2)
    assert.equal(await file.count(), 0); assert.equal(await app.count(), 0)
    await page.locator('.advice-kept>summary').click()
    for (const width of [1180, 960, 620]) {
      await page.setViewportSize({ width, height: 800 })
      assert.ok(await keptFile.evaluate(el => {
        const name = el.querySelector('strong').getBoundingClientRect(), path = el.querySelector('.data-path').getBoundingClientRect(), menu = el.querySelector('.file-action-trigger').getBoundingClientRect()
        return path.top >= name.bottom && path.right <= menu.left && el.scrollWidth <= el.clientWidth + 1
      }), 'kept path occupies its own line without covering the options menu')
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1))
      await page.screenshot({ path: path.join(output, 'kept-path-' + width + '.png'), fullPage: true })
    }
    await page.setViewportSize({ width: 1180, height: 800 })
    await action(keptFile, '位置')
    assert.ok((await page.evaluate(() => window.restoreFixture.positions))[0].endsWith('恢复推荐测试视频.mp4'))
    await action(keptFile, '恢复推荐')
    await file.waitFor(); assert.equal(await page.evaluate(() => window.restoreFixture.scans), 2)
    assert.equal(await file.locator('.file-action-trigger').count(), 1)
    assert.equal(await page.getByText('位置与处理影响', { exact: true }).count(), 0)
    await action(file, '位置')
    assert.equal((await page.evaluate(() => window.restoreFixture.positions)).length, 2)
    assert.equal(await page.locator('.advice-kept-row').count(), 1)
    assert.equal((await page.evaluate(() => window.restoreFixture.restores))[0].token, 'scan-2')
    await action(keptApp, '恢复推荐')
    await app.waitFor(); assert.equal(await page.evaluate(() => window.restoreFixture.scans), 2)
    assert.equal(await page.locator('.advice-kept-row').count(), 0)
    await page.screenshot({ path: path.join(output, 'restored-immediately.png'), fullPage: true })
    await page.getByRole('button', { name: '日常清理', exact: true }).click()
    await page.getByRole('button', { name: '空间', exact: true }).click(); await file.waitFor()
    assert.equal(await page.evaluate(() => window.restoreFixture.scans), 2)
    await action(file, '保留，不再推荐')
    await page.locator('.advice-kept>summary').click()
    await page.evaluate(() => { window.restoreFixture.missing = true })
    await action(keptFile, '恢复推荐')
    await page.locator('.space-notice').getByText(/这个文件已不存在/).waitFor()
    assert.equal(await file.count(), 0); assert.equal(await page.locator('.advice-kept-row').count(), 0)
    await page.evaluate(() => { window.restoreFixture.missing = false })
    const appHeading = page.locator('.advice-heading').filter({ hasText: '应用' })
    if (await appHeading.getAttribute('aria-expanded') !== 'true') await appHeading.click()
    await action(app, '还在用，不再推荐')
    await page.locator('.advice-kept>summary').click()
    await page.evaluate(() => { window.restoreFixture.expired = true })
    await action(keptApp, '恢复推荐')
    await page.locator('.space-notice').getByText(/当前统计已过期/).waitFor()
    assert.equal(await app.count(), 0); assert.equal(await page.evaluate(() => window.restoreFixture.mutations), 0)
    assert.deepEqual(errors, [])
    console.log(JSON.stringify({ passed: true, checks: 14, fullDiskScansOnRestore: 0, fileOrAppMutations: 0, output }))
  } finally { await browser.close(); await server.close() }
}
run().catch(error => { console.error(error); process.exitCode = 1 })
