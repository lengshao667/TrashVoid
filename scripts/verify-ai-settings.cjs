// Browser verification against isolated settings and mocked transports; no live model calls.
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'C:/Users/qsrgu/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright')
const { createAiService } = require('../electron/ai-explainer')

async function main() {
  const output = path.resolve(__dirname, '../build/ai-settings-check')
  await fs.mkdir(output, { recursive: true })
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'trashvoid-ai-settings-ui-'))
  const requests = [], openedLinks = [], checks = [], pageErrors = []
  const encryption = { isEncryptionAvailable: () => true, encryptString: value => Buffer.from(value), decryptString: value => value.toString() }
  const service = createAiService({ directory, encryption,
    search: async () => [{ title: '公开样例', url: 'https://example.com/docs', snippet: '公开测试资料' }],
    request: async (config, _key, body) => {
      requests.push({ provider: config.provider, model: body.model, hasNativeSearch: !!body.parameters?.enable_search })
      const result = { choices: [{ message: { content: '这是公开样例，具体用途需要核对。' } }] }
      return config.provider === 'qwen' ? { output: result } : result
    } })
  let vite, browser
  try {
    const { createServer } = require('vite')
    vite = await createServer({ server: { host: '127.0.0.1', port: 0 } })
    await vite.listen()
    const address = vite.httpServer.address()
    browser = await chromium.launch({ channel: 'msedge', headless: true })
    const page = await browser.newPage({ viewport: { width: 1180, height: 850 } })
    page.on('pageerror', error => pageErrors.push(error.message))
    await page.exposeFunction('fixtureSettings', () => service.settings())
    await page.exposeFunction('fixtureSave', input => service.save(input))
    await page.exposeFunction('fixtureSaveSearch', input => service.saveSearch(input))
    await page.exposeFunction('fixtureTest', () => service.analyze('', true))
    await page.exposeFunction('fixtureTestSearch', () => service.testSearch())
    await page.exposeFunction('fixtureToggle', (enabled, scope) => service.setEnabled(enabled, scope))
    await page.exposeFunction('fixtureOpen', url => { openedLinks.push(url) })
    await page.addInitScript(() => {
      localStorage.setItem('trashvoid-onboarding-v1', 'done')
      window.trashVoidAPI = {
        listDrives: async () => [{ letter: 'C:', label: '测试磁盘' }], loadScanCache: async () => null,
        onScanProgress: () => () => {}, onCleanupProgress: () => () => {},
        getSchedule: async () => ({ enabled: false }), getScheduleHistory: async () => ({ runs: [], totalCount: 0, totalBytes: 0 }),
        aiSettings: () => window.fixtureSettings(), aiSave: input => window.fixtureSave(input),
        aiSaveSearch: input => window.fixtureSaveSearch(input), aiTest: () => window.fixtureTest(), aiTestSearch: () => window.fixtureTestSearch(),
        aiSetEnabled: (enabled, scope) => window.fixtureToggle(enabled, scope), openAiSource: url => window.fixtureOpen(url)
      }
    })
    await page.goto(`http://127.0.0.1:${address.port}`)
    async function openSettings() {
      await page.getByRole('button', { name: '设置', exact: true }).click()
      await page.getByRole('button', { name: /智能解释/ }).click()
      await page.locator('.ai-settings h3').first().waitFor()
    }
    await openSettings()
    const panel = page.locator('.ai-settings')
    const model = panel.getByLabel('模型', { exact: true })
    await model.waitFor()
    assert.equal(await model.inputValue(), '')
    // 地址只在“自定义地址”时才出现，默认不打扰用户。
    assert.equal(await panel.getByLabel('服务地址（Base URL）', { exact: true }).count(), 0)
    checks.push('New configuration is empty; the address field stays hidden until needed')

    const keyInput = panel.getByLabel(/服务密钥/)
    await keyInput.evaluate(input => {
      const clipboard = new DataTransfer()
      clipboard.setData('text/plain', JSON.stringify({ base_url: 'https://api.example.test/v1', model: 'fixture-model', api_key: 'fixture-paste-key' }))
      input.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: clipboard }))
    })
    assert.equal(await panel.getByLabel('服务地址（Base URL）', { exact: true }).inputValue(), 'https://api.example.test/v1')
    assert.equal(await model.inputValue(), 'fixture-model')
    assert.equal(await keyInput.inputValue(), 'fixture-paste-key')
    assert.equal(requests.length, 0, 'pasting must not send a network request')
    assert.equal((await service.settings()).model, '', 'pasting must not save settings')
    checks.push('Pasted connection fields are parsed locally without saving or requesting')

    // 一键导入：粘贴智谱格式的密钥，应自动补齐地址和免费模型。
    const glmKey = 'a'.repeat(32) + '.' + 'b'.repeat(16)
    await panel.getByLabel(/服务密钥/).fill(glmKey)
    await page.getByRole('button', { name: '导入并保存', exact: true }).click()
    assert.equal(await model.inputValue(), 'glm-4.7-flash')
    assert.equal(await panel.getByLabel('服务地址（Base URL）', { exact: true }).count(), 0)
    await page.getByText('已保存并连接成功', { exact: true }).last().waitFor()
    await panel.locator('.el-select').first().click()
    await page.getByRole('option', { name: '自定义地址…', exact: true }).click()
    await model.fill('vendor/custom-model:latest')
    await panel.getByLabel('服务地址（Base URL）', { exact: true }).fill('https://api.example.test/v1')
    await panel.getByLabel(/服务密钥/).fill('fixture-model-key')
    await page.getByRole('button', { name: '导入并保存', exact: true }).click()
    await page.waitForFunction(async () => (await window.fixtureSettings()).model === 'vendor/custom-model:latest')
    assert.equal((await service.settings()).model, 'vendor/custom-model:latest')
    assert.equal(await panel.getByLabel(/服务密钥/).inputValue(), '')
    await panel.getByRole('button', { name: '测试', exact: true }).click()
    await page.getByText('连接测试通过（测试不跑联网搜索，搜索是否可用请点下面的“测试联网搜索”）。', { exact: true }).waitFor()
    // 第一次“导入并保存”已经自动测过一次，第二次才是自定义模型。
    assert.deepEqual(requests[0], { provider: 'compatible', model: 'glm-4.7-flash', hasNativeSearch: false })
    assert.deepEqual(requests.at(-1), { provider: 'compatible', model: 'vendor/custom-model:latest', hasNativeSearch: false })
    const modelRequests = requests.length
    checks.push('GLM is an editable example; arbitrary model IDs use the generic transport')
    await panel.getByRole('button', { name: '可以去智谱免费申请', exact: true }).click()
    assert.ok(openedLinks.includes('https://bigmodel.cn/usercenter/proj-mgmt/apikeys'))
    checks.push('Official configuration links open the expected guide')

    const searchPanel = panel.locator('.search-settings')
    await searchPanel.locator('.el-select').click()
    await page.getByRole('option', { name: 'Tavily', exact: true }).click()
    await searchPanel.getByLabel(/搜索密钥/).fill('fixture-search-key')
    await searchPanel.getByRole('button', { name: '保存搜索设置', exact: true }).click()
    await searchPanel.getByRole('button', { name: '测试联网搜索', exact: true }).click()
    await searchPanel.getByText(/检索成功，返回 1 个网页结果/).waitFor()
    assert.equal(requests.length, modelRequests, 'testing search never calls the model')
    await searchPanel.getByRole('button', { name: 'Tavily 官方教程', exact: true }).click()
    checks.push('Search has its own key, guide and test; testing it never calls the model')
    await page.screenshot({ path: path.join(output, 'compatible-1180.png'), fullPage: true })
    await searchPanel.locator('.el-select').click()
    await page.getByRole('option', { name: '博查（国内可直连）', exact: true }).click()
    assert.equal(await searchPanel.getByRole('button', { name: '获取博查密钥', exact: true }).count(), 1)
    assert.equal(await searchPanel.getByRole('button', { name: '测试联网搜索', exact: true }).isDisabled(), true)
    await searchPanel.getByRole('button', { name: '获取博查密钥', exact: true }).click()
    checks.push('Bocha has its own instructions; an unsaved provider cannot reuse another search key')

    await panel.locator('.el-select').first().click()
    await page.getByRole('option', { name: '通义百炼（自带联网）', exact: true }).click()
    assert.equal(await model.inputValue(), 'qwen-plus')
    await panel.getByLabel(/服务密钥/).fill('fixture-native-key')
    await page.getByRole('button', { name: '导入并保存', exact: true }).click()
    await page.waitForFunction(async () => (await window.fixtureSettings()).provider === 'qwen')
    await page.getByText('已保存并连接成功', { exact: true }).last().waitFor()
    assert.equal((await service.settings()).provider, 'qwen')
    assert.equal(await panel.locator('.search-settings').count(), 0)
    assert.equal(await panel.getByRole('button', { name: '官方联网搜索说明', exact: true }).count(), 1)
    await panel.getByRole('button', { name: '测试', exact: true }).click()
    await page.getByText(/模型连接成功，但没有返回可核对的联网来源/).waitFor()
    assert.deepEqual(requests.at(-1), { provider: 'qwen', model: 'qwen-plus', hasNativeSearch: true })
    checks.push('Existing native search transport is unchanged and has official instructions')

    // 用户改过模型名之后重开设置，不能被“服务商默认模型”覆盖。
    await model.fill('qwen-plus-2025')
    await panel.getByLabel(/服务密钥/).fill('fixture-native-key')
    await page.getByRole('button', { name: '导入并保存', exact: true }).click()
    await page.waitForFunction(async () => (await window.fixtureSettings()).model === 'qwen-plus-2025')
    await page.setViewportSize({ width: 980, height: 680 })
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth))
    await page.screenshot({ path: path.join(output, 'native-980.png'), fullPage: true })
    checks.push('Settings fit the narrower desktop layout without horizontal overflow')
    await page.reload()
    await openSettings()
    assert.equal(await page.locator('.ai-settings').getByLabel('模型', { exact: true }).inputValue(), 'qwen-plus-2025')
    assert.equal((await service.settings()).hasKey, true)
    assert.deepEqual(pageErrors, [])
    checks.push('Reload keeps the edited model name instead of the provider default')
    const filename = path.join(directory, 'ai-settings.json')
    const legacy = { ...JSON.parse(await fs.readFile(filename, 'utf8')), enabled: true, autoExplain: true, consentVersion: 1 }
    await fs.writeFile(filename, JSON.stringify(legacy))
    await page.reload()
    await openSettings()
    await page.getByText('发送的信息范围已更新，请重新开启并确认；原来的模型和密钥仍保留。', { exact: true }).waitFor()
    assert.equal(await page.locator('.ai-settings').getByRole('switch', { name: 'AI 解释', exact: true }).getAttribute('aria-checked'), 'false')
    assert.equal(requests.length, modelRequests + 3)
    checks.push('Old automatic consent visibly requires confirmation and makes no new model request')
    const report = { mode: 'mocked transports, no paid API calls', checks, passed: checks.length, modelRequests: requests.length, output }
    await fs.writeFile(path.join(output, 'report.json'), JSON.stringify(report, null, 2))
    console.log(JSON.stringify(report))
  } finally {
    await browser?.close()
    await vite?.close()
    assert.ok(path.basename(directory).startsWith('trashvoid-ai-settings-ui-'))
    await fs.rm(directory, { recursive: true, force: true })
  }
}
main().catch(error => { console.error(error); process.exitCode = 1 })
