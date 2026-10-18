const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const path = require('node:path')
const os = require('node:os')
const { createServer } = require('vite')
const { fileAction } = require('./fixtures/file-menu.cjs')
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'C:/Users/qsrgu/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright')

async function run() {
  const output = await fs.mkdtemp(path.join(os.tmpdir(), 'tv-unified-ui-'))
  const server = await createServer({ cacheDir: path.join(output, 'vite-cache'), server: { host: '127.0.0.1', port: 0, watch: null } })
  await server.listen()
  const browser = await chromium.launch({ channel: 'msedge', headless: true })
  let page
  const errors = []
  try {
    page = await browser.newPage({ viewport: { width: 1180, height: 850 } })
    page.setDefaultTimeout(12000)
    page.on('pageerror', e => errors.push(e.message))
    await page.addInitScript(() => {
      localStorage.setItem('trashvoid-onboarding-v1', 'done')
      const state = window.unifiedFixture = { requests: [], daily: 0, cleared: 0, pageReads: [], busy: true, skips: [], retries: [], cleanCalls: [] }
      const row = i => ({ id: String(i), name: `marker-${i}.tmp`, path: `C:\\Fixture\\marker-${i}.tmp`, bytes: 2048, kind: 'file', canDelete: false, plainSummary: '虚拟临时样本。' })
      const listeners = new Set()
      let cleared, filesChanged
      state.emitProgress = value => { for (const callback of listeners) callback(value) }
      const cleanupFiles = Array.from({ length: 86 }, (_, i) => ({ ...row(i + 1), bucket: i < 85 ? '0:safe' : '1:caution' }))
      const selected = (item, choice) => (!choice || choice.groups.includes(item.bucket) || choice.included.includes(item.id)) && !choice?.excluded.includes(item.id)
      const summary = choice => {
        const groups = [{ key: '0:safe', risk: 'safe', label: '隔离临时缓存' }, { key: '1:caution', risk: 'caution', label: '隔离旧故障记录' }].map(group => {
          const all = cleanupFiles.filter(item => item.bucket === group.key), chosen = all.filter(item => choice ? selected(item, choice) : group.risk === 'safe')
          return { ...group, count: all.length, bytes: all.length * 2048, selectedCount: chosen.length, selectedBytes: chosen.length * 2048 }
        })
        return { groups, total: groups.reduce((n, group) => n + group.selectedCount, 0), bytes: groups.reduce((n, group) => n + group.selectedBytes, 0), cautionCount: groups[1].selectedCount }
      }
      window.trashVoidAPI = {
        listDrives: async () => [{ letter: 'C:', totalGb: 100, usedGb: 50 }], aiSettings: async () => ({ enabled: false }), cancelSearch: async () => {},
        getApplicationInventory: async () => ({ items: [], phase: 'complete', warnings: [] }),
        onUnifiedScanProgress: callback => { listeners.add(callback); return () => listeners.delete(callback) },
        skipUnifiedPermissions: async (drive, generation) => { state.skips.push({ drive, generation }) },
        retryUnifiedPermissions: async (drive, generation) => { state.retries.push({ drive, generation }); throw Error('模拟取消管理员授权，可读范围结果仍保留。') },
        onScanRecordsCleared: callback => { cleared = callback; return () => {} },
        onFilesChanged: callback => { filesChanged = callback; return () => {} },
        onCleanupProgress: () => () => {},
        unifiedScan: async (drive, refresh) => {
          state.requests.push({ drive, refresh })
          await new Promise(resolve => { state.complete = () => {
            state.busy = false
            const result = { root: drive + '\\', files: 63, unreadable: 0, partial: false, generation: 'fixture-generation' }
            state.emitProgress({ ...result, state: 'complete' }); resolve(result)
          } })
          return { root: drive + '\\', files: 63, unreadable: 0, partial: false, generation: 'fixture-generation' }
        },
        scanDrive: async drive => { state.daily++; return { drive: { letter: drive, totalGb: 100, usedGb: 50 }, cleanupGroups: [{ key: 'safe', items: [], totalItems: 85, totalBytes: 174080 }], indexedCleanup: { token: 'indexed-token', summary: summary(null) }, categories: [], partial: false, scanToken: 'fixture-cleanup' } },
        indexedCleanupSummary: async (_token, choice) => summary(choice),
        indexedCleanupPage: async (_token, group, offset, choice, selectedOnly) => {
          const items = cleanupFiles.filter(item => item.bucket === group && (!selectedOnly || selected(item, choice)))
          return { total: items.length, items: items.slice(offset, offset + 40).map(item => ({ ...item, selected: selected(item, choice) })) }
        },
        cleanupIndexed: async (token, choice, caution) => {
          state.cleanCalls.push({ token, choice, caution }); filesChanged?.()
          await new Promise(resolve => setTimeout(resolve, 30))
          const value = summary(choice)
          return { count: value.total, bytes: value.bytes, failed: 0, results: cleanupFiles.slice(0, 50).map(item => ({ ...item, status: 'trashed', count: 1 })), resultsToken: 'results-token', totalResults: value.total }
        },
        cleanupResultsPage: async (_token, offset) => ({ total: 86, items: cleanupFiles.slice(offset, offset + 50).map(item => ({ ...item, status: 'trashed', count: 1 })) }),
        scanRecordInfo: async () => ({ bytes: state.cleared ? 0 : 1048576, busy: state.busy }),
        clearScanRecords: async () => { state.cleared++; cleared?.(); return { cleared: true } },
        findLargeFiles: async () => ({ token: 'large-token', paged: true, total: 63, scannedFiles: 63, items: Array.from({ length: 50 }, (_, i) => row(i)) }),
        largeFilesPage: async (_token, offset) => { state.pageReads.push(offset); return { total: 63, items: Array.from({ length: 13 }, (_, i) => row(i + offset)) } },
        searchLocal: async () => ({ paged: true, total: 101, checked: 101, sessionToken: 'search-token', items: Array.from({ length: 50 }, (_, i) => row(i)) }),
        searchPage: async (_token, offset) => ({ total: 101, items: Array.from({ length: Math.min(50, 101 - offset) }, (_, i) => row(i + offset)) })
      }
    })
    await page.goto(`http://127.0.0.1:${server.httpServer.address().port}`)
    await page.getByRole('status', { name: '统一扫描进度' }).getByText(/正在完整扫描|正在更新扫描记录/).waitFor()
    assert.deepEqual(await page.evaluate(() => window.unifiedFixture.requests), [{ drive: 'C:', refresh: true }])
    await page.getByRole('button', { name: '设置', exact: true }).click()
    await page.getByRole('region', { name: '扫描记录', exact: true }).waitFor()
    assert.equal(await page.getByRole('button', { name: '清除扫描记录', exact: true }).isDisabled(), true)
    await page.evaluate(() => window.unifiedFixture.complete())
    await page.getByText('C: 完整扫描已完成，共 63 个文件', { exact: true }).waitFor()
    await page.screenshot({ path: path.join(output, 'scan-settings.png') })
    await page.getByRole('button', { name: '清除扫描记录', exact: true }).waitFor()
    assert.equal(await page.evaluate(() => window.unifiedFixture.daily), 0, 'settings does not automatically start cleanup analysis')
    await page.getByRole('button', { name: '大文件', exact: true }).click()
    await page.getByText('marker-0.tmp', { exact: true }).waitFor()
    assert.equal(await page.locator('.large-file-entry').count(), 50)
    await page.locator('.el-pagination .btn-next').click()
    await page.getByText('marker-62.tmp', { exact: true }).waitFor()
    await page.screenshot({ path: path.join(output, 'large-page-2.png') })
    assert.deepEqual(await page.evaluate(() => window.unifiedFixture.pageReads), [50])
    await page.getByRole('button', { name: '搜索', exact: true }).first().click()
    await page.getByPlaceholder(/搜索文件|名称|路径/).first().fill('marker')
    await page.getByRole('button', { name: '搜索', exact: true }).last().click()
    await page.getByText(/搜索完成：找到 101 项/).waitFor()
    const pager = page.getByRole('navigation', { name: '搜索结果分页' })
    await pager.locator('.btn-next').click(); await pager.locator('.btn-next').click()
    await page.getByText('marker-100.tmp', { exact: true }).waitFor()
    assert.equal(await page.evaluate(() => window.unifiedFixture.requests.length), 1, 'feature changes and pages reuse the scan')
    const permission = page.getByRole('dialog', { name: '补扫需要权限的位置', exact: true })
    const partial = { root: 'C:\\', state: 'partial', files: 63, unreadable: 2, permissions: 2, partial: true, generation: 'permission-1' }
    await page.evaluate(value => window.unifiedFixture.emitProgress(value), partial)
    await permission.getByRole('button', { name: '跳过本次', exact: true }).click()
    await permission.waitFor({ state: 'hidden' })
    await page.waitForFunction(() => window.unifiedFixture.skips.length === 1)
    await page.evaluate(value => window.unifiedFixture.emitProgress(value), partial)
    assert.equal(await permission.isVisible(), false, 'no repeated prompt in the same generation')
    await page.evaluate(value => window.unifiedFixture.emitProgress(value), { ...partial, generation: 'permission-2' })
    await permission.getByRole('button', { name: '申请权限并补扫', exact: true }).click()
    await page.getByRole('alert').filter({ hasText: '模拟取消管理员授权' }).waitFor()
    assert.deepEqual(await page.evaluate(() => window.unifiedFixture.retries), [{ drive: 'C:', generation: 'permission-2' }])
    await page.getByRole('button', { name: '日常清理', exact: true }).click()
    await page.waitForFunction(() => window.unifiedFixture.daily === 1)
    await page.getByRole('button', { name: '查看与选择清理内容', exact: true }).click()
    await page.getByRole('heading', { name: '清理清单', exact: true }).waitFor()
    await page.getByRole('button', { name: /隔离临时缓存/ }).click()
    const bucket = page.locator('.cleanup-plan-bucket').first()
    await bucket.getByText('marker-1.tmp', { exact: true }).waitFor()
    await bucket.locator('.btn-next').click(); await bucket.locator('.btn-next').click()
    await bucket.getByText('marker-85.tmp', { exact: true }).waitFor()
    await fileAction(page, bucket.locator('.cleanup-item').last(), '本次保留')
    await page.getByText('将处理 84 个文件 · 168.0 KB', { exact: true }).waitFor()
    await page.getByRole('button', { name: '调整项目', exact: true }).click()
    const adjust = page.getByRole('dialog', { name: '调整本次清理', exact: true })
    await adjust.locator('.choice-bucket').nth(1).locator('.el-checkbox').click()
    await adjust.locator('.choice-bucket').first().locator('.el-checkbox').click()
    await adjust.locator('.choice-bucket').first().locator('.el-checkbox').click()
    await adjust.getByRole('button', { name: '完成调整', exact: true }).click()
    await adjust.waitFor({ state: 'hidden' })
    await page.getByText('将处理 86 个文件 · 172.0 KB', { exact: true }).waitFor()
    await page.screenshot({ path: path.join(output, 'cleanup-indexed.png') })
    await page.getByRole('button', { name: '确认清理', exact: true }).click()
    const caution = page.getByRole('dialog', { name: '确认清理需确认项目', exact: true })
    await caution.getByRole('button', { name: '返回检查', exact: true }).click()
    assert.equal(await page.evaluate(() => window.unifiedFixture.cleanCalls.length), 0)
    await page.getByRole('button', { name: '确认清理', exact: true }).click()
    await caution.getByRole('button', { name: '确认放入回收站', exact: true }).click()
    await page.getByText('86 个项目，可到系统回收站查看；项目仍在时可由 Windows 恢复。', { exact: true }).waitFor()
    assert.equal(await page.evaluate(() => window.unifiedFixture.cleanCalls[0].caution), true)
    await page.locator('.result-page .btn-next').click()
    await page.locator('.result-details').getByText('marker-86.tmp', { exact: true }).waitFor()
    await page.getByRole('button', { name: '回到首页', exact: true }).click()
    await page.getByRole('button', { name: '设置', exact: true }).click()
    await page.getByRole('button', { name: '清除扫描记录', exact: true }).click()
    await page.getByRole('dialog', { name: '清除扫描记录', exact: true }).getByRole('button', { name: '取消', exact: true }).click()
    assert.equal(await page.evaluate(() => window.unifiedFixture.cleared), 0)
    await page.getByRole('button', { name: '清除扫描记录', exact: true }).click()
    await page.getByRole('dialog', { name: '清除扫描记录', exact: true }).getByRole('button', { name: '清除记录', exact: true }).click()
    await page.getByText('扫描记录已清除，下次将重新完整扫描。', { exact: true }).waitFor()
    assert.equal(await page.evaluate(() => window.unifiedFixture.cleared), 1)
    assert.equal(await page.evaluate(() => window.unifiedFixture.requests.length), 1)
    for (const width of [1180, 680, 390]) {
      await page.setViewportSize({ width, height: 850 })
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 2))
    }
    assert.deepEqual(errors, [])
    console.log(JSON.stringify({ passed: true, output, checks: ['automatic shared scan', 'navigation stays usable', 'analysis on demand', 'large and search server pages', 'permission choice once per generation and failed elevation feedback', 'record clear confirmation and no immediate rebuild', '390px layout'] }))
  } catch (error) {
    console.error(JSON.stringify({ errors, text: await page?.locator('body').innerText().then(value => value.slice(0, 1600)), output }))
    if (page) await page.screenshot({ path: path.join(output, 'failure.png'), fullPage: false })
    throw error
  } finally { await browser.close(); await server.close() }
}
run().catch(error => { console.error(error); process.exitCode = 1 })
