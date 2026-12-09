const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { createServer } = require('vite')
const { fileMenu, fileAction } = require('./fixtures/file-menu.cjs')
const { revealWorkspaceTools } = require('./fixtures/workspace-nav.cjs')
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'C:/Users/qsrgu/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright')

async function run() {
  const output = await fs.mkdtemp(path.join(os.tmpdir(), 'trashvoid-residue-workspace-'))
  const server = await createServer({ cacheDir: path.join(output, 'vite-cache'), server: { host: '127.0.0.1', port: 0, watch: null } })
  await server.listen()
  const browser = await chromium.launch({ channel: 'msedge', headless: true })
  try {
    const page = await browser.newPage({ viewport: { width: 1180, height: 800 } }), errors = []
    page.setDefaultTimeout(15000); page.on('pageerror', error => errors.push(error.message))
    page.setDefaultNavigationTimeout(45000)
    await page.addInitScript(() => {
      localStorage.setItem('trashvoid-onboarding-v1', 'done')
      const state = window.residueFixture = { inspected: [], scanned: 0, cleanCalls: 0, legacyCalls: 0, opened: [] }
      const record = { id: '22222222-2222-4222-8222-222222222222', name: 'Example 已卸载应用', path: 'D:\\Apps\\Example', removedAt: Date.now(), installed: false, recorded: true, note: 'TV 保存了卸载前的文件记录；检查时会重新核对，不会直接删除。' }
      const installed = { ...record, id: '33333333-3333-4333-8333-333333333333', name: '已经重新安装的应用', installed: true }
      const empty = { ...record, id: '44444444-4444-4444-8444-444444444444', name: '没有残留的应用' }
      const items = [
        { id: 'engine', kind: 'file', name: 'engine.dll', target: record.path + '\\engine.dll', bytes: 1024, selectable: true, reason: '原安装目录中未变化的程序文件；仍需确认不再使用。' },
        { id: 'helper', kind: 'file', name: 'helper.dll', target: record.path + '\\helper.dll', bytes: 2048, selectable: true, reason: '原安装目录中未变化的程序文件。' },
        { id: 'settings', kind: 'file', name: 'settings.json', target: record.path + '\\settings.json', bytes: 400, selectable: false, reason: '此类型可能保存用户数据，保留供查看。' }
      ]
      window.trashVoidAPI = {
        listDrives: async () => [{ letter: 'C:', usedGb: 100, totalGb: 256 }], loadScanCache: async () => null,
        getApplicationInventory: async () => ({ items: [], warnings: [], phase: 'complete' }), getApplicationDetails: async () => ({ items: [], warnings: [] }),
        uninstallResidueHistory: async () => ({ records: [record, installed, empty], warnings: [] }),
        inspectUninstallHistory: async id => { state.inspected.push(id); if (id === empty.id) return { token: 'empty-token', name: empty.name, warnings: ['本次没有可列出的残留。'], items: [] }; if (id !== record.id) throw Error('reinstalled must not inspect'); return { token: 'preview-token', name: record.name, warnings: [], items: sessionStorage.getItem('fixture-cleaned') ? items.filter(item => item.id !== 'engine') : items } },
        cleanUninstallResidue: (token, ids) => new Promise(resolve => {
          if (token !== 'preview-token' || JSON.stringify(ids) !== '["engine"]') throw Error('unexpected cleanup selection')
          state.cleanCalls++; state.progress?.({ token, total: 1, completed: 0, name: 'engine.dll' })
          state.finish = () => { sessionStorage.setItem('fixture-cleaned', 'yes'); resolve({ cleaned: 1, skipped: 0, backupId: 'backup', results: [{ name: 'engine.dll', message: '已放入回收站。' }] }) }
        }),
        onResidueProgress: callback => { state.progress = callback; return () => { state.progress = null } },
        findLeftovers: async () => { state.scanned++; return { items: [
          { id: 'wechat', owner: '微信', name: 'WeChat', path: 'C:\\Users\\Example\\AppData\\Roaming\\Tencent\\WeChat', bytes: 512 * 1024 ** 2, partial: false, selectable: false, what: '微信可能留下的数据目录，其中也可能有账号、设置、存档或其他个人内容。', evidence: ['目录名称符合本地已知软件规则：wechat', '便携版或未登记的应用仍可能在使用它'], handling: '默认保留。先查看内容，再确认是否仍需要。' },
          { id: 'wechat-local', owner: '微信', name: 'Weixin', path: 'C:\\Users\\Example\\AppData\\Local\\Tencent\\Weixin', bytes: 50 * 1024 ** 2, partial: true, selectable: false, what: '微信可能留下的数据目录。', evidence: ['目录名称符合本地已知软件规则：weixin'], handling: '默认保留。' }
        ], warnings: ['部分目录没有完整统计，显示的大小可能偏小。'], partial: true, token: null } },
        trashLeftover: async () => { state.legacyCalls++; throw Error('never delete old folders') },
        showItemInFolder: async target => { state.opened.push(target); return true },
        uninstallRecoveryHistory: async () => ({ records: [], warnings: [] }), aiSettings: async () => ({ enabled: false })
      }
    })
    const url = 'http://127.0.0.1:' + server.httpServer.address().port
    await page.goto(url)
    await revealWorkspaceTools(page)
    await page.getByRole('button', { name: '更多', exact: true }).click()
    assert.equal(await page.locator('.more-tools').getByRole('button', { name: '卸载残留', exact: true }).count(), 0)
    const sidebar = page.locator('.workspace-subnav').getByRole('button', { name: '卸载残留', exact: true })
    assert.equal(await sidebar.count(), 1, 'residue has its own sidebar entry')
    assert.equal(await page.locator('.workspace-subnav').getByRole('button', { name: '应用', exact: true }).count(), 1)
    await sidebar.click()
    const workspace = page.locator('.leftovers-page')
    assert.equal(await workspace.locator('.workspace-heading p').count(), 0)
    await workspace.getByText('Example 已卸载应用', { exact: true }).waitFor()
    assert.equal(await sidebar.getAttribute('aria-current'), 'page')
    assert.equal(await page.evaluate(() => window.residueFixture.scanned), 0, 'opening page must not silently scan old directories')
    const liveRow = workspace.locator('.record-row').filter({ hasText: '已经重新安装的应用' })
    assert.ok(await liveRow.getByRole('button', { name: '查看残留', exact: true }).isDisabled())
    const row = workspace.locator('.record-row').filter({ hasText: 'Example 已卸载应用' })
    await row.getByRole('button', { name: '查看残留', exact: true }).click()
    const panel = workspace.locator('.leftovers-detail .residue-panel')
    await panel.getByText('engine.dll', { exact: true }).waitFor()
    const checkUnframed = async target => {
      const appearance = await target.evaluate(el => {
        const details = el.closest('.leftovers-detail') || el, table = el.querySelector('.residue-table'), bulk = el.querySelector('.residue-actions'), bar = el.querySelector('.residue-bar')
        const padding = parseFloat(getComputedStyle(bar).paddingRight) || 0
        return { detailsBorder: '', detailsBackground: '', detailsPadding: '', tableBorder: getComputedStyle(table).borderTopWidth, tableRadius: getComputedStyle(table).borderRadius,
          rightAligned: Math.abs(bulk.getBoundingClientRect().right - (bar.getBoundingClientRect().right - padding)) <= 1 }
      })
      assert.deepEqual(appearance, { detailsBorder: '', detailsBackground: '', detailsPadding: '', tableBorder: '0px', tableRadius: '0px', rightAligned: true })
    }
    await checkUnframed(panel)
    assert.equal(await panel.locator('input:checked').count(), 0)
    assert.ok(await panel.getByRole('checkbox', { name: '选择 settings.json' }).isDisabled())
    const engineRow = panel.locator('.residue-row').filter({ hasText: 'engine.dll' })
    const settingsRow = panel.locator('.residue-row').filter({ hasText: 'settings.json' })
    const detail = panel.getByRole('region', { name: '当前残留项目详情' })
    assert.equal(await detail.count(), 0)
    assert.equal(await panel.locator('.residue-row .file-action-trigger').count(), 0)
    await engineRow.getByRole('button', { name: 'engine.dll', exact: true }).click()
    const engineMenu = detail
    assert.ok(await engineMenu.getByRole('button', { name: '位置', exact: true }).isEnabled())
    assert.ok(await engineMenu.getByRole('button', { name: '识别', exact: true }).isEnabled())
    assert.equal(await engineMenu.getByRole('button', { name: /删除|回收站/ }).count(), 0, 'deleting happens through the selection bar, not the row menu')
    await settingsRow.getByRole('button', { name: 'settings.json', exact: true }).click()
    assert.equal(await detail.count(), 1)
    await detail.getByRole('heading', { name: 'settings.json', exact: true }).waitFor()
    await page.screenshot({ path: path.join(output, 'residue-single-detail.png'), fullPage: true })
    assert.equal(await panel.locator('input:checked').count(), 0, 'opening details does not select for cleanup')
    const settingsMenu = detail
    assert.ok(await settingsMenu.getByRole('button', { name: '位置', exact: true }).isEnabled())
    await detail.getByRole('button', { name: '收起详情', exact: true }).click()
    assert.equal(await detail.count(), 0)
    assert.ok(await panel.locator('.residue-actions').getByRole('button', { name: '清理所选（0）', exact: true }).isDisabled())
    await page.keyboard.press('Escape')
    assert.equal(await page.evaluate(() => window.residueFixture.scanned), 0, 'entering the workspace must not start scanning old folders')
    await workspace.getByRole('button', { name: '检查旧目录', exact: true }).click()
    await workspace.locator('.old-residue-group').waitFor()
    assert.equal(await workspace.locator('.old-residue-group').count(), 1, 'same application data folders are grouped together')
    await workspace.locator('.old-residue-group>summary').click()
    assert.equal(await workspace.locator('.old-flat-row.is-child').getByRole('button', { name: /删除|清理|回收站/ }).count(), 0)
    assert.equal(await workspace.locator('.old-flat-row.is-child').locator('.file-action-trigger').count(), 0, 'old folders keep their actions on the right')
    const oldRow = workspace.locator('.old-flat-row.is-child').first()
    await oldRow.click()
    const oldDetail = workspace.locator('.leftovers-detail').filter({ hasText: oldRow ? '' : '' })
    const oldMenu = await fileMenu(page, workspace.locator('.leftovers-detail').first())
    assert.equal(await oldMenu.getByRole('button', { name: /删除|清理|回收站/ }).count(), 0)
    await oldMenu.getByRole('button', { name: '位置', exact: true }).click()
    assert.equal((await page.evaluate(() => window.residueFixture.opened)).length, 1)
    await workspace.locator('.leftovers-detail').getByRole('button', { name: '收起', exact: true }).click()
    await workspace.getByRole('tab', { name: /^通过 TV 卸载/ }).click()
    await workspace.getByRole('button', { name: '查看残留', exact: true }).first().click()
    await workspace.locator('.leftovers-detail .residue-panel').waitFor()
    for (const width of [1180, 960, 620]) {
      await page.setViewportSize({ width, height: 800 })
      await checkUnframed(panel)
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), 'no page-wide horizontal overflow')
      assert.ok(await workspace.locator('.record-summary').first().evaluate(el => { const content = el.firstElementChild.getBoundingClientRect(), button = el.lastElementChild.getBoundingClientRect(); return content.right <= button.left + 1 }), 'record text and action do not overlap')
      await page.screenshot({ path: path.join(output, 'residue-' + width + '.png'), fullPage: true })
    }
    await page.setViewportSize({ width: 1180, height: 800 })
    await panel.locator('.residue-row').filter({ hasText: 'engine.dll' }).locator('.el-checkbox').click()
    await panel.locator('.residue-actions').getByRole('button', { name: '清理所选（1）', exact: true }).click()
    const confirm = page.getByRole('dialog', { name: '确认清理所选残留' })
    await confirm.getByRole('button', { name: '取消', exact: true }).click()
    assert.equal(await page.evaluate(() => window.residueFixture.cleanCalls), 0)
    await panel.locator('.residue-actions').getByRole('button', { name: '清理所选（1）', exact: true }).click()
    const single = page.getByRole('dialog', { name: '确认清理所选残留' })
    assert.match(await single.textContent(), /回收站.*engine\.dll/s)
    assert.doesNotMatch(await single.textContent(), /helper\.dll/)
    await single.getByRole('button', { name: '确认清理', exact: true }).click()
    await panel.getByRole('status').waitFor()
    assert.ok(await page.getByRole('button', { name: '日常清理', exact: true }).isDisabled())
    assert.ok(await workspace.getByRole('button', { name: '检查旧目录', exact: true }).isDisabled())
    await page.evaluate(() => window.residueFixture.finish())
    await page.waitForFunction(() => window.residueFixture.inspected.length >= 2)
    await panel.getByText('helper.dll', { exact: true }).waitFor()
    assert.equal(await panel.getByText('engine.dll', { exact: true }).count(), 0)
    assert.equal(await detail.count(), 0, 'refresh clears the old details')
    await panel.getByRole('button', { name: 'helper.dll', exact: true }).click()
    assert.ok(await detail.getByRole('button', { name: '位置', exact: true }).isEnabled())
    await page.keyboard.press('Escape')
    assert.equal(await page.evaluate(() => window.residueFixture.legacyCalls), 0)
    await page.reload(); await revealWorkspaceTools(page); await sidebar.click(); await row.getByRole('button', { name: '查看残留', exact: true }).click()
    await panel.getByText('settings.json', { exact: true }).waitFor()
    assert.equal(await panel.getByText('engine.dll', { exact: true }).count(), 0)
    await page.getByRole('button', { name: '日常清理', exact: true }).click()
    await page.evaluate(() => window.dispatchEvent(new CustomEvent('trashvoid-open-leftovers', { detail: { historyId: '22222222-2222-4222-8222-222222222222' } })))
    await workspace.locator('.residue-panel').getByText('settings.json', { exact: true }).waitFor()
    const emptyRow = workspace.locator('.record-row').filter({ hasText: '没有残留的应用' })
    await emptyRow.getByRole('button', { name: '查看残留', exact: true }).click()
    const emptyPanel = workspace.locator('.leftovers-detail .residue-panel')
    await emptyPanel.getByText('没有可列出的残留。', { exact: true }).waitFor()
    await checkUnframed(emptyPanel)
    assert.equal(await emptyPanel.locator('.residue-delete').count(), 0)
    const emptyActions = emptyPanel.locator('.residue-actions')
    assert.ok(await emptyActions.getByRole('button', { name: '清理所选（0）', exact: true }).isDisabled())
    assert.ok(await emptyActions.getByRole('button', { name: '重新检查', exact: true }).isEnabled())
    await page.keyboard.press('Escape')
    await page.screenshot({ path: path.join(output, 'residue-empty-unframed.png'), fullPage: true })
    assert.deepEqual(errors, [])
    console.log(JSON.stringify({ checks: 24, passed: true, screenshots: output, realApplicationsOrFilesDeleted: false }))
  } finally { await browser.close(); await server.close() }
}
run().catch(error => { console.error(error); process.exitCode = 1 })
