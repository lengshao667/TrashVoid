const { clickWorkspaceTool } = require('./fixtures/workspace-nav.cjs')
const { fileMenu } = require('./fixtures/file-menu.cjs')
// Render the real page components with synthetic file records; never scan or delete real files.
const fs = require('node:fs/promises')
const path = require('node:path')
const assert = require('node:assert/strict')
const { createServer } = require('vite')
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'C:/Users/qsrgu/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright')
const { explainFile, buildPlainSummary } = require('../electron/file-explainer')
const { fileActionPolicy } = require('../electron/file-action-policy')

async function main() {
  const output = path.resolve(__dirname, '../build/explanation-copy-check')
  await fs.mkdir(output, { recursive: true })
  const targets = ['C:\\Windows\\Installer\\33b29865.msi', 'C:\\Windows\\Installer\\bacdb9.msi',
    'C:\\Windows\\System32\\Microsoft-Edge-WebView\\msedge.dll']
  const items = targets.map((target, index) => {
    const explanation = explainFile({ path: target })
    const record = { id: `system-${index}`, path: target, name: path.win32.basename(target), bytes: 600 * 1024 ** 2, mtimeMs: 1700000000000 }
    return { ...record, ...fileActionPolicy(record, { apps: [], exclusions: [] }), what: explanation.what, result: explanation.result,
      plainSummary: buildPlainSummary(explanation, 'forbidden'), explanationKind: explanation.kind }
  })
  // A cached pre-fix description must be repaired too, not only newly generated results.
  items[1].what = 'Windows Windows 运行所需的文件或更新和修复需要的数据。'
  items[1].reason = '这是 Windows 系统资源或维护数据，请通过系统功能管理。'
  let vite, browser
  try {
    vite = await createServer({ server: { host: '127.0.0.1', port: 0 } }); await vite.listen()
    browser = await chromium.launch({ channel: 'msedge', headless: true })
    const page = await browser.newPage({ viewport: { width: 1180, height: 850 } })
    const errors = []
    page.on('pageerror', error => errors.push(error.message))
    await page.addInitScript(records => {
      localStorage.setItem('trashvoid-onboarding-v1', 'done')
      window.trashVoidAPI = {
        listDrives: async () => [{ letter: 'C:', label: '测试磁盘' }], loadScanCache: async () => null,
        onScanProgress: () => () => {}, onCleanupProgress: () => () => {},
        aiSettings: async () => ({ enabled: false }), getSchedule: async () => ({ enabled: false }),
        findLargeFiles: async () => ({ token: 'fixture', items: records, scannedFiles: 3, partial: false }),
        searchLocal: async () => ({ items: records.map(item => ({ ...item, kind: 'file' })), checked: 3, searchedRoots: ['C:\\'] }),
        onSearchProgress: () => () => {}, cancelSearch: () => {},
        trashLargeFile: () => { throw Error('Protected records must never be deleted') }
      }
    }, items)
    await page.goto(`http://127.0.0.1:${vite.httpServer.address().port}`)
    await clickWorkspaceTool(page, '空间')
    await page.getByRole('button', { name: '大文件', exact: true }).click()
    await page.getByRole('button', { name: '开始扫描', exact: true }).click()
    await page.locator('.large-file-entry').first().waitFor()
    assert.equal(await page.locator('.large-file-entry').count(), 3)
    for (const row of await page.locator('.large-file-entry').all()) {
      const text = await row.innerText()
      assert.doesNotMatch(text, /Windows\s+Windows/i)
      assert.equal((text.match(/运行所需的文件/g) || []).length, 1)
      assert.doesNotMatch(text, /清理结论/)
      assert.match(text, /不能直接清理/)
      assert.doesNotMatch(text, /处理建议：|请通过系统功能管理/)
      assert.equal(await (await fileMenu(page, row)).getByRole('button', { name: '删除（移入回收站）', exact: true }).count(), 0)
      await page.keyboard.press('Escape')
    }
    await page.screenshot({ path: path.join(output, 'large-1180.png'), fullPage: true })
    await page.setViewportSize({ width: 980, height: 680 })
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1))
    await page.screenshot({ path: path.join(output, 'large-980.png'), fullPage: true })
    await page.getByRole('button', { name: '搜索', exact: true }).click()
    await page.getByRole('textbox', { name: '搜索名称或路径', exact: true }).fill('Windows')
    await page.getByRole('button', { name: '搜索', exact: true }).last().click()
    await page.getByText('33b29865.msi', { exact: true }).waitFor()
    assert.doesNotMatch(await page.locator('.search-page').innerText(), /Windows\s+Windows|否则可能丢失资料/)
    assert.deepEqual(errors, [])
    console.log(JSON.stringify({ passed: true, realComponents: true, syntheticRecords: true,
      checks: ['fresh and cached system text', 'purpose and handling once', 'protected deletion stays unavailable', 'narrow layout', 'search purpose is not a combined risk paragraph'], output }))
  } finally { await browser?.close(); await vite?.close() }
}
main().catch(error => { console.error(error); process.exitCode = 1 })
