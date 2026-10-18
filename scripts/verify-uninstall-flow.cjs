const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { createServer } = require('vite')
const { fileMenu, fileAction } = require('./fixtures/file-menu.cjs')
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'C:/Users/qsrgu/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright')

async function run() {
  const output = await fs.mkdtemp(path.join(os.tmpdir(), 'trashvoid-uninstall-ui-'))
  const server = await createServer({ cacheDir:path.join(output,'vite-cache'), server: { host: '127.0.0.1', port: 5194, strictPort: true, watch: null } })
  await server.listen()
  const browser = await chromium.launch({ channel: 'msedge', headless: true })
  try {
    const page = await browser.newPage({ viewport: { width: 1180, height: 780 } })
    page.setDefaultTimeout(12000)
    const errors = []
    page.on('pageerror', error => errors.push(error.message))
    await page.addInitScript(() => {
      localStorage.setItem('trashvoid-onboarding-v1', 'done')
      const fixture = window.uninstallFixture = { prepared: [], executions: 0, removed: false, cleaned: 0, restored: 0 }
      const app = { id: 'registered-fixture', name: 'Example 应用', publisher: 'Example Inc.', version: '2.0.0', installed: '20260926', bytes: 88.27 * 1024 ** 3, sizeScope: 'registry-estimate', source: 'installed-registry', identityVerified: true, identitySourceLabel: 'Windows 安装登记', architectureLabel: '64 位', location: 'C:\\Apps\\Example', uninstallAvailable: true, purposeSummary: '这是测试用的应用条目。' }
      const drive = { letter: 'C:', usedGb: 150, totalGb: 256, usedBytes: 150 * 1024 ** 3, freeBytes: 106 * 1024 ** 3 }
      const inventory = async () => ({ items: fixture.removed ? [] : [app], phase: 'complete', warnings: [] })
      window.trashVoidAPI = {
        listDrives: async () => [drive], loadScanCache: async () => null,
        getApplicationInventory: inventory, getApplicationDetails: inventory,
        getSchedule: async () => ({ enabled: false }), getScheduleHistory: async () => ({ runs: [] }),
        prepareApplicationUninstall: async reference => { fixture.prepared.push(structuredClone(reference)); return { token: 'confirm-token', name: app.name, publisher: app.publisher, version: app.version, kind: 'desktop', description: '将启动应用自带的卸载程序。' } },
        executeApplicationUninstall: async token => { if (token !== 'confirm-token') throw Error('invalid token'); fixture.executions++; return { id: 'job-1', state: 'running', name: app.name, message: '正在等待应用卸载程序完成…' } },
        applicationUninstallStatus: async () => { fixture.removed = true; return { id: 'job-1', state: 'removed', name: app.name, message: '应用已从安装清单移除。', canInspectRemainder: true } },
        applicationUninstallRemainder: async () => ({ token: 'residue-token', name: app.name, warnings: ['配置、存档与归属不明的内容保留。'], items: [
          { id: 'engine', kind: 'file', name: 'engine.dll', target: app.location + '\\engine.dll', bytes: 102400, selectable: true, reason: '原安装目录中未变化的程序文件；仍需确认不再使用。' },
          { id: 'registry', kind: 'registry-value', name: 'Example 启动项', target: 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run → Example (64 位视图)', bytes: 0, selectable: true, reason: '与卸载前记录一致，且原程序已不存在。' },
          { id: 'settings', kind: 'file', name: 'settings.json', target: app.location + '\\settings.json', bytes: 1024, selectable: false, reason: '此类型可能保存用户数据，保留供查看。' }
        ] }),
        onResidueProgress: callback => { fixture.progress = callback; return () => { fixture.progress = null } },
        cleanUninstallResidue: (token, ids) => new Promise(resolve => {
          if (token !== 'residue-token' || JSON.stringify(ids) !== JSON.stringify(['engine', 'registry'])) throw Error('invalid cleanup selection')
          fixture.cleaned++
          fixture.progress?.({ token, completed: 0, total: ids.length, name: 'engine.dll' })
          fixture.finishCleanup = () => {
            sessionStorage.setItem('recovery-fixture', JSON.stringify({ id: 'backup-fixture', name: app.name, createdAt: Date.now(), files: 1, registry: 1, pending: 2, restored: 0 }))
            resolve({ backupId: 'backup-fixture', cleaned: 2, skipped: 0, results: [{ name: 'engine.dll', message: '已放入回收站。' }, { name: 'Example 启动项', message: '已备份并移除登记。' }] })
          }
        }),
        uninstallRecoveryHistory: async () => ({ records: sessionStorage.getItem('recovery-fixture') ? [JSON.parse(sessionStorage.getItem('recovery-fixture'))] : [], warnings: [] }),
        restoreUninstallResidue: async id => {
          if (id !== 'backup-fixture') throw Error('invalid backup')
          fixture.restored++
          const record = JSON.parse(sessionStorage.getItem('recovery-fixture')); record.pending = 0; record.restored = 2
          sessionStorage.setItem('recovery-fixture', JSON.stringify(record))
          return { restored: 2, skipped: 0, results: [{ name: 'engine.dll', status: 'restored' }, { name: 'Example 启动项', status: 'restored' }] }
        },
        showItemInFolder: async () => true, aiSettings: async () => ({ enabled: false }),
        searchLocal: async () => ({ items: [{ ...app, id: 'search-item', kind: 'software', path: app.location }], checked: 1 }), onSearchProgress: () => () => {}, cancelSearch: () => {},
        onCapacityProgress: () => () => {},
        scanCapacity: async () => ({ drive, bytes: 100, files: 1, unreadable: 0, linksSkipped: 0, duplicateLinks: 0, scannedAt: new Date().toISOString(), usedSpaceDifference: 0, roots: [], issues: [], adviceToken: 'advice-token', advice: { groups: [{ key: 'confirm', title: '确认不用再删除', items: [{ ...app, itemType: 'app', summary: app.purposeSummary, action: 'uninstall', path: app.location }] }] } })
      }
    })
    await page.goto('http://127.0.0.1:5194')
    await page.getByRole('button', { name: '应用', exact: true }).click()
    const row = page.locator('.application-row').first()
    await row.waitFor()
    assert.equal(await page.getByRole('button', { name: '更多', exact: true }).count(), 1) // Only the main navigation remains.
    assert.equal(await page.getByText('辅助迁移', { exact: true }).count(), 0)
    const bounds = await row.evaluate(el => ({ titleRight: el.querySelector('.application-ident').getBoundingClientRect().right, sizeLeft: el.querySelector('.application-size').getBoundingClientRect().left }))
    assert.ok(bounds.titleRight <= bounds.sizeLeft)
    await page.screenshot({ path: path.join(output, 'applications.png') })
    await fileAction(page, row, '卸载')
    const dialog = page.getByRole('dialog', { name: /卸载/ })
    await dialog.getByRole('button', { name: '开始卸载' }).waitFor()
    assert.equal(await page.evaluate(() => window.uninstallFixture.executions), 0)
    await dialog.getByRole('button', { name: '取消', exact: true }).click()
    assert.equal(await page.evaluate(() => window.uninstallFixture.executions), 0)
    await fileAction(page, row, '卸载')
    await dialog.getByRole('button', { name: '开始卸载' }).click()
    await dialog.getByText('应用已从安装清单移除。', { exact: true }).waitFor()
    assert.equal(await page.evaluate(() => window.uninstallFixture.executions), 1)
    const residue = dialog.locator('.residue-panel')
    await residue.getByText('engine.dll', { exact: true }).waitFor().catch(async error => {
      await page.screenshot({ path: path.join(output, 'residue-failure.png') })
      console.error(JSON.stringify({ output, layout: await residue.evaluate(el => [...el.querySelectorAll('.data-title,.data-cell,.data-row,.residue-table')].map(item => ({ class: item.className, rect: item.getBoundingClientRect().toJSON(), display: getComputedStyle(item).display, font: getComputedStyle(item).fontSize }))) }))
      throw error
    })
    assert.equal(await residue.locator('input:checked').count(), 0)
    assert.ok(await (await fileMenu(page, residue.locator('.residue-actions'))).getByRole('button', { name: '清理所选（0）' }).isDisabled())
    await page.keyboard.press('Escape')
    assert.ok(await residue.getByRole('checkbox', { name: '选择 settings.json' }).isDisabled())
    await page.screenshot({ path: path.join(output, 'uninstall-result.png') })
    await page.setViewportSize({ width: 620, height: 780 })
    assert.ok(await residue.locator('.residue-table').evaluate(el => el.scrollWidth > el.clientWidth))
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth))
    await page.screenshot({ path: path.join(output, 'residue-narrow.png') })
    await page.setViewportSize({ width: 1180, height: 780 })
    await residue.locator('.data-row').filter({ has: page.getByText('engine.dll', { exact: true }) }).locator('.el-checkbox').click()
    await residue.locator('.data-row').filter({ has: page.getByText('Example 启动项', { exact: true }) }).locator('.el-checkbox').click()
    assert.ok(await residue.getByRole('checkbox', { name: '选择 engine.dll' }).isChecked())
    assert.ok(await residue.getByRole('checkbox', { name: '选择 Example 启动项' }).isChecked())
    await fileAction(page, residue.locator('.residue-actions'), '清理所选（2）')
    const confirmation = page.getByRole('dialog', { name: '确认清理所选残留' })
    await confirmation.getByRole('button', { name: '取消', exact: true }).click()
    assert.equal(await page.evaluate(() => window.uninstallFixture.cleaned), 0)
    await fileAction(page, residue.locator('.residue-actions'), '清理所选（2）')
    await confirmation.getByRole('button', { name: '确认清理', exact: true }).click()
    await residue.getByRole('status').waitFor()
    assert.ok(await dialog.getByRole('button', { name: '扫描卸载残留' }).isDisabled())
    assert.equal(await dialog.getByRole('button', { name: '关闭', exact: true }).count(), 0)
    await page.evaluate(() => window.uninstallFixture.finishCleanup())
    await residue.getByText('已处理 2 项，0 项未处理。', { exact: true }).waitFor()
    await residue.getByRole('button', { name: '打开本次恢复记录' }).click()
    const recovery = page.getByRole('dialog', { name: '清理恢复记录', exact: true })
    await (await fileMenu(page, recovery)).getByRole('button', { name: '恢复', exact: true }).waitFor()
    await page.keyboard.press('Escape')
    await page.screenshot({ path: path.join(output, 'recovery-record.png') })
    await recovery.getByRole('button', { name: '关闭', exact: true }).click()
    await dialog.getByRole('button', { name: '关闭', exact: true }).click()
    await page.locator('.workspace-nav-links').getByRole('button', { name: '搜索', exact: true }).click()
    await page.locator('form').getByRole('button', { name: '搜索', exact: true }).click()
    await fileAction(page, page.locator('.search-result'), '卸载')
    await dialog.getByRole('button', { name: '开始卸载' }).waitFor()
    assert.equal(await page.evaluate(() => window.uninstallFixture.prepared.at(-1).source), 'search')
    await dialog.getByRole('button', { name: '取消', exact: true }).click()
    await page.locator('.workspace-subnav').getByRole('button', { name: '日常清理', exact: true }).click()
    await page.getByRole('button', { name: '空间', exact: true }).click()
    await page.getByRole('button', { name: '开始完整统计' }).click()
    await page.getByRole('button', { name: '清理建议', exact: true }).click()
    await page.locator('.advice-heading').filter({ hasText: '应用' }).click()
    await fileAction(page, page.locator('.advice-list .space-actions'), '卸载')
    await dialog.getByRole('button', { name: '开始卸载' }).waitFor()
    const reference = await page.evaluate(() => window.uninstallFixture.prepared.at(-1))
    assert.equal(reference.source, 'advice'); assert.equal(reference.token, 'advice-token')
    assert.equal(await page.evaluate(() => window.uninstallFixture.executions), 1)
    await dialog.getByRole('button', { name: '取消', exact: true }).click()
    await page.reload()
    await page.getByRole('button', { name: '更多', exact: true }).click()
    await page.getByRole('button', { name: '清理恢复记录', exact: true }).click()
    await fileAction(page, recovery, '恢复')
    const restoreConfirm = page.getByRole('dialog', { name: '恢复 Example 应用', exact: true })
    await restoreConfirm.getByRole('button', { name: '取消', exact: true }).click()
    assert.equal(await page.evaluate(() => window.uninstallFixture.restored), 0)
    await fileAction(page, recovery, '恢复')
    await restoreConfirm.getByRole('button', { name: '开始恢复', exact: true }).click()
    await recovery.getByText('已恢复 2 项，0 项已跳过。', { exact: true }).waitFor()
    await restoreConfirm.waitFor({ state: 'hidden' })
    assert.ok(await (await fileMenu(page, recovery)).getByRole('button', { name: '已恢复', exact: true }).isDisabled())
    await page.screenshot({ path: path.join(output, 'recovery-result.png') })
    assert.deepEqual(errors, [])
    console.log(JSON.stringify({ status: 'passed', checks: ['confirmation before execution', 'cancel does not uninstall or clean', 'result and refresh', 'residue selection and protected items', 'cleanup progress and busy guard', 'history survives reload', 'restore confirmation and result', 'narrow table scrolling', 'applications/search/advice entry points', 'removed migration', 'non-overlapping size column'], screenshots: output }))
  } finally { await browser.close(); await server.close() }
}
run().catch(error => { console.error(error); process.exitCode = 1 })
