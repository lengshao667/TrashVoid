const path = require('node:path')
const fs = require('node:fs/promises')
const assert = require('node:assert/strict')
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'C:/Users/qsrgu/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright')
const { createFileInspector } = require('../electron/file-inspector')
const { searchLocal } = require('../electron/local-search')
const { pe, zip } = require('./fixtures/signatures.cjs')

async function run() {
  const output = path.resolve(__dirname, '../build/understand-qa')
  await fs.mkdir(output, { recursive: true })
  const fixture = await fs.mkdtemp(path.join(output, 'fixture-'))
  const target = path.join(fixture, '我的笔记.txt')
  await fs.writeFile(target, 'hello')
  const inspector = createFileInspector()
  const nativeFile = path.join(fixture, 'native.tmp.node')
  const partialFile = path.join(fixture, 'download.crdownload')
  const downloadFolder = path.join(fixture, 'BaiduNetdiskDownload')
  await fs.mkdir(path.join(downloadFolder, '文件夹一'), { recursive: true })
  await fs.mkdir(path.join(downloadFolder, '文件夹二'))
  await fs.writeFile(nativeFile, pe()); await fs.writeFile(partialFile, zip())
  const { createServer } = require('vite')
  const server = await createServer({ server: { host: '127.0.0.1', port: 5182, strictPort: true } })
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
        onScanProgress: () => () => {},
        onCleanupProgress: fn => { window.cleanupProgressFixture = fn; return () => {} },
        cleanup: async (_token, ids, allowCaution) => {
          window.lastCleanupFixture = { ids, allowCaution }
          window.cleanupProgressFixture?.({ completed: 1, total: ids.length, name: 'data_1' })
          await new Promise(r => setTimeout(r, 500))
          return { status: 'done', count: 2, bytes: 3 * 1024 ** 2, failed: 0, results: [] }
        },
        inspectFile: target => window.inspectFixture(target),
        searchLocal: (query, drive, options) => window.searchFixture(query, options),
        onSearchProgress: () => () => {}, cancelSearch: () => {},
        selectInspectionTarget: () => null,
        showItemInFolder: async () => true,
        findDuplicates: async () => ({ groups: [{ id: 'dup', name: 'duplicate.bin', count: 2, bytes: 1024, reclaimableBytes: 1024,
          files: ['C:\\Fixture\\duplicate.bin'], copies: [{ id: 'copy-a', path: 'C:\\Fixture\\duplicate.bin', bytes: 1024 }],
          plainSummary: '这些文件内容完全相同，先选择要保留的一份。' }], scannedFiles: 2, partial: true }),
        findLargeFiles: async () => ({ items: [{ id: 'large', name: 'large.bin', path: 'C:\\Fixture\\large.bin', bytes: 5 * 1024 ** 3,
          plainSummary: '这是测试用的大文件说明。' }], scannedFiles: 1, partial: true }),
        assessApplicationTransfer: async id => id === 'mock-steam'
          ? { status: 'external', method: 'platform', platform: 'Steam', title: '建议使用 Steam 自带迁移', reason: 'Steam 会同步修改游戏库记录。' }
          : { status: 'ready', method: 'assisted', title: '可以尝试辅助迁移', reason: '已找到独立应用目录。', safeguards: ['复制完成后逐个校验', '失败时保留原位置', '原内容只移入回收站，不永久删除'] },
        listMemoryProcesses: async () => ({ processes: [] }),
        aiSettings: async () => ({ enabled: false }),
        getSchedule: async () => ({}), getRuleUpdateStatus: async () => ({})
      }
    })
    await page.goto('http://127.0.0.1:5182')
    await page.getByText('这次会整理什么').waitFor()
    await page.screenshot({ path: path.join(output, 'home.png'), fullPage: true })
    await page.getByRole('textbox', { name: '文件或文件夹完整路径' }).fill(target)
    await page.getByRole('button', { name: '看用途', exact: true }).click()
    await page.getByText('5 B', { exact: true }).waitFor()
    assert.ok(await page.locator('.inspector-purpose').textContent())
    assert.equal(await page.locator('.inspector-feedback').count(), 0)
    assert.equal(await page.getByRole('switch', { name: 'AI 解释', exact: true }).getAttribute('aria-checked'), 'false')
    await page.getByRole('textbox', { name: '文件或文件夹完整路径' }).fill(nativeFile)
    await page.getByRole('button', { name: '看用途', exact: true }).click()
    await page.locator('.inspector-purpose').filter({ hasText: /程序组件/ }).waitFor()
    assert.match(await page.locator('.inspector-purpose').textContent(), /程序组件/)
    assert.equal(await page.locator('.inspector-actions').getByRole('button', { name: '移入回收站' }).count(), 0)
    await page.getByRole('textbox', { name: '文件或文件夹完整路径' }).fill(partialFile)
    await page.getByRole('button', { name: '看用途', exact: true }).click()
    await page.locator('.inspector-purpose').filter({ hasText: /未完成下载.*ZIP/ }).waitFor()
    await page.screenshot({ path: path.join(output, 'file-explanation.png'), fullPage: true })
    await page.getByRole('textbox', { name: '文件或文件夹完整路径' }).fill(downloadFolder)
    await page.getByRole('button', { name: '看用途', exact: true }).click()
    await page.locator('.inspector-purpose').filter({ hasText: /百度网盘的本地下载(?:文件夹|目录)/ }).waitFor()
    assert.equal(await page.locator('.inspector-overview, .inspector-format, .inspector-result details').count(), 0)
    assert.equal(await page.locator('.inspector-purpose').count(), 1)
    assert.match(await page.locator('.inspector-advice').textContent(), /不要整夹删除/)
    assert.equal(await page.locator('.inspector-actions').getByRole('button', { name: '移入回收站' }).count(), 0)
    await page.screenshot({ path: path.join(output, 'folder-explanation.png'), fullPage: true })
    await page.setViewportSize({ width: 390, height: 844 })
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), 'folder explanation overflow')
    await page.screenshot({ path: path.join(output, 'folder-explanation-narrow.png'), fullPage: true })
    await page.setViewportSize({ width: 1180, height: 780 })
    await page.getByRole('button', { name: '更多工具', exact: true }).hover()
    await page.getByRole('menuitem', { name: '设置与定期清理' }).click()
    assert.equal(await page.getByText('本地识别反馈与导出', { exact: true }).count(), 0)
    await page.getByRole('button', { name: /^智能解释/ }).click()
    await page.getByText('先了解怎么用', { exact: true }).waitFor()
    const guideBox = await page.locator('.ai-setup-guide').boundingBox()
    const apiForm = await page.getByText('填写 AI 配置', { exact: true }).boundingBox()
    assert.ok(guideBox.y < apiForm.y, 'usage guide must appear before API fields')
    assert.match(await page.locator('.ai-setup-guide').textContent(), /无需填写 API.*看不懂时再用 AI.*不发送完整路径/s)
    await page.screenshot({ path: path.join(output, 'ai-settings-guide.png'), fullPage: true })
    await page.setViewportSize({ width: 390, height: 844 })
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), 'settings overflow')
    await page.setViewportSize({ width: 1180, height: 780 })
    await page.getByRole('button', { name: '返回空间清理', exact: true }).click()
    await page.getByRole('button', { name: '搜索应用 / 文件' }).click()
    await page.getByRole('textbox').first().fill('我的笔记')
    await page.getByRole('button', { name: '不限大小' }).click()
    await page.getByRole('button', { name: '搜索', exact: true }).click()
    await page.locator('.search-page article').waitFor()
    assert.equal(submittedSearchOptions.minFileMB, 0)
    assert.equal(submittedSearchOptions.minSoftwareMB, 0)
    assert.match(await page.locator('.search-page article .size').textContent(), /5 B/)
    await page.screenshot({ path: path.join(output, 'search.png'), fullPage: true })
    for (const width of [960, 390]) {
      await page.setViewportSize({ width, height: 844 })
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), `search overflow at ${width}`)
    }
    await page.setViewportSize({ width: 1180, height: 780 })
    await page.getByRole('button', { name: '返回主页', exact: true }).click()
    assert.equal(await page.getByText('管理应用或迁移到其他磁盘', { exact: true }).count(), 0)
    const combinedEntry = page.getByRole('button', { name: /查看空间与应用/ })
    await combinedEntry.waitFor()
    await combinedEntry.click()
    await page.getByRole('button', { name: '进入应用管理', exact: true }).click()
    await page.getByRole('heading', { name: '应用管理', exact: true }).waitFor()
    assert.equal(await page.locator('.advanced-body > h1').count(), 0)
    assert.equal(await page.locator('.application-space span').count(), 0)
    assert.match(await page.locator('.application-manager').textContent(), /按 Windows 安装记录.*用途与空间/s)
    assert.equal(await page.getByText('安全迁移应用或文件夹', { exact: true }).count(), 0)
    assert.equal(await page.locator('.application-row').count(), 3)
    assert.match(await page.locator('.application-row').first().textContent(), /Steam.*游戏平台.*10\.30 GB/s)
    const steamRow = page.locator('.application-row').filter({ hasText: 'Steam' })
    await steamRow.getByRole('button', { name: '更多' }).click()
    await page.getByRole('menuitem', { name: '辅助迁移' }).click()
    const transferAssessment = page.getByRole('dialog', { name: '辅助迁移判断' })
    await transferAssessment.getByText('建议使用 Steam 自带迁移').waitFor()
    await transferAssessment.getByRole('button', { name: '关闭' }).click()
    await transferAssessment.waitFor({ state: 'hidden' })
    const wechatRow = page.locator('.application-row').filter({ hasText: '微信' })
    await wechatRow.getByRole('button', { name: '更多' }).click()
    await page.getByRole('menuitem', { name: '辅助迁移' }).click()
    await transferAssessment.getByText(/复制完成后逐个校验/).waitFor()
    await transferAssessment.getByRole('button', { name: '关闭' }).click()
    await transferAssessment.waitFor({ state: 'hidden' })
    await page.screenshot({ path: path.join(output, 'application-manager.png'), fullPage: true })
    await page.getByLabel('搜索应用').fill('微信')
    assert.equal(await page.locator('.application-row').count(), 1)
    await page.getByLabel('搜索应用').fill('')
    await page.locator('.application-toolbar .el-select').first().click()
    await page.getByRole('option', { name: 'C:' }).click()
    assert.equal(await page.locator('.application-row').count(), 1)
    await page.getByRole('button', { name: '返回空间清理', exact: true }).click()
    await page.getByRole('button', { name: /查看空间与应用/ }).click()
    await page.getByRole('heading', { name: /空间去哪了/ }).waitFor()
    assert.equal(await page.locator('.space-row').first().locator('.space-item-title strong').textContent(), 'Windows')
    await page.getByRole('button', { name: '查找重复文件', exact: true }).click()
    await page.getByRole('heading', { name: '重复文件', exact: true }).waitFor()
    assert.equal(await page.locator('.feature-grid').count(), 0)
    assert.ok(await page.locator('.analysis-risk-dot').count() > 0)
    const duplicateButton = page.getByRole('button', { name: 'AI 进一步识别', exact: true }).first()
    await duplicateButton.waitFor()
    const duplicateBox = await duplicateButton.boundingBox()
    await page.getByRole('button', { name: '返回空间清理', exact: true }).click()
    await page.getByRole('button', { name: /查看空间与应用/ }).click()
    await page.getByRole('button', { name: '深入查找大文件', exact: true }).click()
    await page.getByRole('heading', { name: '大文件', exact: true }).waitFor()
    assert.equal(await page.locator('.feature-grid').count(), 0)
    assert.ok(await page.locator('.analysis-risk-dot').count() > 0)
    const largeButton = page.getByRole('button', { name: 'AI 进一步识别', exact: true }).first()
    await largeButton.waitFor()
    const largeBox = await largeButton.boundingBox()
    assert.ok(duplicateBox && largeBox)
    assert.ok(Math.abs(duplicateBox.width - largeBox.width) < 1 && Math.abs(duplicateBox.height - largeBox.height) < 1)
    assert.ok(Math.abs(duplicateBox.x - largeBox.x) < 1)
    await page.screenshot({ path: path.join(output, 'large-file-button.png'), fullPage: true })
    await page.getByRole('button', { name: '返回空间清理', exact: true }).click()
    await page.getByRole('button', { name: /查看空间与应用/ }).click()
    await page.getByRole('button', { name: '导出分析报告', exact: true }).click()
    await page.getByText(/方便离线查看、前后对比或请他人协助判断/).waitFor()
    assert.match(await page.locator('.advanced-panel').textContent(), /包含完整文件路径.*不会执行清理/)
    await page.screenshot({ path: path.join(output, 'report-purpose.png'), fullPage: true })
    await page.getByRole('button', { name: '返回空间清理', exact: true }).click()
    await page.getByRole('button', { name: '查看与选择清理内容' }).click()
    assert.match(await page.locator('.bucket-summary').first().textContent(), /网页临时缓存/)
    assert.match(await page.locator('.bucket-heading').first().textContent(), /2 项/)
    await page.locator('.purpose-bucket').first().getByText('选择本组', { exact: true }).click()
    await page.getByText('已选 2 项', { exact: true }).waitFor()
    assert.equal(await page.locator('.bar-size').textContent(), '共 3.0 MB')
    await page.locator('.purpose-bucket').first().locator('summary').click()
    assert.equal(await page.locator('.cleanup-item:visible').count(), 2)
    assert.ok(await page.locator('.item-size').first().evaluate(el => parseFloat(getComputedStyle(el).fontSize) >= 12))
    await page.screenshot({ path: path.join(output, 'grouped-cleanup.png'), fullPage: true })
    await page.getByRole('button', { name: '返回空间清理' }).click()
    for (const width of [960, 650, 390]) {
      await page.setViewportSize({ width, height: 844 })
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), `horizontal overflow at ${width}`)
    }
    await page.setViewportSize({ width: 1180, height: 780 })
    await page.getByRole('button', { name: /^一键清理/ }).click()
    await page.locator('.is-cleaning').waitFor()
    await page.getByRole('heading', { name: /已放入回收站/ }).waitFor()
    assert.equal(await page.locator('.dashboard-page').count(), 1)
    const requested = await page.evaluate(() => window.lastCleanupFixture)
    assert.deepEqual(requested.ids.sort(), ['cache-1', 'cache-2'])
    assert.equal(requested.allowCaution, false)
    assert.deepEqual(errors, [])
    console.log(JSON.stringify({ status: 'passed', tested: ['tiny file inspection', 'PE protection', 'ZIP partial download explanation', 'feedback UI removed', 'single AI switch', 'space sorting', 'matching AI button placement', 'report purpose copy', 'group selection', 'risk gate', 'inline cleaning', 'responsive widths'], screenshots: output }))
  } finally {
    await browser.close()
    await server.close()
    assert.ok(fixture.startsWith(output + path.sep))
    await fs.rm(fixture, { recursive: true, force: true })
  }
}
run().catch(error => { console.error(error); process.exitCode = 1 })
