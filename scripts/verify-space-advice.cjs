const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { createServer } = require('vite')
const { fileMenu, fileAction } = require('./fixtures/file-menu.cjs')
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'C:/Users/qsrgu/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright')
const { buildSpaceAdvice, publicSpaceAdvice } = require('../electron/space-advisor')
async function run() {
  const output = await fs.mkdtemp(path.join(os.tmpdir(), 'tv-space-advice-ui-'))
  const server = await createServer({ cacheDir: path.join(output, 'vite-cache'), server: { host: '127.0.0.1', port: 0, watch: null } }); await server.listen()
  const browser = await chromium.launch({ channel: 'msedge', headless: true })
  try {
    const GB = 1024 ** 3, now = Date.now()
    const candidates = [
      { id: 'installer', name: '编辑器安装包_长期留存_2026_setup.exe', path: 'C:\\Users\\Tester\\Downloads\\编辑器安装包_长期留存_2026_setup.exe', bytes: GB, mtimeMs: now - 30 * 86400000 },
      { id: 'video', name: '个人录屏_需要自己确认是否保留_2026.mp4', path: 'C:\\Users\\Tester\\Videos\\个人录屏_需要自己确认是否保留_2026.mp4', bytes: 2 * GB, mtimeMs: now - 100 * 86400000 },
      { id: 'system', name: 'system-do-not-delete.msi', path: 'C:\\Windows\\Installer\\system-do-not-delete.msi', bytes: 20 * GB, mtimeMs: now },
      { id: 'unknown', name: 'unknown-do-not-delete.bin', path: 'C:\\Unknown\\unknown-do-not-delete.bin', bytes: 10 * GB, mtimeMs: now }
    ]
    const apps = [{ id: 'editor', name: 'Editor 用途与使用情况需要确认的应用', location: 'C:\\Apps\\Editor', bytes: 4 * GB, installed: '20260101', purposeSummary: '用于编辑文档。', sizeScope: 'registry-estimate', uninstallAvailable: true }]
    const advice = publicSpaceAdvice(buildSpaceAdvice({ candidates, apps, drive: 'C:', now }))
    const page = await browser.newPage({ viewport: { width: 1180, height: 900 } }); page.setDefaultTimeout(12000)
    const errors = []; page.on('pageerror', error => errors.push(error.message))
    await page.addInitScript(({ advice, GB }) => {
      localStorage.setItem('trashvoid-onboarding-v1', 'done')
      const load = () => JSON.parse(localStorage.getItem('test-kept') || '[]')
      const drive = { letter: 'C:', usedBytes: 80 * GB, freeBytes: 20 * GB, usedGb: 80, totalGb: 100 }
      window.adviceTest = { deletes: 0, uninstallRequests: 0, scans: 0, failKeep: false }
      addEventListener('trashvoid-uninstall-request', () => window.adviceTest.uninstallRequests++)
      window.trashVoidAPI = {
        listDrives: async () => [drive], loadScanCache: async () => null,
        getApplicationInventory: async () => ({ items: [] }), aiSettings: async () => ({ enabled: false }),
        listSpaceAdviceKept: async () => { if (location.search.includes('broken=1')) throw Error('保留清单无法读取'); return load() },
        onCapacityProgress: () => () => {},
        scanCapacity: async () => {
          const keptItems = load(), keys = new Set(keptItems.map(item => item.key)), token = 'scan-' + (++window.adviceTest.scans)
          return { drive, bytes: 40 * GB, files: 12, unreadable: 1, linksSkipped: 0, duplicateLinks: 0, partial: true,
            scannedAt: new Date().toISOString(), usedSpaceDifference: 40 * GB, issues: [], capacityToken: token, adviceToken: token,
            roots: [{ name: 'Windows', path: 'C:\\Windows', bytes: 20 * GB, files: 2, hasChildren: true, summary: '系统运行文件，建议保留。' }],
            advice: { ...advice, keptItems, groups: [...advice.groups.map(group => ({ ...group, items: group.items.filter(item => !keys.has(item.preferenceKey)) })),
              { key: 'forbidden', title: '禁止删除', items: [{ id: 'legacy', name: 'legacy-system.sys', action: 'blocked' }] }] } }
        },
        keepSpaceAdvice: async (_token, id) => {
          if (window.adviceTest.failKeep) { window.adviceTest.failKeep = false; throw Error('测试保存失败') }
          const item = advice.groups.flatMap(group => group.items).find(item => item.id === id)
          const records = [{ key: item.preferenceKey, itemType: item.itemType, path: item.path, name: item.name }, ...load().filter(row => row.key !== item.preferenceKey)]
          localStorage.setItem('test-kept', JSON.stringify(records)); return records
        },
        restoreSpaceAdvice: async (key, token) => {
          const records = load().filter(item => item.key !== key); localStorage.setItem('test-kept', JSON.stringify(records))
          if (!token) return records
          return { records, key, status: 'restored', message: '已恢复推荐，项目已重新出现在清理建议中。',
            groups: advice.groups.map(group => ({ ...group, items: group.items.filter(item => item.preferenceKey === key) })).filter(group => group.items.length) }
        },
        trashSpaceAdvice: async () => { window.adviceTest.deletes++; throw Error('No real delete allowed') },
        showItemInFolder: async () => {}, getCapacityChildren: async () => ({ children: [] })
      }
    }, { advice, GB })
    const url = 'http://127.0.0.1:' + server.httpServer.address().port
    await page.goto(url)
    await page.locator('.workspace-subnav').getByRole('button', { name: '空间', exact: true }).click()
    await page.getByRole('button', { name: '开始完整统计', exact: true }).click()
    await page.getByRole('heading', { name: '清理建议', exact: true }).waitFor()
    assert.equal(await page.locator('.advice-forbidden,.advice-review').count(), 0)
    assert.ok(!(await page.locator('.space-page').innerText()).includes('legacy-system.sys'))
    assert.match(await page.locator('.advice-priority').innerText(), /至少 7 天/)
    assert.match(await page.locator('.advice-priority').innerText(), /安装已完成/)
    assert.equal(await page.locator('.advice-details').count(), 0)
    const video = page.locator('.advice-list .data-row').filter({ hasText: '个人录屏_' })
    const viewMenu = await fileMenu(page, video.locator('.data-actions'))
    assert.equal(await viewMenu.getByRole('button', { name: '位置', exact: true }).isVisible(), true)
    assert.equal(await viewMenu.getByRole('button', { name: '识别', exact: true }).isVisible(), true)
    const colors=await video.evaluate(el=>({
      name:getComputedStyle(el.querySelector('.data-title')).color,
      panel:getComputedStyle(el).backgroundColor,
      buttons:[...el.querySelectorAll('.file-action-trigger')].map(button=>({
        width:button.getBoundingClientRect().width,height:button.getBoundingClientRect().height,
        radius:getComputedStyle(button).borderRadius,font:getComputedStyle(button).fontSize,
        color:getComputedStyle(button).color,background:getComputedStyle(button).backgroundColor
      }))
    }))
    assert.equal(colors.name,'rgb(0, 47, 167)');assert.equal(colors.panel,'rgb(248, 250, 255)')
    assert.equal(colors.buttons.length,1, 'one unified options trigger per recommendation')
    assert.ok(colors.buttons.every(button=>button.width===64&&button.height===26&&button.radius==='5px'&&button.font==='12px'))
    assert.ok(colors.buttons.every(button=>button.color==='rgb(0, 47, 167)'))
    const menuFont = await viewMenu.getByRole('button', { name: '位置', exact: true }).evaluate(el => getComputedStyle(el).fontSize)
    assert.equal(menuFont, '13px')
    await page.keyboard.press('Escape')
    await page.screenshot({path:path.join(output,'advice-viewing-1180.png'),fullPage:true})
    assert.notEqual(await video.locator('.data-title').evaluate(el=>getComputedStyle(el).color),'rgb(0, 47, 167)','closing the options menu removes the viewing highlight')
    await page.locator('.advice-heading').filter({ hasText: '应用' }).click()
    const editor = page.locator('.advice-list .data-row').filter({ hasText: 'Editor 用途' })
    assert.match(await editor.innerText(), /约.*使用情况未知/s)
    const appActions=await editor.locator('.data-actions button').evaluateAll(buttons=>buttons.map(button=>({width:button.getBoundingClientRect().width,height:button.getBoundingClientRect().height,color:getComputedStyle(button).color})))
    assert.equal(appActions.length, 1)
    assert.ok(appActions.every(button=>button.width===64&&button.height===26));assert.equal(appActions[0].color,'rgb(0, 47, 167)')
    const appMenu = await fileMenu(page, editor.locator('.data-actions'))
    assert.equal(await appMenu.getByRole('button', { name: '卸载', exact: true }).evaluate(el => getComputedStyle(el).color), 'rgb(182, 69, 87)')
    assert.ok(await appMenu.getByRole('button', { name: '位置', exact: true }).isVisible())
    assert.ok(await appMenu.getByRole('button', { name: '识别', exact: true }).isVisible())
    await page.keyboard.press('Escape')
    assert.equal(await page.locator('.capacity-details[open]').count(), 0)
    await page.locator('.capacity-details summary').click()
    assert.match(await page.locator('.capacity-details').innerText(), /无法读取.*统计时间.*当前差额/s)
    await page.locator('.capacity-details summary').click()
    await page.getByRole('button', { name: '建议说明', exact: true }).click()
    assert.match(await page.locator('.advice-notice').innerText(), /系统组件.*用途未确认.*部分候选/s)
    await page.getByRole('button', { name: '建议说明', exact: true }).click()
    const compact = await page.locator('.space-page').evaluate(el => ({
      firstRowTop: el.querySelector('.advice-list .data-row').getBoundingClientRect().top,
      borders: [...el.querySelectorAll('.advice-group')].some(item => parseFloat(getComputedStyle(item).borderTopWidth) > 0),
      rowHeight: Math.max(...[...el.querySelectorAll('.advice-list .data-row')].map(item => item.getBoundingClientRect().height)),
      primaryActions: [...el.querySelectorAll('.advice-list .data-actions')].every(item => item.querySelectorAll('button').length === 1)
    }))
    assert.ok(compact.firstRowTop < (page.viewportSize().height * .45), JSON.stringify(compact))
    assert.ok(compact.rowHeight < 155, JSON.stringify(compact))
    assert.equal(compact.borders, false); assert.equal(compact.primaryActions, true)
    assert.ok(!(await page.locator('.advice-confirm').last().innerText()).includes('长期未使用'))
    for (const viewport of [{ width: 1440, height: 900 }, { width: 1180, height: 720 }, { width: 960, height: 600 }, { width: 768, height: 600 }]) {
      await page.setViewportSize(viewport)
      const fit = await page.locator('.space-page').evaluate(el => ({
        globalOverflow: document.documentElement.scrollWidth > innerWidth + 2,
        clipped: [...el.querySelectorAll('.advice-evidence,.data-title,.data-path')].some(item => item.scrollHeight > item.clientHeight + 2 || item.scrollWidth > item.clientWidth + 2),
        buttonsOutside: [...el.querySelectorAll('.data-actions button')].some(button => button.getBoundingClientRect().right > button.parentElement.getBoundingClientRect().right + 2)
      }))
      assert.deepEqual(fit, { globalOverflow: false, clipped: false, buttonsOutside: false })
      await page.screenshot({ path: path.join(output, 'advice-' + viewport.width + '.png'), fullPage: true })
    }
    await page.setViewportSize({ width: 1180, height: 900 })
    await fileAction(page, video.locator('.data-actions'), '删除（移入回收站）')
    await page.getByRole('dialog').getByRole('button', { name: '取消', exact: true }).click()
    assert.equal(await page.evaluate(() => window.adviceTest.deletes), 0)
    await page.evaluate(() => { window.adviceTest.failKeep = true })
    await fileAction(page, video.locator('.data-actions'), '保留，不再推荐')
    await page.getByText('测试保存失败', { exact: true }).waitFor()
    assert.equal(await video.count(), 1)
    await fileAction(page, video.locator('.data-actions'), '保留，不再推荐')
    await page.locator('.advice-kept').waitFor()
    assert.equal(await video.count(), 0)
    await fileAction(page, page.locator('.advice-list .data-row').filter({ hasText: 'Editor 用途' }).locator('.data-actions'), '还在用，不再推荐')
    await page.waitForFunction(() => JSON.parse(localStorage.getItem('test-kept') || '[]').length === 2)
    await page.reload()
    await page.locator('.workspace-subnav').getByRole('button', { name: '空间', exact: true }).click()
    await page.getByRole('button', { name: '开始完整统计', exact: true }).click()
    await page.locator('.advice-kept').waitFor()
    assert.equal(await page.locator('.advice-list .data-row').filter({ hasText: '个人录屏_' }).count(), 0)
    await page.locator('.advice-kept summary').click()
    await fileAction(page, page.locator('.advice-kept-row').filter({ hasText: '个人录屏_' }), '恢复推荐')
    await page.getByText(/已恢复推荐/).waitFor()
    await page.locator('.advice-list .data-row').filter({ hasText: '个人录屏_' }).waitFor()
    const scansAfterRestore = await page.evaluate(() => window.adviceTest.scans)
    assert.equal(scansAfterRestore, 1, 'restoring a kept file after a fresh scan does not rescan the disk')
    await fileAction(page, page.locator('.advice-kept-row').filter({ hasText: 'Editor 用途' }), '恢复推荐')
    await page.locator('.advice-list .data-row').filter({ hasText: 'Editor 用途' }).waitFor()
    assert.equal(await page.locator('.advice-kept-row').count(), 0)
    assert.equal(await page.evaluate(() => window.adviceTest.scans), scansAfterRestore)
    await page.getByRole('button', { name: '日常清理', exact: true }).click()
    await page.getByRole('button', { name: '空间', exact: true }).click()
    await page.locator('.advice-list .data-row').filter({ hasText: '个人录屏_' }).waitFor()
    await page.getByRole('button', { name: '磁盘目录', exact: true }).click()
    await page.locator('.directory-list').getByText('Windows', { exact: true }).waitFor()
    assert.deepEqual(await page.evaluate(() => [window.adviceTest.deletes, window.adviceTest.uninstallRequests]), [0, 0])
    await page.goto(url + '?broken=1')
    await page.locator('.workspace-subnav').getByRole('button', { name: '空间', exact: true }).click()
    await page.getByRole('button', { name: '开始完整统计', exact: true }).click()
    await page.getByRole('alert').waitFor()
    assert.equal(await page.locator('.advice-list .data-row').count(), 0)
    assert.deepEqual(errors, [])
    console.log(JSON.stringify({ passed: true, checks: ['automatic advice after scan', 'system and legacy rows hidden', 'honest date and usage copy', 'no summed savings', 'collapsed statistics remain accessible without the removed row detail area', 'uniform action dimensions and semantic colors', 'blue options highlight resets when closed', 'compact header and one unified options trigger per recommendation', 'no nested group frames', 'keep failure retains row', 'persistent keep and restore', 'restored files and apps immediately visible without a rescan', 'restored rows persist across navigation', 'corrupt preferences fail closed', 'unchanged directory browsing', 'no deletion or uninstall', 'wrapping at four widths'], output }))
  } finally { await browser.close(); await server.close() }
}
run().catch(error => { console.error(error); process.exitCode = 1 })
