const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { createServer } = require('vite')
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'C:/Users/qsrgu/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright')

const outDir = 'C:/Users/qsrgu/AppData/Local/Temp/tv-disk-monitor-preview'

async function run() {
  await fs.mkdir(outDir, { recursive: true })
  const cache = await fs.mkdtemp(path.join(os.tmpdir(), 'tv-monitor-preview-'))
  const server = await createServer({ cacheDir: path.join(cache, 'vite'), server: { host: '127.0.0.1', port: 0, watch: null } })
  await server.listen()
  const browser = await chromium.launch({ channel: 'msedge', headless: true })
  try {
    const page = await browser.newPage({ viewport: { width: 1180, height: 900 }, deviceScaleFactor: 2 })
    page.setDefaultTimeout(20000)
    await page.addInitScript(() => {
      localStorage.setItem('trashvoid-onboarding-v1', 'done')
      const MB = 1024 ** 2, now = new Date(new Date().setHours(14, 0, 0, 0)).getTime(), callbacks = new Set()
      const state = window.monitorFixture = { now, checks: 0 }
      const groups = drive => [
        { path: drive + '\\Users\\qsrgu\\Downloads', name: 'Downloads', kind: 'folder', added: 700 * MB, count: 11, smallCount: 10, smallAdded: 200 * MB, present: 1, fromAt: now - 7200000, toAt: now - 600000, smallFromAt: now - 1800000, smallToAt: now - 600000 },
        { path: drive + '\\Users\\qsrgu\\AppData\\Local\\Temp\\Chrome', name: 'Chrome', kind: 'folder', dateCategory: 'uncertain', added: 450 * MB, count: 30, smallCount: 30, smallAdded: 450 * MB, present: 1, fromAt: now - 86400000, toAt: now - 1800000, smallFromAt: now - 86400000, smallToAt: now - 1800000 },
        { path: drive + '\\Users\\qsrgu\\Downloads\\ubuntu-24.04.iso', name: 'ubuntu-24.04.iso', kind: 'file', added: 1000 * MB, count: 1, present: 1, fromAt: now - 1800000, toAt: now - 600000 }
      ]
      window.trashVoidAPI = {
        listDrives: async () => [{ letter: 'C:', label: '系统盘' }, { letter: 'D:', label: '本地磁盘' }], loadScanCache: async () => null,
        aiSettings: async () => ({ enabled: false }),
        diskMonitorReport: async input => {
          state.queries = state.queries || []; state.queries.push(input)
          const rows = groups(input.drive).filter(row => row.added >= 200 * MB)
          return { drive: input.drive, scopeRoot: input.scopeRoot, recorded: true, baseline: false, phase: 'idle', at: now, fromAt: now - 3600000,
            filterFromAt: new Date(new Date(now).setHours(0, 0, 0, 0)).getTime(), filterToAt: now,
            groups: rows, totalGroups: rows.length, livePendingGroups: 0, knownAdded: 1700 * MB, uncertainAdded: 450 * MB, added: 2150 * MB, removed: 100 * MB, usedDelta: 2050 * MB, minimumMb: 200 }
        },
        diskMonitorDetails: async input => ({ at: now, items: [{ name: '安装包_2026.zip', path: input.groupPath + '\\安装包_2026.zip', beforeBytes: 0, afterBytes: 300 * MB, added: 300 * MB, present: 1, fromAt: now - 7200000, toAt: now - 3600000 }], total: 1 }),
        diskMonitorConfigure: async input => ({ minimumMb: input.minimumMb }),
        diskMonitorCheck: async () => ({ phase: 'idle' }), cancelDiskMonitor: async () => ({ stopped: true }),
        onDiskMonitorChanged: callback => { callbacks.add(callback); return () => callbacks.delete(callback) },
        showItemInFolder: async () => true
      }
    })
    await page.goto('http://127.0.0.1:' + server.httpServer.address().port)
    await page.locator('.workspace-subnav').getByRole('button', { name: '磁盘监管', exact: true }).click()
    await page.waitForFunction(() => document.querySelectorAll('.monitor-group').length === 3)
    await page.waitForTimeout(400)
    const wide = path.join(outDir, 'disk-monitor-1180x900.png')
    await page.screenshot({ path: wide })
    await page.setViewportSize({ width: 390, height: 844 })
    await page.waitForTimeout(400)
    const narrow = path.join(outDir, 'disk-monitor-390x844.png')
    await page.screenshot({ path: narrow })
    const metrics = await page.evaluate(() => ({ overflow: document.documentElement.scrollWidth > innerWidth + 2, hint: document.querySelector('.monitor-hint')?.textContent, detailsOpen: document.querySelector('.monitor-more')?.open }))
    console.log(JSON.stringify({ passed: !metrics.overflow && metrics.hint === '比较两次检查，找出这段时间多占空间的文件。' && metrics.detailsOpen === false, wide, narrow, metrics }, null, 2))
  } finally { await browser.close(); await server.close(); await fs.rm(cache, { recursive: true, force: true }) }
}
run().catch(error => { console.error(error); process.exitCode = 1 })
