// Layout fixture for scripts/verify-spacing.cjs. Vite refuses inline scripts in
// dev (`script-src 'self'`), so the page loads this module and picks the view
// from the query string.
import { createApp, h } from 'vue'
import ElementPlus from 'element-plus'
import 'element-plus/dist/index.css'
import '/src/styles.css'
import Dashboard from '/src/views/DashboardView.vue'

const mib = 1024 ** 2
const gib = 1024 ** 3
const drive = { letter: 'C:', usedGb: 196.3, totalGb: 200, usedBytes: 196.3 * gib, freeBytes: 3.7 * gib }
const groups = [
  {
    key: 'safe',
    totalItems: 1200,
    totalBytes: 73.8 * mib,
    items: [
      { id: 'a', name: '浏览器网页缓存', bytes: 50 * mib, count: 1100, risk: 'safe', reason: '网页临时缓存。', impact: '删了下次打开会重新生成。' },
      { id: 'b', name: 'Windows 更新下载缓存', bytes: 23.8 * mib, count: 100, risk: 'safe', reason: '更新下载的临时文件。', impact: '删了下次更新要重新下载。' }
    ]
  },
  { key: 'caution', totalItems: 2, totalBytes: 1024, items: [] }
]
const initialSummary = {
  total: 1200,
  bytes: 73.8 * mib,
  groups: [
    { key: 'safe:0', risk: 'safe', label: '浏览器网页缓存', count: 1100, bytes: 50 * mib, selectedCount: 1100, selectedBytes: 50 * mib },
    { key: 'safe:1', risk: 'safe', label: 'Windows 更新下载缓存', count: 100, bytes: 23.8 * mib, selectedCount: 100, selectedBytes: 23.8 * mib }
  ]
}
const rows = [
  { id: 'f1', name: 'data_0', path: 'C:\\Users\\Tester\\AppData\\Local\\Microsoft\\Edge\\User Data\\Default\\Cache\\data_0', bytes: mib, bucket: 'safe:0' },
  { id: 'f2', name: 'data_1', path: 'C:\\Users\\Tester\\AppData\\Local\\Microsoft\\Edge\\User Data\\Default\\Cache\\data_1', bytes: mib / 2, bucket: 'safe:0' }
]

window.trashVoidAPI = {
  aiSettings: async () => ({ enabled: false }),
  onAiSettingsChanged: () => () => {},
  onFilesChanged: () => () => {},
  indexedCleanupSummary: async () => initialSummary,
  indexedCleanupPage: async () => ({ items: rows, total: rows.length }),
  listCleanupExclusions: async () => [],
  onCleanupProgress: () => () => {}
}

const props = { drives: [drive], drive: 'C:', groups, scanReady: true, indexedCleanup: initialSummary }
const root = h(Dashboard, props)

createApp({ render: () => root }).use(ElementPlus).mount('#app')
window.__spacingReady = true
