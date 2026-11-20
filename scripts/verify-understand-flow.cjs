const { revealWorkspaceTools } = require('./fixtures/workspace-nav.cjs')
const path = require('node:path')
const fs = require('node:fs/promises')
const assert = require('node:assert/strict')
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'C:/Users/qsrgu/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright')
const { createFileInspector } = require('../electron/file-inspector')
const { searchLocal } = require('../electron/local-search')
const { pe, zip } = require('./fixtures/signatures.cjs')

async function run() {
  const output = process.env.TRASHVOID_UNDERSTAND_QA_OUTPUT || path.resolve(__dirname, '../build/understand-qa')
  await fs.mkdir(output, { recursive: true })
  const fixture = await fs.mkdtemp(path.join(output, 'fixture-'))
  const target = path.join(fixture, '我的笔记.txt')
  const deletableFile = path.join(fixture, 'discard.zip')
  await fs.writeFile(target, 'hello')
  await fs.writeFile(deletableFile, zip())
  const inspector = createFileInspector()
  const nativeFile = path.join(fixture, 'native.tmp.node')
  const partialFile = path.join(fixture, 'download.crdownload')
  const downloadFolder = path.join(fixture, 'BaiduNetdiskDownload')
  await fs.mkdir(path.join(downloadFolder, '文件夹一'), { recursive: true })
  await fs.mkdir(path.join(downloadFolder, '文件夹二'))
  await fs.writeFile(nativeFile, pe()); await fs.writeFile(partialFile, zip())
  const { createServer } = require('vite')
  const { fileMenu } = require('./fixtures/file-menu.cjs')
  const server = await createServer({ cacheDir: path.join(output, 'vite-cache'), server: { host: '127.0.0.1', port: 5182, strictPort: true, watch: null } })
  await server.listen()
  const browser = await chromium.launch({ channel: 'msedge', headless: true })
  try {
    const page = await browser.newPage({ viewport: { width: 1180, height: 780 } })
    const errors = []
    page.on('pageerror', e => errors.push(e.message))
    await page.exposeFunction('inspectFixture', target => inspector.inspect(target, 1))
    let submittedSearchOptions
    await page.exposeFunction('searchFixture', async (query, options) => {
      submittedSearchOptions = options
      return searchLocal([fixture], query, undefined, undefined, options, { listSoftware: async () => [] })
    })
    await page.addInitScript(() => {
      localStorage.setItem('trashvoid-onboarding-v1', 'done')
      const drives = [{ letter: 'C:', label: '本地磁盘', usedGb: 150, totalGb: 256 }]
      const safe = [1, 2].map(i => ({ id: `cache-${i}`, name: `data_${i}`, path: `C:\\Cache\\data_${i}`, bytes: 1024 * 1024 * i, risk: 'safe', ruleId: 'chrome.cache', ruleLabel: 'Chrome 网页缓存', what: 'Chrome 为加快网页加载保存的缓存。', plainSummary: '这是网页临时缓存，清理后浏览器会按需重新下载。' }))
      const categories = [
        { key: 'apps', name: '软件', sizeGb: 20, files: [{ id: 'game', name: '霍格沃茨之遗', path: 'D:\\Steam\\steamapps\\common\\Hogwarts Legacy', bytes: 18 * 1024 ** 3, plainSummary: '这是安装在电脑上的游戏。' }] },
        { key: 'files', name: '文件夹', sizeGb: 10, files: [{ id: 'download', name: '下载', path: 'C:\\Downloads', bytes: 10 * 1024 ** 3, plainSummary: '保存下载的安装包、文档和其他资料。' }] },
        { key: 'system', name: '系统', sizeGb: 30, files: [{ id: 'sys', name: 'Windows', path: 'C:\\Windows', bytes: 30 * 1024 ** 3, plainSummary: 'Windows 系统运行所需的文件，建议保留。' }] },
        { key: 'junk', name: '缓存', sizeGb: 0.003, files: [] }
      ]
      const scan = { drive: drives[0], categories, cleanupGroups: [{ key: 'safe', title: '放心删', items: safe }, { key: 'caution', title: '需确认', items: [{ id: 'keep', name: 'backup.zip', risk: 'caution', bytes: 20, path: 'C:\\backup.zip', plainSummary: '备份文件，请确认是否仍需保留。' }] }], scanToken: 'fixture-token' }
      window.trashVoidAPI = {
        listDrives: async () => drives, loadScanCache: async () => scan, scanDrive: async () => scan,
        getApplicationInventory: async () => ({ phase: 'complete', items: [
          { id: 'steam', name: 'Steam', publisher: 'Valve Corporation', location: 'D:\\Steam', bytes: 10.3 * 1024 ** 3, identityVerified: true, source: 'installed-registry', purposeSummary: 'Steam 是用于购买、下载和启动游戏的游戏平台。' },
          { id: 'wechat', name: '微信', publisher: 'Tencent', location: 'C:\\Apps\\WeChat', bytes: 1024 ** 3, identityVerified: true, source: 'installed-registry', purposeSummary: '微信用于聊天和传送文件。' },
          { id: 'blender', name: 'Blender', publisher: 'Blender Foundation', location: 'D:\\Blender', bytes: 512 * 1024 ** 2, identityVerified: true, source: 'installed-registry', purposeSummary: 'Blender 用于三维建模和动画。' }
        ], warnings: [] }),
        scanCapacity: async () => ({ capacityToken: 'test-capacity', root: 'C:\\', bytes: 60 * 1024 ** 3, files: 3, directories: 3,
          drive: { usedBytes: 150 * 1024 ** 3, freeBytes: 106 * 1024 ** 3 }, roots: [
            { name: 'Windows', path: 'C:\\Windows', bytes: 30 * 1024 ** 3, files: 1, what: 'Windows 系统文件', hasChildren: false },
            { name: 'Apps', path: 'C:\\Apps', bytes: 20 * 1024 ** 3, files: 1, what: '应用文件', hasChildren: false },
            { name: 'Downloads', path: 'C:\\Downloads', bytes: 10 * 1024 ** 3, files: 1, what: '下载资料', hasChildren: false }
          ], partial: false, advice: { groups: [] } }),
        onCapacityProgress: () => () => {},
        onScanProgress: () => () => {},
        onCleanupProgress: fn => { window.cleanupProgressFixture = fn; return () => {} },
        cleanup: async (_token, ids, allowCaution) => {
          window.lastCleanupFixture = { ids, allowCaution }
          window.cleanupProgressFixture?.({ completed: 1, total: ids.length, name: 'data_1' })
          await new Promise(r => setTimeout(r, 500))
          return { status: 'done', count: 2, bytes: 3 * 1024 ** 2, failed: 0, results: [] }
        },
        inspectFile: async target => {
          const result = await window.inspectFixture(target)
          window.lastInspectedFixture = result
          return result
        },
        trashInspectedFile: async id => {
          (window.inspectorTrashCalls ||= []).push(id)
          return { success: true }
        },
        searchLocal: (query, drive, options) => window.searchFixture(query, options),
        onSearchProgress: () => () => {}, cancelSearch: () => {},
        selectInspectionTarget: () => null,
        showItemInFolder: async () => true,
        findDuplicates: async () => ({ groups: [{ id: 'dup', name: 'duplicate.bin', count: 2, bytes: 1024, reclaimableBytes: 1024,
          files: ['C:\\Fixture\\duplicate.bin'], copies: [{ id: 'copy-a', path: 'C:\\Fixture\\duplicate.bin', bytes: 1024 }],
          plainSummary: '这些文件内容完全相同，先选择要保留的一份。' }], scannedFiles: 2, partial: true }),
        findLargeFiles: async () => ({ items: [{ id: 'large', name: 'large.bin', path: 'C:\\Fixture\\large.bin', bytes: 5 * 1024 ** 3,
          plainSummary: '这是测试用的大文件说明。' }], scannedFiles: 1, partial: true }),
        listMemoryProcesses: async () => ({ processes: [] }),
        aiSettings: async () => ({ enabled: false }),
        getSchedule: async () => ({}), getRuleUpdateStatus: async () => ({})
      }
    })
    await page.goto('http://127.0.0.1:5182')
    // The first Vite visit can trigger dependency pre-bundling, which reloads
    // the page in the middle of a flow. Settle that reload before interacting.
    await page.locator('.dashboard-page').waitFor()
    await page.reload({ waitUntil: 'load' })
    await page.locator('.dashboard-page').waitFor()
    await page.getByRole('button', { name: '重新审查', exact: true }).click()
    await page.locator('.daily-row').first().waitFor()
    await page.screenshot({ path: path.join(output, 'home.png'), fullPage: true })
    await revealWorkspaceTools(page)
    await page.locator('.workspace-nav-links').getByRole('button', { name: '文件识别', exact: true }).click()
    await page.locator('.inspector-inputs').waitFor()
    await page.getByRole('textbox', { name: '文件或文件夹完整路径' }).fill(target)
    await page.getByRole('button', { name: '看用途', exact: true }).click()
    await page.getByText('5 B', { exact: true }).waitFor()
    assert.ok(await page.locator('.inspector-purpose').textContent())
    assert.equal(await page.locator('.inspector-feedback').count(), 0)
    assert.equal(await page.getByRole('switch', { name: 'AI 解释', exact: true }).getAttribute('aria-checked'), 'false')
    await page.getByRole('textbox', { name: '文件或文件夹完整路径' }).fill(deletableFile)
    await page.getByRole('button', { name: '看用途', exact: true }).click()
    await page.locator('.inspector-item-title strong').filter({ hasText: 'discard.zip' }).waitFor()
    assert.equal(await page.evaluate(() => window.lastInspectedFixture.canDelete), true)
    const deletionId = await page.evaluate(() => window.lastInspectedFixture.id)
    const deleteMenu = await fileMenu(page, page.locator('.inspector-actions'))
    const deleteButton = deleteMenu.getByRole('button', { name: '删除（移入回收站）', exact: true })
    assert.equal(await deleteButton.isEnabled(), true)
    await page.screenshot({ path: path.join(output, 'inspector-delete-menu.png'), fullPage: true })
    await deleteButton.click()
    const deleteDialog = page.getByRole('dialog', { name: '确认删除文件' })
    await deleteDialog.waitFor()
    assert.equal(await page.evaluate(() => (window.inspectorTrashCalls || []).length), 0, 'opening confirmation does not delete')
    await deleteDialog.getByRole('button', { name: '取消', exact: true }).click()
    await deleteDialog.waitFor({ state: 'hidden' })
    assert.equal(await page.evaluate(() => (window.inspectorTrashCalls || []).length), 0, 'cancelling preserves the file')
    await (await fileMenu(page, page.locator('.inspector-actions'))).getByRole('button', { name: '删除（移入回收站）', exact: true }).click()
    await deleteDialog.getByRole('button', { name: '移入回收站', exact: true }).click()
    await page.locator('.inspector-advice').filter({ hasText: '已放入回收站' }).waitFor()
    assert.deepEqual(await page.evaluate(() => window.inspectorTrashCalls), [deletionId], 'confirmation submits the inspected file exactly once')
    assert.equal(await (await fileMenu(page, page.locator('.inspector-actions'))).getByRole('button', { name: '删除（移入回收站）', exact: true }).count(), 0)
    await page.keyboard.press('Escape')
    await page.getByRole('textbox', { name: '文件或文件夹完整路径' }).fill(nativeFile)
    await page.getByRole('button', { name: '看用途', exact: true }).click()
    const { corePurpose } = await import('../src/utils/core-explanation.mjs')
    await page.waitForFunction(target => window.lastInspectedFixture?.path === target, nativeFile)
    const nativeInspection = await page.evaluate(() => window.lastInspectedFixture)
    assert.equal(nativeInspection.roleKind, 'program-resource')
    assert.equal(nativeInspection.canDelete, false)
    const nativePurpose = corePurpose(nativeInspection.what)
    assert.ok(nativePurpose)
    await page.locator('.inspector-purpose').filter({ hasText: nativePurpose }).waitFor()
    assert.equal((await page.locator('.inspector-purpose').textContent()).trim(), nativePurpose)
    const protectedMenu = await fileMenu(page, page.locator('.inspector-actions'))
    assert.equal(await protectedMenu.getByRole('button', { name: '删除（移入回收站）', exact: true }).isDisabled(), true)
    assert.ok(await protectedMenu.locator('.data-action-note').textContent(), 'protected files explain why deletion is disabled')
    assert.deepEqual(await page.evaluate(() => window.inspectorTrashCalls), [deletionId])
    await page.screenshot({ path: path.join(output, 'inspector-protected-menu.png'), fullPage: true })
    await page.keyboard.press('Escape')
    await page.getByRole('textbox', { name: '文件或文件夹完整路径' }).fill(partialFile)
    await page.getByRole('button', { name: '看用途', exact: true }).click()
    await page.locator('.inspector-purpose').filter({ hasText: /未完成下载.*ZIP/ }).waitFor()
    await page.screenshot({ path: path.join(output, 'file-explanation.png'), fullPage: true })
    await page.getByRole('textbox', { name: '文件或文件夹完整路径' }).fill(downloadFolder)
    await page.getByRole('button', { name: '看用途', exact: true }).click()
    await page.locator('.inspector-purpose').filter({ hasText: /百度网盘的本地下载(?:文件夹|目录)/ }).waitFor()
    assert.equal(await page.locator('.inspector-overview, .inspector-format, .inspector-result details').count(), 0)
    assert.equal(await page.locator('.inspector-purpose').count(), 1)
    assert.match(await page.locator('.inspector-advice').filter({ hasText: '暂不建议整夹清理' }).textContent(), /暂不建议整夹清理/)
    assert.equal(await (await fileMenu(page, page.locator('.inspector-actions'))).getByRole('button', { name: '删除（移入回收站）', exact: true }).isDisabled(), true)
    await page.keyboard.press('Escape')
    await page.screenshot({ path: path.join(output, 'folder-explanation.png'), fullPage: true })
    await page.setViewportSize({ width: 390, height: 844 })
    const overflow = await page.evaluate(() => ({ width: innerWidth, scrollWidth: document.documentElement.scrollWidth, outside: [...document.querySelectorAll('body *')].filter(el => el.getBoundingClientRect().width && el.getBoundingClientRect().right > innerWidth + 2).slice(-8).map(el => ({ class: el.className, right: el.getBoundingClientRect().right, width: el.getBoundingClientRect().width })) }))
    assert.ok(overflow.scrollWidth <= overflow.width + 1, 'folder explanation overflow: ' + JSON.stringify(overflow))
    await page.screenshot({ path: path.join(output, 'folder-explanation-narrow.png'), fullPage: true })
    await page.setViewportSize({ width: 1180, height: 780 })
    await page.getByRole('button', { name: '设置', exact: true }).click()
    assert.equal(await page.getByText('本地识别反馈与导出', { exact: true }).count(), 0)
    await page.getByRole('button', { name: /^智能解释/ }).click()
    await page.locator('.ai-context-note').waitFor()
    const guideBox = await page.locator('.ai-context-note').boundingBox()
    const apiForm = await page.getByRole('heading', { name: '服务连接', exact: true }).boundingBox()
    assert.ok(guideBox.y < apiForm.y, 'usage guide must appear before API fields')
    assert.match(await page.locator('.ai-context-note').textContent(), /不用 AI.*脱敏信息.*不上传文件(?:内容|正文).*不会改变本地删除保护/s)
    await page.screenshot({ path: path.join(output, 'ai-settings-guide.png'), fullPage: true })
    await page.setViewportSize({ width: 390, height: 844 })
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), 'settings overflow')
    await page.setViewportSize({ width: 1180, height: 780 })
    await revealWorkspaceTools(page)
    await page.locator('.workspace-nav-links').getByRole('button', { name: '搜索', exact: true }).click()
    await page.getByRole('textbox', { name: '搜索名称或路径', exact: true }).fill('我的笔记')
    await page.getByRole('button', { name: '不限大小' }).click()
    await page.locator('form').getByRole('button', { name: '搜索', exact: true }).click()
    await page.locator('.search-page article').waitFor()
    assert.equal(submittedSearchOptions.minFileMB, 0)
    assert.equal(submittedSearchOptions.minSoftwareMB, 0)
    assert.match(await page.locator('.search-result .data-size').textContent(), /5 B/)
    await page.screenshot({ path: path.join(output, 'search.png'), fullPage: true })
    for (const width of [960, 390]) {
      await page.setViewportSize({ width, height: 844 })
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), `search overflow at ${width}`)
    }
    await page.setViewportSize({ width: 1180, height: 780 })
    await page.getByRole('button', { name: '日常清理', exact: true }).click()
    assert.equal(await page.getByText('管理应用或迁移到其他磁盘', { exact: true }).count(), 0)
    await page.getByRole('button', { name: '应用', exact: true }).click()
    await page.getByRole('heading', { name: '应用管理', exact: true }).waitFor()
    assert.equal(await page.locator('.advanced-body > h1').count(), 0)
    assert.equal(await page.locator('.application-space span').count(), 0)
    assert.match(await page.locator('.application-manager').textContent(), /点击应用查看详情/)
    assert.equal(await page.getByText('安全迁移应用或文件夹', { exact: true }).count(), 0)
    assert.equal(await page.locator('.application-row').count(), 3)
    assert.match(await page.locator('.application-row').first().textContent(), /Steam.*10\.30 GB/s)
    if (await page.locator('.application-row').first().locator('.application-expand').getAttribute('aria-expanded') === 'false') {
      await page.getByRole('button', { name: 'Steam', exact: true }).click()
    }
    assert.match(await page.locator('.application-details').textContent(), /游戏平台/)
    await page.screenshot({ path: path.join(output, 'application-manager.png'), fullPage: true })
    await page.getByLabel('搜索应用').fill('微信')
    assert.equal(await page.locator('.application-row').count(), 1)
    await page.getByLabel('搜索应用').fill('')
    await page.locator('.application-toolbar .el-select').first().click()
    await page.locator('.el-select-dropdown:visible').getByRole('option', { name: 'C:', exact: true }).click()
    assert.equal(await page.locator('.application-row').count(), 1)
    await page.getByRole('button', { name: '空间', exact: true }).click()
    await page.getByRole('heading', { name: '空间', exact: true }).waitFor()
    await page.getByRole('button', { name: '开始统计', exact: true }).click()
    assert.equal(await page.locator('.space-row .data-title').first().textContent(), 'Windows')
    await page.locator('.workspace-subnav').getByRole('button', { name: '空间', exact: true }).click()
    await page.getByRole('button', { name: '重复文件', exact: true }).click()
    await page.getByRole('heading', { name: '重复文件', exact: true }).waitFor()
    await page.getByRole('button', { name: '开始扫描', exact: true }).click()
    assert.equal(await page.locator('.feature-grid').count(), 0)
    assert.equal(await page.locator('.analysis-risk-dot').count(), 0)
    const duplicateButton = (await fileMenu(page, page.locator('.duplicate-group .data-actions').first())).getByRole('button', { name: '识别', exact: true })
    await duplicateButton.waitFor()
    const duplicateBox = await duplicateButton.boundingBox()
    await page.locator('.workspace-subnav').getByRole('button', { name: '空间', exact: true }).click()
    await page.getByRole('button', { name: '大文件', exact: true }).click()
    await page.getByRole('heading', { name: '大文件', exact: true }).waitFor()
    await page.getByRole('button', { name: '开始扫描', exact: true }).click()
    assert.equal(await page.locator('.feature-grid').count(), 0)
    assert.equal(await page.locator('.analysis-risk-dot').count(), 0)
    const largeButton = (await fileMenu(page, page.locator('.large-file-entry .data-actions').first())).getByRole('button', { name: '识别', exact: true })
    await largeButton.waitFor()
    const largeBox = await largeButton.boundingBox()
    assert.ok(duplicateBox && largeBox)
    assert.ok(Math.abs(duplicateBox.width - largeBox.width) < 1 && Math.abs(duplicateBox.height - largeBox.height) < 1)
    assert.ok(duplicateBox.x >= 0 && largeBox.x >= 0 && duplicateBox.x + duplicateBox.width <= 1180 && largeBox.x + largeBox.width <= 1180)
    await page.screenshot({ path: path.join(output, 'large-file-button.png'), fullPage: true })
    await page.getByRole('button', { name: '空间', exact: true }).click()
    await page.getByRole('button', { name: '导出分析报告', exact: true }).click()
    const exportDialog = page.getByRole('dialog', { name: '导出供 AI 分析的报告' })
    await exportDialog.waitFor()
    assert.match(await exportDialog.innerText(), /报告不会自动发送.*分享给 AI 前请先检查/s)
    await page.screenshot({ path: path.join(output, 'report-purpose.png'), fullPage: true })
    const download = page.waitForEvent('download')
    await exportDialog.getByRole('button', { name: '隐藏路径导出', exact: true }).click()
    const exported = JSON.parse(await fs.readFile(await (await download).path(), 'utf8'))
    assert.equal(exported.本次统计.范围, '<已隐藏路径>')
    assert.equal(exported.一级目录与文件.length, 3)
    await page.getByRole('button', { name: '日常清理', exact: true }).click()
    // The earlier inspection deletion emits a file-change event. The old scan
    // must not remain usable merely to reach the following cleanup assertions.
    assert.equal(await page.locator('.daily-empty').count(), 1, 'an invalidated scan leaves nothing to clean')
    assert.equal(await page.locator('.primary-clean').isDisabled(), true, 'nothing can be cleaned before a review')
    assert.equal(await page.evaluate(() => window.lastCleanupFixture), undefined)
    await page.getByRole('button', { name: '重新审查', exact: true }).click()
    await page.locator('.daily-row').first().waitFor()
    assert.equal(await page.locator('.daily-group').filter({ has: page.getByRole('heading', { name: '可选' }) }).locator('.daily-check').count(), 1, 'the caution file is offered separately')
    assert.equal(await page.locator('.daily-check:checked').count(), 2, 'only the safe rows are preselected')
    assert.match(await page.locator('.daily-bar').innerText(), /已选 2 项 · 共 3\.0 MB/)
    await page.locator('.primary-clean').click()
    // The cleanup now opens a confirmation sheet that offers recycle versus
    // permanent deletion, so the default choice needs one explicit tap.
    await page.getByRole('dialog', { name: '确认清理' }).getByRole('button', { name: '确认清理', exact: true }).click()
    await page.locator('.daily-note').waitFor()
    assert.match(await page.locator('.daily-note').innerText(), /已放入回收站 3\.0 MB（2 项）/)
    assert.equal(await page.locator('.dashboard-page').count(), 1)
    const requested = await page.evaluate(() => window.lastCleanupFixture)
    assert.deepEqual(requested.ids.sort(), ['cache-1', 'cache-2'])
    assert.equal(requested.allowCaution, false)
    assert.deepEqual(errors, [])
    console.log(JSON.stringify({ status: 'passed', tested: ['tiny file inspection', 'inspector delete confirmation and cancellation', 'protected delete menu and reason', 'PE protection', 'ZIP partial download explanation', 'feedback UI removed', 'single AI switch', 'space sorting', 'matching AI button placement', 'report purpose copy', 'group selection', 'risk gate', 'inline cleaning', 'responsive widths'], screenshots: output }))
  } finally {
    await browser.close()
    await server.close()
    assert.ok(fixture.startsWith(output + path.sep))
    await fs.rm(fixture, { recursive: true, force: true })
  }
}
run().catch(error => { console.error(error); process.exitCode = 1 })
