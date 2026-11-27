const test = require('node:test')
const assert = require('node:assert/strict')
const { isDailyCleanupCandidate } = require('./daily-cleanup-policy')
const { loadCleanupRules } = require('./cleanup-rule-engine')

test('Daily cleanup policy excludes shader caches, IDE rebuild caches, and diagnostic logs while keeping everyday caches', () => {
  const rules = loadCleanupRules()
  const byId = new Map(rules.map(rule => [rule.id, rule]))

  // Excluded: GPU/system shader caches, IDE index/bytecode caches, diagnostic logs
  for (const id of [
    'windows.directx-shader-cache', 'nvidia.dx-cache', 'nvidia.gl-cache', 'nvidia.compute-cache',
    'amd.dx-cache', 'amd.vulkan-cache', 'chrome.gr-shader-cache', 'edge.dawn-shader-cache', 'firefox.shader-cache',
    'jetbrains.ide-cache', 'android-studio.ide-cache', 'vscode.cached-data',
    'windows.cbs-history', 'windows.user-crash-dumps', 'vscode.crash-reports', 'tencent.wechat-logs', 'jetbrains.ide-logs'
  ]) {
    const rule = byId.get(id)
    assert.ok(rule, `rule exists: ${id}`)
    assert.equal(isDailyCleanupCandidate({ ruleId: rule.id, ruleCategory: rule.category }), false, `${id} should be excluded from daily cleanup`)
  }

  // Kept: temp files, browser caches, app caches, update caches, dev download caches
  for (const id of [
    'windows.temp', 'windows.user-temp', 'edge.web-cache', 'chrome.web-cache',
    'douyin.web-cache', 'douyin.ttnet-cache', 'jianying.effect-cache',
    'baidu-netdisk.update-cache', 'netease.music.update-cache', 'steam.web-cache',
    'electron.download-cache', 'pnpm.metadata-cache', 'npm.download-cache'
  ]) {
    const rule = byId.get(id)
    assert.ok(rule, `rule exists: ${id}`)
    assert.equal(isDailyCleanupCandidate({ ruleId: rule.id, ruleCategory: rule.category }), true, `${id} should stay in daily cleanup`)
  }
})

test('Daily cleanup grouping merges same-app and dev-download rows while keeping singletons flat', async () => {
  const { groupDailyRows, isDailyCleanupRule } = await import('../src/utils/daily-cleanup-groups.mjs')

  assert.equal(isDailyCleanupRule({ ruleId: 'nvidia.dx-cache', category: 'app-cache' }), false)
  assert.equal(isDailyCleanupRule({ ruleId: 'windows.cbs-history', category: 'diagnostic' }), false)
  assert.equal(isDailyCleanupRule({ ruleId: '', category: '' }), true)

  const rows = [
    { key: '1', ruleId: 'douyin.ttnet-cache', name: '抖音网络媒体缓存', bytes: 250 },
    { key: '2', ruleId: 'douyin.web-cache', name: '抖音网页缓存', bytes: 200 },
    { key: '3', ruleId: 'electron.download-cache', name: 'Electron 二进制下载缓存', bytes: 600 },
    { key: '4', ruleId: 'pnpm.metadata-cache', name: 'pnpm 元数据下载缓存', bytes: 240 },
    { key: '5', ruleId: 'baidu-netdisk.update-cache', name: '百度网盘更新安装包缓存', bytes: 770 },
    { key: '6', ruleId: 'office.wef-cache', name: 'Office 加载项网页缓存', bytes: 70 }
  ]

  const grouped = groupDailyRows(rows, 'caution')
  assert.equal(grouped.length, 4)
  assert.equal(grouped[0].label, '开发工具下载缓存')
  assert.equal(grouped[0].isBundle, true)
  assert.equal(grouped[0].bytes, 840)
  assert.equal(grouped[0].items.length, 2)

  assert.equal(grouped[1].label, '百度网盘更新安装包缓存')
  assert.equal(grouped[1].isBundle, false)

  assert.equal(grouped[2].label, '抖音客户端缓存')
  assert.equal(grouped[2].isBundle, true)
  assert.equal(grouped[2].bytes, 450)

  assert.equal(grouped[3].label, 'Office 加载项网页缓存')
  assert.equal(grouped[3].isBundle, false)
})
