const fs = require('node:fs/promises')
const path = require('node:path')
const os = require('node:os')
const assert = require('node:assert/strict')
const { chromium } = require('C:/Users/qsrgu/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright')
const { createAiService } = require('../electron/ai-explainer')
const { createFileInspector } = require('../electron/file-inspector')
const { searchWeb } = require('../electron/web-search')
async function run() {
  const output = path.resolve(__dirname, '../build/search-settings-qa')
  await fs.mkdir(output, { recursive: true })
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'trashvoid-search-settings-'))
  const directory = path.join(root, 'settings'), folder = path.join(root, 'unrecognized-folder')
  await fs.mkdir(folder)
  let modelCalls = 0, searchCalls = 0
  const queries = []
  const encryption = { isEncryptionAvailable: () => true, encryptString: s => Buffer.from(s), decryptString: b => b.toString() }
  const service = createAiService({ directory, encryption,
    search: (provider, key, query) => searchWeb(provider, key, query, async (url, options) => {
      searchCalls++; queries.push(query)
      assert.equal(url.hostname, 'api.tavily.com'); assert.equal(options.headers.Authorization, 'Bearer fixture-search-key')
      return { results: [{ title: 'ImHex documentation', url: 'https://example.com/imhex', content: 'ImHex is a hex editor and binary analysis tool.' }] }
    }), request: async (_config, key, body) => {
      modelCalls++; assert.equal(key, 'fixture-model-key')
      const data = JSON.parse(body.messages[1].content)
      assert.equal(data.features.userSearchTerm, 'ImHex')
      assert.match(data.webResults[0].snippet, /hex editor/)
      return { choices: [{ message: { content: '这是十六进制编辑工具，用于查看和分析二进制文件。' } }] }
    } })
  await service.save({ enabled: true, provider: 'compatible', baseUrl: 'https://api.deepseek.com', model: 'fixture-model', key: 'fixture-model-key', searchProvider: 'deepseek' })
  const savedBefore = JSON.parse(await fs.readFile(path.join(directory, 'ai-settings.json'), 'utf8'))
  const inspector = createFileInspector()
  const { createServer } = require('vite')
  const server = await createServer({ server: { host: '127.0.0.1', port: 5187, strictPort: true } })
  await server.listen()
  const browser = await chromium.launch({ channel: 'msedge', headless: true })
  try {
    const page = await browser.newPage({ viewport: { width: 1180, height: 850 } }), errors = []
    page.on('pageerror', e => errors.push(e.message))
    await page.exposeFunction('settingsFixture', () => service.settings())
    await page.exposeFunction('searchSaveFixture', value => service.saveSearch(value))
    await page.exposeFunction('searchTestFixture', () => service.testSearch())
    await page.exposeFunction('toggleFixture', (value, scope) => service.setEnabled(value, scope))
    await page.exposeFunction('inspectFixture', target => inspector.inspect(target, 1))
    await page.exposeFunction('autoFixture', (id, options) => service.analyzeAutomatic(inspector.inspectionSnapshot(id, 1).path, options))
    await page.addInitScript(() => {
      localStorage.setItem('trashvoid-onboarding-v1', 'done')
      window.trashVoidAPI = {
        listDrives: async () => [{ letter: 'C:', label: '测试盘', totalGb: 100, usedGb: 50 }], loadScanCache: async () => null,
        onScanProgress: () => () => {}, onCleanupProgress: () => () => {},
        onRecycleProgress: () => () => {}, onTransferProgress: () => () => {},
        getSchedule: async () => ({ enabled: false, frequency: '每周' }), getRuleUpdateStatus: async () => ({}),
        aiSettings: () => window.settingsFixture(), aiSaveSearch: value => window.searchSaveFixture(value),
        aiTestSearch: () => window.searchTestFixture(), aiSetEnabled: (value, scope) => window.toggleFixture(value, scope),
        inspectFile: target => window.inspectFixture(target), aiAutoExplain: (id, options) => window.autoFixture(id, options),
        showItemInFolder: async () => true, openAiSource: async () => true
      }
    })
    await page.goto('http://127.0.0.1:5187')
    await page.getByRole('button', { name: '更多工具', exact: true }).hover()
    await page.getByRole('menuitem', { name: '设置与定期清理' }).click()
    await page.getByRole('button', { name: /智能解释.*查看解释依据/ }).click()
    const panel = page.locator('.search-settings')
    await panel.getByRole('heading', { name: '联网搜索', exact: true }).waitFor()
    await panel.getByRole('button', { name: '保存搜索设置', exact: true }).click()
    await panel.getByText('尚未配置搜索密钥', { exact: true }).first().waitFor()
    assert.equal(await panel.getByRole('button', { name: '测试联网搜索' }).isDisabled(), true)
    assert.equal(searchCalls, 0); assert.equal(modelCalls, 0)
    await panel.getByPlaceholder('粘贴搜索服务提供的 API Key').fill('fixture-search-key')
    await panel.getByRole('button', { name: '保存搜索设置' }).click()
    await panel.getByPlaceholder('已加密保存，留空保留').waitFor()
    assert.equal(await panel.getByPlaceholder('已加密保存，留空保留').inputValue(), '')
    await panel.getByRole('button', { name: '测试联网搜索' }).click()
    await panel.getByText(/检索成功，返回 1 个网页结果/).waitFor()
    assert.equal(modelCalls, 0); assert.equal(searchCalls, 1)
    await panel.getByRole('button', { name: '移除搜索密钥' }).click()
    await panel.getByText(/已移除搜索密钥/).waitFor()
    assert.equal((await service.settings()).hasKey, true)
    await panel.getByPlaceholder('粘贴搜索服务提供的 API Key').fill('fixture-search-key')
    await panel.getByRole('button', { name: '保存搜索设置' }).click()
    await panel.getByPlaceholder('已加密保存，留空保留').waitFor()
    await panel.screenshot({ path: path.join(output, 'search-settings.png') })
    await page.setViewportSize({ width: 390, height: 844 })
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), 'settings overflow')
    await page.setViewportSize({ width: 1180, height: 850 })
    await page.getByRole('button', { name: '返回空间清理', exact: true }).click()
    await page.getByRole('textbox', { name: '文件或文件夹完整路径' }).fill(folder)
    await page.getByRole('button', { name: '看用途', exact: true }).click()
    await page.getByRole('switch', { name: 'AI 解释', exact: true }).click()
    await page.getByRole('button', { name: '开启', exact: true }).click()
    await page.getByText(/缺少有效搜索词/).waitFor()
    assert.equal(modelCalls, 0); assert.equal(searchCalls, 1)
    await page.getByRole('button', { name: '补充搜索词', exact: true }).click()
    const dialog = page.getByRole('dialog', { name: '补充搜索词' })
    await dialog.getByRole('textbox').fill('ImHex')
    await dialog.getByRole('button', { name: '按此关键词查找' }).click()
    await dialog.waitFor({ state: 'hidden' })
    await page.locator('.inspector-purpose.is-ai').filter({ hasText: /十六进制编辑工具/ }).waitFor()
    assert.equal(modelCalls, 1); assert.equal(searchCalls, 2); assert.match(queries[1], /^ImHex/)
    assert.equal(await page.locator('.inspector-purpose').count(), 1)
    const savedAfter = JSON.parse(await fs.readFile(path.join(directory, 'ai-settings.json'), 'utf8'))
    for (const field of ['secret', 'model', 'baseUrl']) assert.equal(savedBefore[field], savedAfter[field])
    await page.locator('.file-inspector').screenshot({ path: path.join(output, 'refined-search.png') })
    assert.deepEqual(errors, [])
    const report = { mode: 'isolated search and model fixtures; no real API keys', passed: ['missing-key state', 'separate encrypted search settings', 'search test without model call', 'remove search credential only', 'responsive settings', 'unknown keywords block empty query', 'explicit name search', 'web results reach model', 'one core answer', 'AI credentials unchanged'] }
    await fs.writeFile(path.join(output, 'report.json'), JSON.stringify(report, null, 2))
    console.log(JSON.stringify(report))
  } finally {
    await browser.close(); await server.close()
    assert.ok(root.startsWith(path.join(os.tmpdir(), 'trashvoid-search-settings-')))
    await fs.rm(root, { recursive: true, force: true })
  }
}
run().catch(e => { console.error(e); process.exitCode = 1 })
