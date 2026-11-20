const { revealWorkspaceTools } = require('./fixtures/workspace-nav.cjs')
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const path = require('node:path')
const os = require('node:os')
const { createServer } = require('vite')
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
    page.setDefaultNavigationTimeout(45000)
    page.on('pageerror', e => errors.push(e.message))
    await page.addInitScript(() => {
      localStorage.setItem('trashvoid-onboarding-v1', 'done')
      const state = window.unifiedFixture = { requests: [], scoped: [], daily: 0, cleared: 0, inventoryCalls: 0, pageReads: [], busy: false, skips: [], retries: [], cleanCalls: [], exits: 0, deferLarge: true }
      const row = i => ({ id: String(i), name: `marker-${i}.tmp`, path: `C:\\Fixture\\marker-${i}.tmp`, bytes: 2048, kind: 'file', canDelete: false, plainSummary: '虚拟临时样本。' })
      const listeners = new Set()
      let cleared
      const fileListeners = new Set(), filesChanged = () => { for (const callback of fileListeners) callback() }
      state.emitProgress = value => { state.generation = value.generation; for (const callback of listeners) callback(value) }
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
        listDrives: async () => {
          if (localStorage.getItem('fixture-drive-error')) throw Error('无法读取磁盘信息，请重试。')
          return [{ letter: 'C:', totalGb: 100, usedGb: 50 }, { letter: 'D:', totalGb: 100, usedGb: 50 }]
        }, aiSettings: async () => ({ enabled: false }), cancelSearch: async () => {},
        openStorageSettings: async () => { state.storageSettings = (state.storageSettings || 0) + 1; return { opened: true } },
        getApplicationInventory: async () => { state.inventoryCalls++; return { items: [], phase: 'complete', warnings: [] } },
        listCleanupExclusions: async () => state.exclusions || [],
        removeCleanupExclusion: async target => {
          state.removedExclusions ||= []
          state.removedExclusions.push(target)
          state.exclusions = (state.exclusions || []).filter(row => typeof target === 'string' ? row.path !== target : row.groupId !== target.groupId)
          return state.exclusions
        },
        ignoreCleanupSelection: async (token, selection) => { window.unifiedFixture.ignoredBatches = (window.unifiedFixture.ignoredBatches || []).concat([{ token, selection }]); return { items: [], ignored: (selection.included || []).map(id => ({ id: String(id), path: 'C:/Fixture/' + id })) } },
        onUnifiedScanProgress: callback => { listeners.add(callback); return () => listeners.delete(callback) },
        cancelUnifiedScan: async () => state.stop?.(), exitAfterScan: async () => { state.exits++ },
        skipUnifiedPermissions: async (drive, generation) => { state.skips.push({ drive, generation }) },
        unifiedPermissionPlan: async (drive, generation) => { state.lastPermissionPlan = generation; return { generation, scopeToken: 'a'.repeat(64), targets: ['C:\\Windows\\Temp', 'C:\\Fixture\\' + 'long-name-'.repeat(18)] } },
        retryUnifiedPermissions: async (drive, generation, scopeToken) => { if (state.generation !== generation) throw Error('当前扫描已变化，请重新查看位置。'); state.retries.push({ drive, generation, scopeToken }); throw Error('模拟取消管理员授权，可读范围结果仍保留。') },
        onScanRecordsCleared: callback => { cleared = callback; return () => {} },
        onFilesChanged: callback => { fileListeners.add(callback); return () => fileListeners.delete(callback) },
        cancelAdvancedScan: async () => state.stop?.(),
        cancelScopedTask: async () => { state.stop?.(); return { stopped: true } },
        selectScanScope: async () => 'C:\\Fixture',
        scopedPermissionPlan: async () => { throw Error('已移除的侧栏不应请求补扫授权') },
        retryScopedPermissions: async input => { state.retries.push(input); throw Error('已移除的侧栏不应启动补扫') },
        onCleanupProgress: callback => { state.cleanupProgress = callback; state.cleanupSubscribed = (state.cleanupSubscribed || 0) + 1; return () => { state.cleanupUnsubscribed = (state.cleanupUnsubscribed || 0) + 1 } },
        unifiedScan: async (drive, refresh) => {
          state.requests.push({ drive, refresh })
          await new Promise((resolve, reject) => { state.stop = () => { state.emitProgress({ root: drive + '\\', state: 'stopped', message: '本次扫描已停止。' }); reject(Error('本次扫描已停止。')) }; state.complete = () => {
            state.busy = false
            const result = { root: drive + '\\', files: 63, unreadable: 0, partial: false, generation: 'fixture-generation' }
            state.emitProgress({ ...result, state: 'complete' }); resolve(result)
          } })
          return { root: drive + '\\', files: 63, unreadable: 0, partial: false, generation: 'fixture-generation' }
        },
        scanDrive: async drive => { state.daily++; return { drive: { letter: drive, totalGb: 100, usedGb: 50 }, cleanupGroups: [{ key: 'safe', items: [], totalItems: 85, totalBytes: 174080 }],
          cleanupScanStats: [
            { ruleLabel: '隔离临时缓存', ruleResult: '这些文件只是本机缓存，删了下次打开会重新生成。' },
            { ruleLabel: '隔离旧故障记录', ruleResult: '这些是上次异常留下的记录，删了不影响使用，但也没法再用来排查。' }
          ],
          indexedCleanup: { token: 'indexed-token', summary: summary(null) }, categories: [], partial: false, scanToken: 'fixture-cleanup' } },
        indexedCleanupSummary: async (_token, choice) => summary(choice),
        indexedCleanupPage: async (_token, group, offset, choice, selectedOnly) => {
          const items = cleanupFiles.filter(item => item.bucket === group && (!selectedOnly || selected(item, choice)))
          return { total: items.length, items: items.slice(offset, offset + 40).map(item => ({ ...item, selected: selected(item, choice) })) }
        },
        cleanupIndexed: async (token, choice, caution, deleteMode) => {
          state.cleanCalls.push({ token, choice, caution, deleteMode }); filesChanged?.()
          state.cleanupProgress?.({ completed: 1, total: 86, name: 'cache-fixture.tmp' })
          await new Promise(resolve => { state.finishIndexed = resolve })
          const value = summary(choice)
          return { count: value.total, bytes: value.bytes, failed: 0, skipped: [{ path: 'C:\\Locked\\admin-only.tmp', reason: '当前账户没有足够的权限，已跳过。' }], results: cleanupFiles.slice(0, 50).map(item => ({ ...item, status: 'trashed', count: 1 })), resultsToken: 'results-token', totalResults: value.total }
        },
        cleanupResultsPage: async (_token, offset) => ({ total: 86, items: cleanupFiles.slice(offset, offset + 50).map(item => ({ ...item, status: 'trashed', count: 1 })) }),
        scanRecordInfo: async () => ({ bytes: state.cleared ? 0 : 1048576, busy: state.busy }),
        clearScanRecords: async () => { state.cleared++; cleared?.(); return { cleared: true } },
        findLargeFiles: async (_drive, options) => {
          // The scope picker is gone: a scan always covers the selected drive's root.
          if (options?.root !== 'C:\\') throw Error('本次范围未明确')
          state.scoped.push({ kind: 'large', root: options.root }); state.busy = true
          const progress = { scopeManaged: true, label: '大文件', root: options.root, scopes: [options.root], taskId: '11111111-1111-4111-8111-111111111111', recordId: 'b'.repeat(24), generation: 'large-fixture', files: 0 }
          state.emitProgress({ ...progress, state: 'scanning' })
          if (state.deferLarge) await new Promise((_resolve, reject) => { state.stop = () => { state.busy = false; state.emitProgress({ ...progress, state: 'stopped', message: '本次检查已停止。' }); state.stop = null; reject(Error('本次检查已停止。')) } })
          state.busy = false; state.emitProgress({ ...progress, state: 'finished', files: 63 })
          return { token: 'large-token', paged: true, total: 63, scannedFiles: 63, items: Array.from({ length: 50 }, (_, i) => row(i)) }
        },
        largeFilesPage: async (_token, offset) => { state.pageReads.push(offset); return { total: 63, items: Array.from({ length: 13 }, (_, i) => row(i + offset)) } },
        searchLocal: async (_query, _drive, options) => {
          if (options?.root !== 'C:\\') throw Error('本次范围未明确')
          state.scoped.push({ kind: 'search', root: options.root, usedPermissionData: !!state.repaired })
          state.searchTotal = state.repaired ? 102 : 101; state.repaired = false
          return { paged: true, total: state.searchTotal, checked: state.searchTotal, sessionToken: 'search-token', items: Array.from({ length: 50 }, (_, i) => row(i)) }
        },
        searchPage: async (_token, offset) => ({ total: state.searchTotal, items: Array.from({ length: Math.min(50, state.searchTotal - offset) }, (_, i) => row(i + offset)) })
      }
    })
    await page.goto(`http://127.0.0.1:${server.httpServer.address().port}`)
    const syncStatus = page.getByRole('status', { name: '范围扫描任务状态', exact: true })
    assert.deepEqual(await page.evaluate(() => window.unifiedFixture.requests), [])
    assert.equal(await syncStatus.count(), 0, 'idle startup has no scanner or progress')
    assert.equal(await page.getByRole('dialog').count(), 0)
    assert.equal(await page.evaluate(() => window.unifiedFixture.inventoryCalls), 0, 'home must not fetch an unused application list')
    await page.locator('.workspace-subnav').getByRole('button', { name: '应用', exact: true }).click()
    await page.getByRole('heading', { name: '应用管理', exact: true }).waitFor()
    await page.waitForFunction(() => window.unifiedFixture.inventoryCalls === 1)
    await page.locator('.workspace-subnav').getByRole('button', { name: '日常清理', exact: true }).click()
    await page.locator('.workspace-drive select').selectOption('D:')
    await page.locator('.workspace-drive select').selectOption('C:')
    assert.equal(await page.evaluate(() => window.unifiedFixture.scoped.length), 0, 'switching disks cannot start a task')
    await page.locator('.workspace-subnav').getByRole('button', { name: '空间', exact: true }).click()
    await page.getByRole('button', { name: '大文件', exact: true }).click()
    assert.equal(await page.evaluate(() => window.unifiedFixture.scoped.length), 0)
    // Without a scope picker the whole drive is the ready scope, so the button is
    // enabled immediately while nothing has been scanned yet.
    assert.equal(await page.getByRole('button', { name: '开始扫描', exact: true }).isDisabled(), false, '整盘范围默认就绪')
    await page.getByRole('button', { name: '开始扫描', exact: true }).click()
    await page.getByRole('button', { name: '停止扫描', exact: true }).waitFor()
    assert.equal(await syncStatus.count(), 0, 'running scan has no sidebar status')
    assert.equal(await page.locator('.workspace-nav').getByRole('button', { name: '设置', exact: true }).isDisabled(), false)
    await page.getByRole('button', { name: '停止扫描', exact: true }).click()
    await page.getByRole('button', { name: '开始扫描', exact: true }).waitFor()
    assert.equal(await page.evaluate(() => window.unifiedFixture.busy), false)
    await revealWorkspaceTools(page)
    await page.locator('.workspace-nav').getByRole('button', { name: '设置', exact: true }).click()
    // Scan records moved into the 其他 page when the settings group was split.
    await page.locator('.feature-card').filter({ hasText: '提醒、记录与小游戏' }).click()
    await page.getByRole('region', { name: '扫描记录', exact: true }).waitFor()
    await revealWorkspaceTools(page)
    await page.locator('.workspace-nav').getByRole('button', { name: '日常清理', exact: true }).click()
    assert.equal(await page.evaluate(() => window.unifiedFixture.daily), 0, 'opening cleanup cannot scan')
    await page.locator('.dashboard-page').getByRole('button', { name: '重新审查', exact: true }).click()
    await page.locator('.daily-row').first().waitFor()
    // Rows are listed directly now; the per-group expand control is gone.
    assert.equal(await page.locator('.daily-expand').count(), 0)
    assert.equal(await page.evaluate(() => window.unifiedFixture.daily), 1)
    await page.evaluate(() => { window.unifiedFixture.deferLarge = false })
    await page.locator('.workspace-subnav').getByRole('button', { name: '空间', exact: true }).click()
    await page.getByRole('button', { name: '大文件', exact: true }).click()
    await page.getByRole('button', { name: '开始扫描', exact: true }).click()
    await page.getByText('marker-0.tmp', { exact: true }).waitFor()
    assert.equal(await page.locator('.large-file-entry').count(), 50)
    await page.locator('.el-pagination .btn-next').click()
    await page.getByText('marker-62.tmp', { exact: true }).waitFor()
    await page.screenshot({ path: path.join(output, 'large-page-2.png') })
    assert.deepEqual(await page.evaluate(() => window.unifiedFixture.pageReads), [50])
    await revealWorkspaceTools(page)
    await page.locator('.workspace-nav').getByRole('button', { name: '搜索', exact: true }).click()
    await page.getByRole('textbox', { name: '搜索名称或路径', exact: true }).fill('marker')
    await page.getByRole('button', { name: '不限大小', exact: true }).click()
    await page.locator('form').getByRole('button', { name: '搜索', exact: true }).click()
    await page.getByText(/搜索完成：找到 101 项/).waitFor()
    const pager = page.getByRole('navigation', { name: '搜索结果分页' })
    await pager.locator('.btn-next').click(); await pager.locator('.btn-next').click()
    await page.getByText('marker-100.tmp', { exact: true }).waitFor()
    const partial = { scopeManaged: true, root: 'C:\\Fixture', scopes: ['C:\\Fixture'], label: '搜索', state: 'finished',
      taskId: '22222222-2222-4222-8222-222222222222', recordId: 'a'.repeat(24), files: 101, unreadable: 2, permissions: 2, partial: true, generation: 'permission-1', excludedRoots: ['C:\\Fixture\\scoped-records'] }
    for (const state of ['waiting', 'scanning', 'finished', 'stopped', 'failed']) {
      await page.evaluate(value => window.unifiedFixture.emitProgress(value), { ...partial, state })
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(resolve)))
      assert.equal(await syncStatus.count(), 0, `${state} cannot restore the removed sidebar status`)
      assert.equal(await page.getByRole('button', { name: '补扫未读位置', exact: true }).count(), 0)
      assert.equal(await page.getByRole('dialog', { name: '补扫所选范围', exact: true }).count(), 0)
    }
    assert.equal(await page.evaluate(() => window.unifiedFixture.retries.length), 0)
    assert.deepEqual(await page.evaluate(() => window.unifiedFixture.requests), [])
    await revealWorkspaceTools(page)
    await page.locator('.workspace-nav').getByRole('button', { name: '日常清理', exact: true }).click()
    assert.equal(await page.locator('.daily-expand').count(), 0, 'rows are listed without a group expander')
    assert.equal(await page.evaluate(() => window.unifiedFixture.daily), 1, 'sidebar events cannot invalidate completed cleanup')
    assert.equal(await page.getByRole('button', { name: '清理清单', exact: true }).count(), 0, 'the cleanup-list entry is gone')
    const firstBar = await page.locator('.daily-bar').innerText()
    assert.match(firstBar, /已选 85 项/, 'safe rows are selected by default on the home page')
    assert.match(firstBar, /共 170\.0 KB/)
    assert.equal(await page.locator('.daily-row').count(), 2, 'safe and caution groups are listed as home rows')
    assert.equal(await page.locator('.daily-group').filter({ has: page.getByRole('heading', { name: '首要清理' }) }).locator('.daily-row').count(), 1)
    assert.equal(await page.locator('.daily-group').filter({ has: page.getByRole('heading', { name: '可选' }) }).locator('.daily-row').count(), 1)
    await page.locator('.daily-group').filter({ has: page.getByRole('heading', { name: '可选' }) }).locator('.daily-check').click()
    const cautionBar = await page.locator('.daily-bar').innerText()
    assert.match(cautionBar, /已选 86 项/)
    assert.match(cautionBar, /共 172\.0 KB/)
    await page.locator('.primary-clean').click()
    let confirm = page.getByRole('dialog', { name: '确认清理', exact: true })
    await confirm.waitFor()
    assert.match(await confirm.innerText(), /将清理 86 项，文件大小共 172\.0 KB/)
    assert.equal(await confirm.getByRole('radio').nth(1).isDisabled(), true, 'caution items cannot be permanently deleted')
    assert.match(await confirm.innerText(), /这些只能放进回收站/)
    await confirm.getByRole('button', { name: '取消', exact: true }).click()
    assert.equal(await page.evaluate(() => window.unifiedFixture.cleanCalls.length), 0, 'cancelling deletes nothing')
    await page.locator('.primary-clean').click()
    confirm = page.getByRole('dialog', { name: '确认清理', exact: true })
    await confirm.getByRole('button', { name: '确认清理', exact: true }).click()
    await page.waitForFunction(() => /正在清理\s*1\s*\/\s*86\s*个文件/.test(document.querySelector('.daily-progress-text')?.textContent || ''))
    assert.ok(await page.locator('.daily-progress-track > i').evaluate(el => el.getBoundingClientRect().width) > 0, 'the home page shows a visible cleanup progress bar')
    assert.equal(await page.locator('.daily-progress-track').getAttribute('aria-valuenow'), '1')
    await page.evaluate(() => window.unifiedFixture.finishIndexed())
    await page.locator('.daily-note').filter({ hasText: '已放入回收站 172.0 KB（86 项）' }).waitFor()
    assert.equal(await page.locator('.daily-progress-track').count(), 0, 'the home progress bar disappears at the end')
    assert.equal(await page.evaluate(() => window.unifiedFixture.cleanupUnsubscribed), 1, 'the cleanup progress listener is removed at the end')
    assert.equal(await page.evaluate(() => window.unifiedFixture.cleanCalls[0].caution), true)
    assert.equal(await page.evaluate(() => window.unifiedFixture.cleanCalls[0].token), 'indexed-token')
    assert.deepEqual(await page.evaluate(() => window.unifiedFixture.cleanCalls[0].choice), { groups: ['0:safe', '1:caution'], included: [], excluded: [] })
    assert.equal(await page.evaluate(() => 'elevation' in window.unifiedFixture.cleanCalls[0]), false, 'the cleanup IPC carries no elevation field')
    assert.equal(await page.evaluate(() => window.unifiedFixture.cleanCalls[0].deleteMode), 'recycle')
    assert.equal(await page.locator('.daily-note').filter({ hasText: '已跳过 1 项' }).count(), 1, 'skipped items are explained on the home page')
    assert.match(await page.locator('.system-cleanup-note').innerText(), /系统组件占用的文件只能由 Windows 自己清理。/)
    await page.locator('.windows-cleanup-action').click()
    assert.equal(await page.evaluate(() => window.unifiedFixture.storageSettings), 1, 'the Windows entry opens the system storage settings')
    assert.equal(await page.locator('.result-page').count(), 0, 'there is no cleanup result page')
    assert.equal(await page.getByRole('button', { name: '回到首页', exact: true }).count(), 0)
    await page.getByRole('button', { name: '设置', exact: true }).click()
    await page.locator('.feature-card').filter({ hasText: '提醒、记录与小游戏' }).click()
    await page.getByRole('button', { name: '整理记录', exact: true }).click()
    await page.getByRole('dialog', { name: '整理记录', exact: true }).getByRole('button', { name: '取消', exact: true }).click()
    assert.equal(await page.evaluate(() => window.unifiedFixture.cleared), 0)
    await page.getByRole('button', { name: '整理记录', exact: true }).click()
    await page.getByRole('dialog', { name: '整理记录', exact: true }).getByRole('button', { name: '开始整理', exact: true }).click()
    await page.getByText(/范围记录已清除.*不会自动重建|没有可以清除的记录；正在使用的部分会保留/).waitFor()
    assert.equal(await page.evaluate(() => window.unifiedFixture.cleared), 1)
    assert.equal(await page.evaluate(() => window.unifiedFixture.requests.length), 0)
    for (const width of [1180, 680, 390]) {
      await page.setViewportSize({ width, height: 850 })
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 2))
      assert.equal(await syncStatus.count(), 0)
    }
    await page.setViewportSize({ width: 1180, height: 850 })
    await revealWorkspaceTools(page)
    await page.locator('.workspace-nav').getByRole('button', { name: '日常清理', exact: true }).click()
    await page.screenshot({ path: path.join(output, 'sidebar-without-scan-status.png') })
    await page.evaluate(() => localStorage.setItem('fixture-drive-error', '1'))
    await page.reload()
    await page.getByRole('alert').filter({ hasText: '无法读取磁盘信息，请重试。' }).waitFor()
    assert.equal(await syncStatus.count(), 0, 'disk-load failure uses a message instead of restoring sidebar status')
    assert.deepEqual(errors, [])
    console.log(JSON.stringify({ passed: true, output, checks: ['no startup, drive-switch or navigation scan', 'explicit scope required', 'sidebar status and permission actions removed in every task state', 'page-local stop clears actual pending task', 'manual daily cleanup', 'large and search server pages', 'home-page cleanup with caution confirmation and the Windows entry', 'record clear never rebuilds', '390px layout'] }))
  } catch (error) {
    console.error(JSON.stringify({ errors, text: await page?.locator('body').innerText().then(value => value.slice(0, 1600)), output }))
    if (page) await page.screenshot({ path: path.join(output, 'failure.png'), fullPage: false })
    throw error
  } finally { await browser.close(); await server.close() }
}
run().catch(error => { console.error(error); process.exitCode = 1 })
