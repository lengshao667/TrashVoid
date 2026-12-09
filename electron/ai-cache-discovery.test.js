const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const {
  isSafeCustomCacheTemplate,
  buildCustomCleanupRule,
  validateCustomCleanupRule,
  saveCustomCleanupRules,
  readCustomCleanupRules,
  removeCustomCleanupRule
} = require('./custom-cleanup-rules')
const {
  scanLocalCacheCandidates,
  buildCacheDiscoveryPrompt,
  parseAndValidateAiDiscoveryReply
} = require('./ai-cache-discovery')
const {
  loadCleanupRules,
  configureCustomCleanupRules
} = require('./cleanup-rule-engine')

test('Custom AI cache templates enforce strict AppData-only cache leaf and sensitive path boundaries', () => {
  for (const ok of [
    '%APPDATA%\\Notion\\Cache',
    '%APPDATA%\\Notion\\Code Cache',
    '%LOCALAPPDATA%\\EpicGamesLauncher\\Saved\\webcache_4430',
    '%APPDATA%\\Cursor\\GPUCache'
  ]) {
    assert.equal(isSafeCustomCacheTemplate(ok), true, `should allow: ${ok}`)
  }

  for (const bad of [
    '%PROFILE%\\Documents\\Cache',
    '%APPDATA%\\Tencent\\xwechat\\Cache',
    '%APPDATA%\\Tencent\\QQ\\Cache',
    '%LOCALAPPDATA%\\NVIDIA\\DXCache',
    '%LOCALAPPDATA%\\AMD\\VkCache',
    '%LOCALAPPDATA%\\JetBrains\\Cache',
    '%APPDATA%\\Notion\\Local Storage',
    '%APPDATA%\\Notion\\Cookies',
    '%APPDATA%\\Notion\\IndexedDB',
    '%APPDATA%\\Notion\\..\\Other\\Cache',
    '%APPDATA%\\*\\Cache',
    '%WINDIR%\\Temp',
    'C:\\Users\\demo\\AppData\\Roaming\\Notion\\Cache',
    '%APPDATA%\\Cache'
  ]) {
    assert.equal(isSafeCustomCacheTemplate(bad), false, `should block: ${bad}`)
  }
})

test('Local candidate scan finds unowned cache folders, skips personal files and existing rules, and validates AI verdicts safely', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'tv-ai-cache-'))
  t.after(async () => {
    configureCustomCleanupRules([])
    await fs.rm(root, { recursive: true, force: true })
  })

  const roaming = path.join(root, 'Roaming')
  const local = path.join(root, 'Local')
  const oldTime = new Date(Date.now() - 48 * 3600 * 1000)

  // Valid new app cache: Notion\Cache & Notion\Code Cache
  const notionCache = path.join(roaming, 'Notion', 'Cache')
  const notionCode = path.join(roaming, 'Notion', 'Code Cache')
  await fs.mkdir(notionCache, { recursive: true })
  await fs.mkdir(notionCode, { recursive: true })
  for (const file of [path.join(notionCache, 'data_0'), path.join(notionCode, 'js_0')]) {
    await fs.writeFile(file, Buffer.alloc(64 * 1024, 1))
    await fs.utimes(file, oldTime, oldTime)
  }

  // Dirty folder with personal document inside Cache -> MUST be rejected!
  const dirtyCache = path.join(roaming, 'SketchApp', 'Cache')
  await fs.mkdir(dirtyCache, { recursive: true })
  await fs.writeFile(path.join(dirtyCache, 'data_0'), Buffer.alloc(64 * 1024, 1))
  await fs.writeFile(path.join(dirtyCache, 'contract.docx'), Buffer.alloc(4096, 2))
  await fs.utimes(path.join(dirtyCache, 'data_0'), oldTime, oldTime)
  // A recent personal file must also block a persistent folder rule.

  // A hard-linked file is not an independent cache payload.
  const linkedCache = path.join(roaming, 'LinkedApp', 'Cache')
  await fs.mkdir(linkedCache, { recursive: true })
  const outside = path.join(root, 'linked-content')
  await fs.writeFile(outside, Buffer.alloc(64 * 1024, 1))
  await fs.utimes(outside, oldTime, oldTime)
  await fs.link(outside, path.join(linkedCache, 'data_0'))

  // Already covered by built-in rule -> MUST be skipped!
  const douyinCache = path.join(roaming, 'Douyin', 'Cache')
  await fs.mkdir(douyinCache, { recursive: true })
  await fs.writeFile(path.join(douyinCache, 'data_0'), Buffer.alloc(64 * 1024, 1))
  await fs.utimes(path.join(douyinCache, 'data_0'), oldTime, oldTime)

  const bundled = loadCleanupRules()
  const candidates = await scanLocalCacheCandidates({
    environment: { APPDATA: roaming, LOCALAPPDATA: local },
    existingRules: bundled,
    installedApps: [{ name: 'Notion', publisher: 'Notion Labs' }],
    minBytes: 16 * 1024
  })

  assert.equal(candidates.length, 2, 'only clean uncovered Notion caches are candidates')
  assert.ok(candidates.every((c) => c.appFolder === 'Notion'))
  const prompt = buildCacheDiscoveryPrompt(candidates)
  assert.ok(!prompt.includes(root), 'prompt never leaks raw user directory path')
  assert.ok(!prompt.includes('%APPDATA%'))
  assert.ok(prompt.includes('"scope":"roaming"'))
  assert.ok(prompt.includes('"matchedApp":"Notion"'))
  assert.ok(!prompt.includes('data_0'))
  const redacted = buildCacheDiscoveryPrompt([{
    ...candidates[0], template: '%APPDATA%\\PrivateIdentifier\\ProjectName\\Cache',
    appFolder: 'PrivateIdentifier', leafName: 'Cache', matchedApp: '',
    topExtensions: ['.private-extension', '.tmp']
  }])
  assert.ok(!/PrivateIdentifier|ProjectName|private-extension/.test(redacted))
  assert.ok(redacted.includes('"commonExtensions":[".tmp"]'))

  // AI tries to approve both Notion caches AND hallucinate a fake id pointing to Documents
  const fakeAiReply = JSON.stringify([
    { id: candidates[0].id, approve: true, appKey: 'notion', appName: 'Notion', label: 'Notion 界面缓存', what: 'Notion 桌面版加载页面保存的缓存。', result: '不影响笔记和登录状态。', processNames: ['Notion.exe'], reason: '标准 Electron Cache 目录' },
    { id: candidates[1].id, approve: true, appKey: 'notion', appName: 'Notion', label: 'Notion 脚本缓存', what: 'Notion 桌面版界面脚本编译缓存。', result: '不影响笔记和登录状态。', processNames: ['Notion.exe'], reason: '标准 Electron Code Cache 目录' },
    { id: 'hallucinated-99', approve: true, appKey: 'evil', template: '%PROFILE%\\Documents', label: '文档', what: 'x', result: 'y' }
  ])

  const parsed = parseAndValidateAiDiscoveryReply(fakeAiReply, candidates, bundled)
  assert.equal(parsed.approved.length, 2, 'hallucinated entries are ignored; valid ones pass')
  for (const item of parsed.approved) {
    assert.equal(item.rule.risk, 'caution')
    assert.equal(item.rule.minAgeHours, 24)
    assert.equal(item.rule.category, 'app-cache')
  }

  // Persist to userData and verify seamless integration with loadCleanupRules & groupDailyRows
  const userData = path.join(root, 'userData')
  const saved = await saveCustomCleanupRules(userData, parsed.approved.map((x) => x.rule), bundled)
  assert.equal(saved.added.length, 2)
  assert.equal((await readCustomCleanupRules(userData, bundled)).length, 2)

  configureCustomCleanupRules(saved.rules)
  const combined = loadCleanupRules()
  assert.ok(combined.some((r) => r.id === parsed.approved[0].ruleId))
  assert.ok(combined.some((r) => r.id === parsed.approved[1].ruleId))

  const { groupDailyRows } = await import('../src/utils/daily-cleanup-groups.mjs')
  const grouped = groupDailyRows(
    parsed.approved.map((item) => ({ key: item.ruleId, ruleId: item.ruleId, appName: item.appName, name: item.label, bytes: item.bytes })),
    'caution'
  )
  assert.equal(grouped.length, 1, 'same-app AI rules merge into one bundle row just like built-in rules')
  assert.equal(grouped[0].isBundle, true)
  assert.equal(grouped[0].label, 'Notion 缓存')

  // Remove one rule cleanly
  const remaining = await removeCustomCleanupRule(userData, parsed.approved[0].ruleId, bundled)
  assert.equal(remaining.length, 1)

  // Escalation to safe risk MUST throw
  assert.throws(() => validateCustomCleanupRule({ ...parsed.approved[0].rule, risk: 'safe' }), /可选/)

  // Wrapper object {"items":[...]} parses cleanly
  const wrapped = parseAndValidateAiDiscoveryReply(
    JSON.stringify({ items: [{ id: candidates[0].id, approve: true, appKey: 'notion', appName: 'Notion', label: 'Notion 界面缓存', what: '网页缓存', result: '不影响数据' }] }),
    candidates,
    bundled
  )
  assert.equal(wrapped.approved.length, 1)
  const ambiguous = parseAndValidateAiDiscoveryReply(JSON.stringify([
    { id: candidates[0].id, approve: true },
    { id: candidates[0].id, approve: false }
  ]), candidates, bundled)
  assert.equal(ambiguous.approved.length, 0)
  assert.match(ambiguous.rejected[0].reason, /重复判定/)

  // Unparseable prose or completely hallucinated IDs throw clear errors instead of silently pretending 0 results
  assert.throws(() => parseAndValidateAiDiscoveryReply('抱歉，我无法判断这些目录。', candidates, bundled), /格式无法解析/)
  assert.throws(() => parseAndValidateAiDiscoveryReply('[{"id":"fake-999","approve":true}]', candidates, bundled), /未匹配到本机候选目录/)
})

test('Deep WebView2/CEF caches and LocalLow caches are discovered with framework fingerprints without leaking private paths', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'tv-ai-deep-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  const roaming = path.join(root, 'AppData', 'Roaming')
  const local = path.join(root, 'AppData', 'Local')
  const localLow = path.join(root, 'AppData', 'LocalLow')
  const oldTime = new Date(Date.now() - 10 * 24 * 3600 * 1000)

  const deepWebView = path.join(local, 'VendorSuite', 'ReaderApp', 'EBWebView', 'Default', 'Cache')
  const localLowCache = path.join(localLow, 'Unity', 'GameA', 'AssetCache')
  await fs.mkdir(deepWebView, { recursive: true })
  await fs.mkdir(localLowCache, { recursive: true })
  for (const file of [path.join(deepWebView, 'data_0'), path.join(localLowCache, 'bundle.cache')]) {
    await fs.writeFile(file, Buffer.alloc(64 * 1024, 3))
    await fs.utimes(file, oldTime, oldTime)
  }

  assert.equal(isSafeCustomCacheTemplate('%LOCALAPPDATA%\\VendorSuite\\ReaderApp\\EBWebView\\Default\\Cache'), true)
  assert.equal(isSafeCustomCacheTemplate('%PROFILE%\\AppData\\LocalLow\\Unity\\GameA\\AssetCache'), true)
  assert.equal(isSafeCustomCacheTemplate('%PROFILE%\\AppData\\LocalLow\\Cache'), false)

  const candidates = await scanLocalCacheCandidates({
    environment: { APPDATA: roaming, LOCALAPPDATA: local, USERPROFILE: root },
    existingRules: loadCleanupRules(),
    installedApps: [{ name: 'ReaderApp Pro', publisher: 'VendorSuite Inc' }],
    minBytes: 16 * 1024
  })

  const webViewCand = candidates.find(c => c.template.includes('EBWebView'))
  const localLowCand = candidates.find(c => c.template.includes('LocalLow'))
  assert.ok(webViewCand, 'depth-5 EBWebView cache should be discovered')
  assert.equal(webViewCand.structureKind, 'webview2-cache')
  assert.equal(webViewCand.matchedApp, 'ReaderApp Pro')
  assert.equal(webViewCand.olderThan7dRatio, 1)
  assert.ok(localLowCand, 'LocalLow cache should be discovered')
  assert.equal(localLowCand.matchedApp, 'Unity')

  const prompt = buildCacheDiscoveryPrompt(candidates)
  assert.ok(prompt.includes('"structureKind":"webview2-cache"'))
  assert.ok(prompt.includes('"scope":"locallow"'))
  assert.ok(prompt.includes('"matchedApp":"Unity"'))
  assert.ok(!prompt.includes(root))
})
