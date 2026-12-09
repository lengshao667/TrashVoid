const test = require('node:test')
const assert = require('node:assert/strict')
const { loadCleanupRules, validateRule, findCandidateOverlaps } = require('./cleanup-rule-engine')
const { explainFile } = require('./file-explainer')
const { localReviewReason } = require('./cleanup-semantic-guard')

test('mainstream domestic, dev, browser and Windows rules load with strict tiering and safety guards', () => {
  const rules = loadCleanupRules()
  const byId = new Map(rules.map(rule => [rule.id, rule]))

  // Windows safe rules stay compatible with Windows 11 10.0.26300+
  for (const id of ['windows.temp', 'windows.user-temp', 'windows.local-temp', 'windows.directx-shader-cache', 'windows.inet-cache']) {
    const rule = byId.get(id)
    assert.ok(rule, id)
    assert.equal(rule.risk, 'safe', id)
    assert.equal(rule.compatibility.maxVersion, '10.0.29999', id)
  }
  assert.equal(byId.get('windows.thumbnail-cache'), undefined, 'Explorer thumbcache is intentionally excluded to prevent live Explorer icon/overlay glitches')

  // Domestic apps, update caches, logs, and dev caches are strictly caution with process/service gates
  for (const id of [
    'douyin.web-cache', 'douyin.code-cache', 'douyin.gpu-cache', 'douyin.ttnet-cache',
    'baidu-netdisk.update-cache', 'jianying.effect-cache', 'jianying.downloader-cache',
    'tencent.wechat-logs', 'tencent.wxwork-logs', 'tencent.wemeet-logs',
    'electron.download-cache', 'electron-builder.download-cache', 'pnpm.metadata-cache',
    'go.build-cache', 'poetry.download-cache', 'bun.download-cache', 'composer.download-cache',
    'cursor.web-cache', 'windsurf.web-cache', 'claude.web-cache', 'obsidian.web-cache',
    'figma.web-cache', 'postman.web-cache', 'slack.web-cache', 'github-desktop.web-cache',
    'epic.web-cache', 'epic.web-cache-4430', 'battlenet.browser-cache', 'riot.web-cache',
    'baidu-netdisk.web-cache', 'quark-cloud-drive.web-cache', 'adrive.web-cache',
    'wxwork.desktop-web-cache', 'jianying.prerender-cache', 'jianying.image-cache',
    'kook.web-cache', 'coze.web-cache', 'lenovo-pcmanager.web-cache',
    'spotify.data-cache', 'qqmusic.web-cache',
    'vscode.cached-data', 'vscode.crash-reports',
    'jetbrains.ide-cache', 'jetbrains.ide-logs', 'android-studio.ide-cache', 'android-studio.ide-logs'
  ]) {
    const rule = byId.get(id)
    assert.ok(rule, id)
    assert.equal(rule.risk, 'caution', id)
    assert.equal(rule.requiresSoftwareClosed, true, id)
    assert.ok(rule.minAgeHours >= 24, id)
  }

  // Protected Tencent roots still reject unreviewed subpaths (e.g. WXWork\upgrade or xwechat\msg)
  const sampleLogRule = byId.get('tencent.wxwork-logs')
  assert.throws(() => validateRule({
    ...sampleLogRule,
    id: 'tencent.wxwork-upgrade-unsafe',
    target: { template: '%APPDATA%\\Tencent\\WXWork\\upgrade', operation: 'delete-children' }
  }), /protected application data area/)
  assert.throws(() => validateRule({
    ...sampleLogRule,
    id: 'jetbrains.broad-wildcard-unsafe',
    target: { template: '%LOCALAPPDATA%\\JetBrains\\*\\options', operation: 'delete-children' },
    profilePattern: '^(IntelliJIdea)[0-9.]+$'
  }), /not narrow enough/)
})

test('semantic guard permits audited update/package caches while still blocking personal docs and keys inside them', () => {
  const cases = [
    ['netease.music.update-cache', 'C:\\Users\\demo\\AppData\\Local\\Netease\\Cloudmusic\\update\\cloudmusic_package.exe', true],
    ['baidu-netdisk.update-cache', 'C:\\Users\\demo\\AppData\\Roaming\\baidu\\BaiduNetdisk\\AutoUpdate\\Download\\MainApp\\pkg.zip', true],
    ['electron.download-cache', 'C:\\Users\\demo\\AppData\\Local\\electron\\Cache\\electron-v28.3.3-win32-x64.zip', true],
    ['douyin.ttnet-cache', 'C:\\Users\\demo\\AppData\\Roaming\\Douyin\\TTNetCache\\disk_cache\\blob_001', true],
    ['tencent.wechat-logs', 'C:\\Users\\demo\\AppData\\Roaming\\Tencent\\xwechat\\log\\mm_20261116.xlog', true],
    // Personal documents, spreadsheets, keys, and saves planted inside cache folders MUST stay protected
    ['baidu-netdisk.update-cache', 'C:\\Users\\demo\\AppData\\Roaming\\baidu\\BaiduNetdisk\\AutoUpdate\\Download\\notes.docx', false],
    ['electron.download-cache', 'C:\\Users\\demo\\AppData\\Local\\electron\\Cache\\private.key', false],
    ['douyin.web-cache', 'C:\\Users\\demo\\AppData\\Roaming\\Douyin\\Cache\\report.pdf', false],
    ['jianying.effect-cache', 'C:\\Users\\demo\\AppData\\Local\\JianyingPro\\User Data\\Cache\\effect\\wallet.wallet', false]
  ]
  for (const [ruleId, targetPath, shouldAllow] of cases) {
    const exp = explainFile({ path: targetPath })
    const reason = localReviewReason({ ruleId, risk: 'caution', path: targetPath, explanationKind: exp.kind })
    if (shouldAllow) assert.equal(reason, '', `Expected allow for ${ruleId} :: ${targetPath}, got: ${reason} (kind=${exp.kind})`)
    else assert.ok(reason.length > 0, `Expected block for personal file ${targetPath} (kind=${exp.kind})`)
  }
})
