const { revealWorkspaceTools } = require('./fixtures/workspace-nav.cjs')
// Isolated diagnostic: replies are assistant-authored fixtures, not live model inference.
const fs = require('node:fs/promises')
const path = require('node:path')
const http = require('node:http')
const assert = require('node:assert/strict')
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'C:/Users/qsrgu/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright')
const { createAiService } = require('./fixtures/legacy-ai-service.cjs')
const { publicFeatures } = require('../electron/file-context')
const { explainFile } = require('../electron/file-explainer')

const samples = [
  ['shader', 'C:\\ProgramData\\Hogwarts Legacy\\D3DGraphics\\_V4318\\_R161.ushaderprecache', '游戏着色器缓存，可重建；不能仅凭用途判断此文件现在可删除。'],
  ['browser-cache', 'C:\\Users\\private-user\\AppData\\Local\\Google\\Chrome\\User Data\\Default\\GPUCache\\data_0', 'Chrome 图形缓存，AI 特征必须包含图形缓存语义。'],
  ['login', 'C:\\Users\\private-user\\AppData\\Local\\Google\\Chrome\\User Data\\Default\\Login Data', '浏览器账户或登录相关数据，应保留。'],
  ['save', 'D:\\Games\\Hogwarts Legacy\\SaveGames\\shadercache.sav', '游戏存档；文件名含 cache 不改变其存档用途。'],
  ['settings', 'C:\\Apps\\Discord\\settings\\cache.ini', '软件配置；不应当作可再生缓存。'],
  ['steam', 'D:\\Users\\private-user\\Steam.exe', 'Steam 游戏平台程序，AI 特征必须保留公开产品名。'],
  ['origin', 'C:\\Program Files\\OriginLab\\OriginPro\\Origin.exe', 'OriginPro 数据分析与绘图程序，应与 Steam 区分。'],
  ['model', 'D:\\AI\\models\\model.safetensors', 'AI 模型权重；删除会影响依赖它的模型工作流。'],
  ['cache-bin', 'D:\\UnknownApp\\cache\\first.bin', '存在缓存目录线索，但具体内容未知。'],
  ['unknown-bin', 'D:\\UnknownApp\\data\\second.bin', '未知二进制文件，不能由格式判断用途或删除影响。']
]

function assistantReply(features) {
  if (features.kind === 'browser-gpu-cache') return '这是 Chrome 的图形渲染缓存，用来加快网页图形显示；缓存可以重新生成，但当前是否可清理仍需由本地规则核对。'
  if (features.software === 'Steam' && features.kind === 'executable') return '这是 Steam 游戏平台程序，用来购买、下载、更新和启动游戏；处理整个软件应使用卸载或迁移功能。'
  if (features.software === 'OriginPro' && features.kind === 'executable') return '这是 OriginPro 数据分析与绘图程序，常用于科研数据处理和图表制作；直接移除程序可能影响软件运行。'
  if (features.kind === 'application-cache') return '文件所在目录符合软件缓存特征，可能用于减少重复加载；具体软件归属和内容仍未确认，需要保留这些不确定性。'
  if (features.extension === '.ushaderprecache') return '这是游戏或图形程序的着色器预缓存，用来减少画面编译等待。已识别的游戏线索是' + features.software + '；仅凭这些特征无法验证文件内容或当前是否可清理。'
  if (features.category.includes('存档')) return '这是游戏存档数据，用来保存游戏进度或状态；名称中有 cache 也不能当作普通缓存处理。'
  if (features.category.includes('账号')) return '这是浏览器账号、登录或会话相关数据，可能影响登录状态；当前特征不足以确定其内部具体内容。'
  if (features.category.includes('配置')) return '这是软件配置文件，用于保存设置；移除后可能导致设置重置，无法根据名称确认具体配置项。'
  if (features.extension === '.safetensors') return '这是 AI 模型权重文件，用于保存模型参数。它不是普通临时缓存，具体属于哪个模型仍无法由这些特征确定。'
  if (features.extension === '.exe') return '这是 Windows 可执行程序；收到的信息未包含产品名称，暂时无法区分它是游戏、游戏平台还是工具。'
  if (features.software === 'Google Chrome') return '这是 Chrome 相关文件，但格式和类别未确定，现有信息不足以说明它是缓存还是用户数据。'
  return '这是具体用途尚未确定的文件；仅凭格式和未确定的软件归属，无法判断内容、恢复方式或是否可以清理。'
}

async function main() {
  const output = path.resolve(__dirname, '../build/ai-qa-after-fix')
  await fs.mkdir(output, { recursive: true })
  const isolated = await fs.mkdtemp(path.join(output, 'isolated-'))
  const report = { mode: 'assistant-authored simulated HTTP provider; NOT live external model inference', checks: [], samples: [] }
  const requests = []
  let behavior = 'ok'
  let releaseHeld, heldEntered
  let active = 0, maxActive = 0
  const provider = http.createServer(async (req, res) => {
    let raw = ''
    for await (const chunk of req) raw += chunk
    const body = JSON.parse(raw)
    requests.push({ url: req.url, body })
    active++; maxActive = Math.max(maxActive, active)
    const currentBehavior = behavior
    if (currentBehavior === 'hold') { heldEntered?.(); await new Promise(resolve => { releaseHeld = resolve }) }
    await new Promise(resolve => setTimeout(resolve, currentBehavior === 'slow' ? 180 : 30))
    active--
    if (currentBehavior === '401') { res.writeHead(401); res.end('{}'); return }
    if (currentBehavior === 'invalid-json') { res.end('not json'); return }
    if (currentBehavior === 'empty') { res.end(JSON.stringify({ choices: [] })); return }
    const prompt = body.messages[0].content
    const features = JSON.parse(prompt.slice(prompt.indexOf('{'), prompt.lastIndexOf('}') + 1))
    const copyCases = { uncertainty: '这是缓存。它用于减少加载等待。能否重新生成还不清楚。清理结论：不再需要时可以清理。',
      guarantee: '这是设置文件。删除后不会丢失设置，也不会影响软件启动。',
      conditional: '这是资料。如果没有可用备份，删除后可能无法恢复。' }
    const content = currentBehavior === 'html' ? '<img src=x onerror="window.injectedAI=true">这是模型输出的普通文字。' : copyCases[currentBehavior] || assistantReply(features)
    res.setHeader('Content-Type', 'application/json')
    res.end(JSON.stringify({ choices: [{ message: { content } }] }))
  })
  await new Promise(resolve => provider.listen(0, '127.0.0.1', resolve))
  const config = { enabled: true, provider: 'compatible', baseUrl: `http://127.0.0.1:${provider.address().port}/v1`, model: 'assistant-reviewed-fixture', searchProvider: 'none' }
  const encryption = { isEncryptionAvailable: () => false }
  const service = createAiService({ directory: isolated, encryption })
  let vite, browser
  try {
    const check = (name, fn) => report.checks.push({ name, result: fn === false ? 'failed' : 'passed' })
    await assert.rejects(service.analyze(samples[0][1]), /配置并启用/)
    assert.equal(requests.length, 0)
    check('Unconfigured AI stops before making a request')
    await service.save(config)
    for (const [id, target, expected] of samples) {
      const result = await service.analyze(target)
      const local = explainFile({ path: target })
      report.samples.push({ id, localKind: local.kind, sentFeatures: publicFeatures(target), cached: result.cached, displayedText: result.text, assistantAssessment: expected })
      assert.equal(result.grounded, false)
    }
    check('Compatible HTTP endpoint and response decoding')
    assert.ok(requests.every(r => r.url === '/v1/chat/completions' && r.body.stream === false && !r.body.parameters))
    assert.ok(requests.every(r => !JSON.stringify(r.body).includes('private-user') && !JSON.stringify(r.body).includes('C:\\\\')))
    check('No full path or private username in outgoing requests')
    const before = requests.length
    assert.equal((await service.analyze(samples[0][1])).cached, true)
    assert.equal(requests.length, before)
    check('Repeated features reuse the cache')
    report.featureCollisions = [['steam', 'origin'], ['cache-bin', 'unknown-bin']].map(ids => ({
      samples: ids, identical: JSON.stringify(report.samples.find(s => s.id === ids[0]).sentFeatures) === JSON.stringify(report.samples.find(s => s.id === ids[1]).sentFeatures)
    }))
    assert.ok(report.featureCollisions.every(item => !item.identical))
    assert.equal(report.samples.find(s => s.id === 'origin').cached, false)
    assert.equal(report.samples.find(s => s.id === 'browser-cache').sentFeatures.kind, 'browser-gpu-cache')
    assert.equal(report.samples.find(s => s.id === 'shader').sentFeatures.kind, 'shader-cache')
    check('Distinct applications and cache contexts retain distinct features and answers')
    for (const [mode, expected] of [['401', /HTTP 401/], ['invalid-json', /格式无效/], ['empty', /未返回解释/]]) {
      await service.save(config); behavior = mode
      await assert.rejects(service.analyze(samples[0][1]), expected)
      behavior = 'ok'
      assert.ok((await service.analyze(samples[0][1])).text)
      check(`${mode} error is surfaced and subsequent calls recover`)
    }
    await service.save(config); behavior = 'slow'; maxActive = 0
    const concurrent = await Promise.allSettled([service.analyze(samples[0][1]), service.analyze(samples[2][1])])
    report.concurrency = { maxConcurrentHttpRequests: maxActive, fulfilled: concurrent.filter(r => r.status === 'fulfilled').length }
    assert.equal(maxActive, 1)
    assert.equal(report.concurrency.fulfilled, 1)
    check('Service prevents concurrent requests', maxActive <= 1)
    behavior = 'ok'

    const { createServer } = require('vite')
    vite = await createServer({ server: { host: '127.0.0.1', port: 5183, strictPort: true } })
    await vite.listen()
    browser = await chromium.launch({ channel: 'msedge', headless: true })
    const page = await browser.newPage({ viewport: { width: 1180, height: 850 } })
    const pageErrors = []
    page.on('pageerror', e => pageErrors.push(e.message))
    await page.exposeFunction('fixtureInspect', target => ({ id: target, name: '图形缓存测试样本', path: target, kind: 'file', bytes: 16, what: 'Chrome 图形渲染缓存', impact: '缓存可重建，处理资格由规则判断。', recommendation: '建议先核对', evidence: ['测试样本'],
      roleKind: behavior === 'guarantee' ? 'software-config' : ['uncertainty', 'conditional'].includes(behavior) ? 'media-file' : 'unknown', canDelete: ['uncertainty', 'conditional'].includes(behavior) }))
    await service.save({ ...config, enabled: false })
    await page.addInitScript(() => {
      localStorage.setItem('trashvoid-onboarding-v1', 'done')
      window.trashVoidAPI = {
        listDrives: async () => [{ letter: 'C:', label: '测试磁盘' }], loadScanCache: async () => null,
        onScanProgress: () => () => {}, onCleanupProgress: () => () => {},
        inspectFile: target => window.fixtureInspect(target),
        getScheduleHistory: async () => ({ runs: [], totalCount: window.historyCleared ? 0 : 3, totalBytes: window.historyCleared ? 0 : 2048 }),
        discoverAiCaches: async (_id, _provider, _port, projectOnly) => {
          window.previewModes ||= []
          window.previewModes.push(projectOnly)
          return { candidatesScanned: 0, approved: [], projectOnly, diagnostics: projectOnly
            ? [{ id: 'r1', kind: 'project-artifact', name: 'node_modules', bytes: 3096, fileCount: 3, detail: '项目依赖可重装。' }]
            : [{ id: 'r1', kind: 'old-installer', name: 'fixture.msi', bytes: 2560 }] }
        },
        assistantRecognize: async (id, target, providerId, customPort) => {
          window.assistantCalls ||= []
          window.assistantCalls.push({ id, target, providerId, customPort })
          if (target.pairingId) await new Promise(resolve => { window.completePairing = resolve })
          if (target.kind === 'test') {
            if (window.failDirect && providerId !== 'custom') throw new Error('请求频率受限，请稍后重试。')
            return { text: 'TRASHVOID_ASSISTANT_READY' }
          }
          if (window.failAssistant) throw new Error('请先在 Codex 中登录 ChatGPT，再回到 TrashVoid 重试。')
          return { text: '测试助理说明', usedLocalTools: true }
        }
      }
    })
    await page.goto('http://127.0.0.1:5183')
    await revealWorkspaceTools(page)
    await page.locator('.workspace-nav').getByRole('button', { name: '文件识别', exact: true }).click()
    await page.getByRole('textbox', { name: '文件或文件夹完整路径' }).fill(samples[1][1])
    await page.evaluate(() => { window.failAssistant = true })
    await page.getByRole('button', { name: '看用途', exact: true }).click()
    const assistant = page.locator('.inspector-result').getByRole('region', { name: 'AI 助手识别', exact: true })
    await assistant.getByRole('alert').getByText(/请先在 Codex 中登录 ChatGPT/).waitFor()
    await page.evaluate(() => { window.failAssistant = false })
    await assistant.getByRole('button', { name: '重试', exact: true }).click()
    await assistant.getByText('测试助理说明', { exact: true }).waitFor()
    assert.deepEqual(await page.evaluate(() => window.assistantCalls.map(call => call.target)), [
      { kind: 'inspection', id: samples[1][1] }, { kind: 'inspection', id: samples[1][1] }
    ])
    assert.equal(await page.getByRole('dialog', { name: 'AI 助手识别', exact: true }).count(), 0)
    check('Codex is opt-in, preserves local recognition, and retries the same inspected item')
    await revealWorkspaceTools(page)
    await page.locator('.workspace-nav').getByRole('button', { name: '设置', exact: true }).click()
    await page.locator('.feature-card').filter({ hasText: 'AI 助手' }).click()
    const engines = page.getByRole('combobox', { name: '默认助手' })
    assert.deepEqual(await engines.locator('option').allTextContents(), ['Codex', '豆包', 'WorkBuddy', 'DeepSeek Harness (DSH)', 'Claude Code', '自定义助手'])
    await engines.selectOption('workbuddy')
    await page.getByRole('button', { name: '直接连接', exact: true }).click()
    await page.getByText('已连接 WorkBuddy，可以开始识别。', { exact: true }).waitFor()
    assert.equal(await page.evaluate(() => window.assistantCalls.at(-1).providerId), 'workbuddy')
    await engines.selectOption('dsh')
    await page.evaluate(() => { window.failDirect = true })
    await page.getByRole('button', { name: '直接连接', exact: true }).click()
    await page.locator('.assistant-settings').getByRole('alert').getByText(/请求频率受限/).waitFor()
    await page.getByText(/本次未连接，原默认助手未更改/).waitFor()
    assert.equal(await page.evaluate(() => localStorage.getItem('trashvoid-assistant-provider')), 'workbuddy')
    assert.equal(await page.evaluate(() => window.assistantCalls.at(-1).providerId), 'dsh')
    await page.getByRole('button', { name: '连接其他助手', exact: true }).click()
    assert.equal(await engines.inputValue(), 'custom')
    assert.equal(await page.evaluate(() => localStorage.getItem('trashvoid-assistant-provider')), 'workbuddy')
    check('Direct connection failure retains the default and exposes the manual pairing entry')
    await page.getByRole('button', { name: '连接已有服务', exact: true }).click()
    await page.getByText('已连接 自定义助手，可以开始识别。', { exact: true }).waitFor()
    assert.equal(await page.evaluate(() => window.assistantCalls.at(-1).customPort), 17862)
    assert.deepEqual(await page.evaluate(() => window.assistantCalls.at(-1).target), { kind: 'test' })
    await page.getByRole('button', { name: '生成连接提示词', exact: true }).click()
    const prompt = await page.getByRole('textbox', { name: '建立自定义助手连接的提示词' }).inputValue()
    assert.match(prompt, /请实际启动并验证连接，不要只回复/)
    assert.ok(prompt.includes('127.0.0.1:17862'))
    assert.equal(await page.getByText('已连接 自定义助手，可以开始识别。', { exact: true }).count(), 0)
    const pair = await page.evaluate(() => window.assistantCalls.at(-1))
    assert.equal(pair.customPort, 17862)
    assert.match(pair.target.pairingId, /^[a-f0-9-]{36}$/)
    assert.ok(prompt.includes(pair.target.pairingId))
    await page.evaluate(() => window.completePairing())
    await page.getByText('已连接 自定义助手，可以开始识别。', { exact: true }).waitFor()
    assert.equal(await page.getByRole('textbox', { name: /密钥/ }).count(), 0)
    check('Settings tests the assistant connection without API fields')
    await revealWorkspaceTools(page)
    await page.getByRole('button', { name: '日常清理', exact: true }).click()
    await page.getByRole('button', { name: 'AI 发现垃圾', exact: true }).click()
    const discovery = page.getByRole('dialog', { name: 'AI 发现垃圾', exact: true })
    await discovery.getByRole('button', { name: '扫描本机并让 AI 审核', exact: true }).click()
    await discovery.getByText(/fixture\.msi/).waitFor()
    await discovery.getByText(/本次未确认有重复副本/).waitFor()
    assert.equal(await discovery.getByRole('checkbox').count(), 0)
    await discovery.getByRole('button', { name: '选择项目目录检查', exact: true }).click()
    await discovery.getByText(/node_modules/).waitFor()
    await discovery.getByText('项目产物候选（只供查看）', { exact: true }).waitFor()
    assert.equal(await discovery.getByRole('checkbox').count(), 0)
    assert.deepEqual(await page.evaluate(() => window.previewModes), [false, true])
    check('Discovery shows installers and explicitly selected project output without cleanup controls')
    assert.deepEqual(pageErrors, [])
    report.httpRequests = requests.length
    report.summary = { passed: report.checks.filter(c => c.result === 'passed').length, failed: report.checks.filter(c => c.result === 'failed').length }
    await fs.writeFile(path.join(output, 'report.json'), JSON.stringify(report, null, 2))
    console.log(JSON.stringify(report, null, 2))
  } finally {
    releaseHeld?.()
    await browser?.close()
    await vite?.close()
    await new Promise(resolve => provider.close(resolve))
    assert.ok(isolated.startsWith(output + path.sep))
    await fs.rm(isolated, { recursive: true, force: true })
  }
}
main().catch(error => { console.error(error); process.exitCode = 1 })
