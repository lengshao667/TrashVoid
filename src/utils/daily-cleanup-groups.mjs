// Shared daily-cleanup filter + app/category bundling for DashboardView.vue.
// Keeps the daily list concise: excludes shader rebuild caches, IDE index caches,
// and diagnostic logs, and merges multi-rule entries from the same app or family
// into one expandable row when 2+ items are present.

export const DAILY_EXCLUDED_RULE_IDS = new Set([
  'windows.directx-shader-cache',
  'firefox.shader-cache',
  'chrome.gr-shader-cache',
  'chrome.dawn-shader-cache',
  'edge.gr-shader-cache',
  'edge.dawn-shader-cache',
  'nvidia.compute-cache',
  'nvidia.dx-cache',
  'nvidia.gl-cache',
  'amd.dx-cache',
  'amd.dx9-cache',
  'amd.dxc-cache',
  'amd.vulkan-cache',
  'amd.opengl-cache',
  'jetbrains.ide-cache',
  'android-studio.ide-cache',
  'vscode.cached-data'
])

const DEV_DOWNLOAD_RULE_IDS = new Set([
  'electron.download-cache',
  'electron-builder.download-cache',
  'pnpm.metadata-cache',
  'npm.download-cache',
  'pip.http-cache',
  'yarn.download-cache',
  'uv.download-cache',
  'nuget.download-cache',
  'go.build-cache',
  'poetry.download-cache',
  'bun.download-cache',
  'composer.download-cache'
])

const FAMILY_RULES = [
  ['windows.', (risk) => ({ id: 'windows', label: risk === 'safe' ? 'Windows 系统临时缓存' : 'Windows 系统缓存' })],
  ['chrome.', () => ({ id: 'chrome', label: 'Chrome 浏览器缓存' })],
  ['edge.', () => ({ id: 'edge', label: 'Edge 浏览器缓存' })],
  ['firefox.', () => ({ id: 'firefox', label: 'Firefox 浏览器缓存' })],
  ['brave.', () => ({ id: 'brave', label: 'Brave 浏览器缓存' })],
  ['vivaldi.', () => ({ id: 'vivaldi', label: 'Vivaldi 浏览器缓存' })],
  ['opera.', () => ({ id: 'opera', label: 'Opera 浏览器缓存' })],
  ['chromium.', () => ({ id: 'chromium', label: 'Chromium 浏览器缓存' })],
  ['douyin.', () => ({ id: 'douyin', label: '抖音客户端缓存' })],
  ['jianying.', () => ({ id: 'jianying', label: '剪映素材缓存' })],
  ['bilibili.', () => ({ id: 'bilibili', label: '哔哩哔哩客户端缓存' })],
  ['dingtalk.', () => ({ id: 'dingtalk', label: '钉钉客户端缓存' })],
  ['feishu.', () => ({ id: 'feishu', label: '飞书客户端缓存' })],
  ['steam.', () => ({ id: 'steam', label: 'Steam 客户端缓存' })],
  ['vscode.', () => ({ id: 'vscode', label: 'VS Code 界面缓存' })],
  ['discord.', () => ({ id: 'discord', label: 'Discord 客户端缓存' })],
  ['codex.', () => ({ id: 'codex', label: 'Codex 客户端缓存' })],
  ['trae.', () => ({ id: 'trae', label: 'TRAE 客户端缓存' })],
  ['wechat-devtools.', () => ({ id: 'wechat-devtools', label: '微信开发者工具缓存' })],
  ['netease.music.', () => ({ id: 'netease-music', label: '网易云音乐缓存' })],
  ['cursor.', () => ({ id: 'cursor', label: 'Cursor 界面缓存' })],
  ['windsurf.', () => ({ id: 'windsurf', label: 'Windsurf 界面缓存' })],
  ['claude.', () => ({ id: 'claude', label: 'Claude Desktop 缓存' })],
  ['obsidian.', () => ({ id: 'obsidian', label: 'Obsidian 界面缓存' })],
  ['figma.', () => ({ id: 'figma', label: 'Figma 界面缓存' })],
  ['postman.', () => ({ id: 'postman', label: 'Postman 界面缓存' })],
  ['slack.', () => ({ id: 'slack', label: 'Slack 界面缓存' })],
  ['github-desktop.', () => ({ id: 'github-desktop', label: 'GitHub Desktop 缓存' })],
  ['epic.', () => ({ id: 'epic', label: 'Epic Games 启动器缓存' })],
  ['baidu-netdisk.', () => ({ id: 'baidu-netdisk', label: '百度网盘缓存' })],
  ['quark-cloud-drive.', () => ({ id: 'quark-cloud-drive', label: '夸克网盘缓存' })],
  ['adrive.', () => ({ id: 'adrive', label: '阿里云盘缓存' })],
  ['kook.', () => ({ id: 'kook', label: 'KOOK 语音缓存' })],
  ['coze.', () => ({ id: 'coze', label: 'Coze 扣子缓存' })],
  ['lenovo-pcmanager.', () => ({ id: 'lenovo-pcmanager', label: '联想电脑管家缓存' })]
]

export function isDailyCleanupRule(item) {
  if (!item) return false
  const ruleId = String(item.ruleId || '').trim().toLowerCase()
  const category = String(item.category || item.ruleCategory || '').trim().toLowerCase()
  if (category === 'diagnostic') return false
  if (ruleId && DAILY_EXCLUDED_RULE_IDS.has(ruleId)) return false
  return true
}

export function resolveDailyBundle(row, risk = 'safe') {
  const ruleId = String(row?.ruleId || '').trim().toLowerCase()
  if (!ruleId) return null
  if (DEV_DOWNLOAD_RULE_IDS.has(ruleId)) {
    return { id: 'dev-downloads', label: '开发工具下载缓存' }
  }
  for (const [prefix, factory] of FAMILY_RULES) {
    if (ruleId.startsWith(prefix)) return factory(risk)
  }
  if (ruleId.startsWith('ai.')) {
    const parts = ruleId.split('.')
    if (parts[1]) {
      const baseName = String(row?.appName || row?.name || parts[1]).replace(/\s*(?:界面|网页|脚本|图形|媒体|资源|更新|临时)?缓存.*$/, '').trim() || parts[1]
      return { id: `ai-${parts[1]}`, label: `${baseName} 缓存` }
    }
  }
  return null
}

export function groupDailyRows(rows, risk = 'safe') {
  const buckets = new Map()
  const ordered = []
  for (const row of rows || []) {
    const bundle = resolveDailyBundle(row, risk)
    const bucketKey = bundle ? `bundle:${risk}:${bundle.id}` : `single:${row.key}`
    if (!buckets.has(bucketKey)) {
      const entry = {
        key: bucketKey,
        bundleId: bundle?.id || '',
        label: bundle?.label || row.name,
        items: [],
        bytes: 0
      }
      buckets.set(bucketKey, entry)
      ordered.push(entry)
    }
    const target = buckets.get(bucketKey)
    target.items.push(row)
    target.bytes += Number(row.bytes) || 0
  }

  return ordered
    .map((entry) => {
      const items = [...entry.items].sort((a, b) => (Number(b.bytes) || 0) - (Number(a.bytes) || 0))
      if (items.length === 1) {
        return {
          key: items[0].key,
          isBundle: false,
          label: items[0].name,
          bytes: Number(items[0].bytes) || 0,
          item: items[0],
          items
        }
      }
      return {
        key: entry.key,
        isBundle: true,
        label: entry.label,
        bytes: entry.bytes,
        item: null,
        items
      }
    })
    .sort((a, b) => b.bytes - a.bytes)
}
