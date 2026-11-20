const { revealWorkspaceTools } = require('./fixtures/workspace-nav.cjs')
// Isolated diagnostic: replies are assistant-authored fixtures, not live model inference.
const fs = require('node:fs/promises')
const path = require('node:path')
const http = require('node:http')
const assert = require('node:assert/strict')
const { fileMenu } = require('./fixtures/file-menu.cjs')
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'C:/Users/qsrgu/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright')
const { createAiService } = require('../electron/ai-explainer')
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
    const realSettings = await createAiService({ directory: 'C:/Users/qsrgu/AppData/Roaming/trashvoid-app', encryption }).settings()
    report.installedConfig = { enabled: realSettings.enabled, hasKey: realSettings.hasKey, provider: realSettings.provider }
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
    await page.exposeFunction('fixtureSettings', () => service.settings())
    await page.exposeFunction('fixturePreview', target => service.preview(target))
    await page.exposeFunction('fixtureAnalyze', target => service.analyze(target))
    await page.exposeFunction('fixtureAutomatic', target => service.analyzeAutomatic(target))
    await page.exposeFunction('fixtureToggle', (enabled, scope) => service.setEnabled(enabled, scope))
    await page.exposeFunction('fixtureTest', () => service.analyze('', true))
    await page.exposeFunction('fixtureInspect', target => ({ id: target, name: '图形缓存测试样本', path: target, kind: 'file', bytes: 16, what: 'Chrome 图形渲染缓存', impact: '缓存可重建，处理资格由规则判断。', recommendation: '建议先核对', evidence: ['测试样本'],
      roleKind: behavior === 'guarantee' ? 'software-config' : ['uncertainty', 'conditional'].includes(behavior) ? 'media-file' : 'unknown', canDelete: ['uncertainty', 'conditional'].includes(behavior) }))
    await service.save({ ...config, enabled: false })
    await page.addInitScript(() => {
      localStorage.setItem('trashvoid-onboarding-v1', 'done')
      window.trashVoidAPI = {
        listDrives: async () => [{ letter: 'C:', label: '测试磁盘' }], loadScanCache: async () => null,
        onScanProgress: () => () => {}, onCleanupProgress: () => () => {},
        inspectFile: target => window.fixtureInspect(target),
        aiSettings: () => window.fixtureSettings(), aiPreview: target => window.fixturePreview(target),
        aiAnalyze: target => window.fixtureAnalyze(target), aiTest: () => window.fixtureTest(),
        aiAutoExplain: id => window.fixtureAutomatic(id), aiSetEnabled: (enabled, scope) => window.fixtureToggle(enabled, scope)
      }
    })
    await page.goto('http://127.0.0.1:5183')
    await revealWorkspaceTools(page)
    await page.locator('.workspace-nav').getByRole('button', { name: '文件识别', exact: true }).click()
    await page.getByRole('textbox', { name: '文件或文件夹完整路径' }).fill(samples[1][1])
    await page.getByRole('button', { name: '看用途', exact: true }).click()
    await page.getByRole('switch', { name: 'AI 解释', exact: true }).waitFor()
    assert.equal(await page.getByRole('switch', { name: 'AI 解释', exact: true }).getAttribute('aria-checked'), 'false')
    assert.equal(await page.locator('.inspector-feedback').count(), 0)
    check('UI replaces ratings with one initially-off AI switch')
    await service.save(config)
    const countBeforeCancel = requests.length
    await page.getByRole('switch', { name: 'AI 解释', exact: true }).click()
    await page.getByRole('button', { name: '暂不开启', exact: true }).click()
    assert.equal(requests.length, countBeforeCancel)
    check('Cancelling consent makes no network request')
    await page.getByRole('switch', { name: 'AI 解释', exact: true }).click()
    await page.getByText(/原始文件名和完整路径不会发送/).waitFor()
    await page.getByText(/不会发送完整配置、目录清单或其他文件正文/).waitFor()
    await page.getByRole('button', { name: '开启', exact: true }).click()
    await page.locator('.inspector-purpose.is-ai').waitFor()
    assert.equal(await page.locator('.inspector-purpose').count(), 1)
    assert.equal(await page.locator('.inspector-ai-reference').textContent(), '（AI 解释仅供参考）')
    assert.match(await page.locator('.inspector-advice.is-ai').textContent(), /^建议\s/)
    assert.match(await page.locator('.inspector-advice.is-ai').textContent(), /暂不建议清理/)
    assert.doesNotMatch(await page.locator('.inspector-advice.is-ai').textContent(), /点击删除|移入回收站|通过.*卸载/)
    assert.ok(await page.locator('.inspector-advice.is-ai').evaluate(el => el.getBoundingClientRect().top >= document.querySelector('.inspector-purpose').getBoundingClientRect().bottom))
    assert.equal(await page.locator('.inline-ai-answer, .inspector-result details, .inline-ai small').count(), 0)
    await page.waitForFunction(() => document.getAnimations().filter(a => a.effect?.getTiming().iterations !== Infinity).every(a => a.playState === 'finished'))
    await page.screenshot({ path: path.join(output, 'ai-result.png'), fullPage: true })
    check('AI replaces the local purpose with a core summary, retaining any inference limits')
    await service.save(config); behavior = '401'
    await page.getByRole('textbox', { name: '文件或文件夹完整路径' }).fill(samples[1][1] + '_second')
    await page.getByRole('button', { name: '看用途', exact: true }).click()
    await page.getByText(/AI 请求失败（HTTP 401）/).waitFor()
    check('UI displays HTTP errors and exits loading state')
    assert.equal(await page.getByRole('button', { name: '重试', exact: true }).count(), 0)
    await page.getByText('搜索失败时，关闭再开启 AI 解释', { exact: true }).waitFor()
    const retryRequestCount = requests.length
    behavior = 'html'
    await page.getByRole('switch', { name: 'AI 解释', exact: true }).click()
    await page.waitForFunction(() => document.querySelector('[role="switch"][aria-label="AI 解释"]')?.getAttribute('aria-checked') === 'false')
    assert.equal(requests.length, retryRequestCount)
    assert.equal(await page.locator('.inline-ai-error').count(), 0)
    await page.getByRole('switch', { name: 'AI 解释', exact: true }).click()
    await page.getByRole('button', { name: '开启', exact: true }).click()
    await page.getByText('<img src=x onerror="window.injectedAI=true">这是模型输出的普通文字。', { exact: true }).waitFor()
    assert.equal(await page.locator('.inspector-purpose img').count(), 0)
    assert.equal(await page.evaluate(() => !!window.injectedAI), false)
    assert.equal(requests.length, retryRequestCount + 1)
    check('Off/on retries through the AI switch with a fresh request and clears the previous error')
    check('Model markup renders as text, not executable HTML')
    for (const mode of ['uncertainty', 'guarantee', 'conditional']) {
      await service.save(config); behavior = mode
      await page.getByRole('textbox', { name: '文件或文件夹完整路径' }).fill(samples[1][1] + '_' + mode)
      await page.getByRole('button', { name: '看用途', exact: true }).click()
      await page.locator('.inspector-purpose.is-ai').waitFor()
      const purpose = await page.locator('.inspector-purpose').textContent(), conclusion = await page.locator('.inspector-advice.is-ai').textContent()
      if (mode === 'uncertainty') { assert.match(purpose, /还不清楚/); assert.match(conclusion, /暂不建议清理/) }
      if (mode === 'guarantee') {
        assert.doesNotMatch(purpose + conclusion, /不会丢失|不会影响/)
        assert.match(conclusion, /不能直接清理/)
        assert.ok(await (await fileMenu(page, page.locator('.inspector-actions'))).getByRole('button', { name: '删除（移入回收站）', exact: true }).isDisabled())
        await page.keyboard.press('Escape')
      }
      if (mode === 'conditional') { assert.doesNotMatch(purpose, /如果/); assert.match(conclusion, /如果没有可用备份，删除后可能无法恢复/) }
      await page.locator('.inspector-result').screenshot({ path: path.join(output, 'safety-' + mode + '.png') })
      check('Real inspector preserves safe copy and local protection: ' + mode)
    }
    await service.save(config); behavior = 'hold'
    const heldStarted = new Promise(resolve => { heldEntered = resolve })
    await page.getByRole('textbox', { name: '文件或文件夹完整路径' }).fill(samples[5][1])
    await page.getByRole('button', { name: '看用途', exact: true }).click()
    await heldStarted
    await page.getByRole('textbox', { name: '文件或文件夹完整路径' }).fill(samples[1][1] + '_latest')
    await page.getByRole('button', { name: '看用途', exact: true }).click()
    await page.waitForFunction(() => document.querySelector('.inspector-result .inspector-path')?.textContent.endsWith('_latest'))
    assert.equal(await page.locator('.inspector-purpose.is-ai').count(), 0)
    behavior = 'ok'; releaseHeld()
    await page.locator('.inspector-purpose.is-ai').filter({ hasText: /Chrome/ }).waitFor()
    assert.doesNotMatch(await page.locator('.inspector-purpose').textContent(), /Steam/)
    check('Changing the inspected file discards the previous in-flight answer')
    await page.getByRole('switch', { name: 'AI 解释', exact: true }).click()
    const requestsWhileOff = requests.length
    await page.getByRole('textbox', { name: '文件或文件夹完整路径' }).fill(samples[1][1] + '_off')
    await page.getByRole('button', { name: '看用途', exact: true }).click()
    await page.waitForFunction(() => document.querySelector('[role="switch"][aria-label="AI 解释"]')?.getAttribute('aria-checked') === 'false')
    assert.equal(requests.length, requestsWhileOff)
    assert.equal(await page.locator('.inspector-purpose.is-ai').count(), 0)
    check('Turning AI off prevents calls for subsequently inspected files')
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
