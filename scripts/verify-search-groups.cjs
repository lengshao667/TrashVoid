const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { createServer } = require('vite')
const { fileAction } = require('./fixtures/file-menu.cjs')
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'C:/Users/qsrgu/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright')

async function run() {
  const output = await fs.mkdtemp(path.join(os.tmpdir(), 'trashvoid-search-groups-'))
  const server = await createServer({ cacheDir: path.join(output, 'vite-cache'), server: { host: '127.0.0.1', port: 0, watch: null }, plugins: [{
    name: 'search-group-fixture', configureServer(server) {
      server.middlewares.use('/__search-groups', async (req, res) => {
        const html = '<html><head><meta charset="utf-8"></head><body><div id="fixture"></div><script type="module">import {createApp} from "vue";import ElementPlus from "element-plus";import "element-plus/dist/index.css";import "/src/styles.css";import SearchView from "/src/views/SearchView.vue";createApp(SearchView,{drives:[]}).use(ElementPlus).mount("#fixture");</script></body></html>'
        res.setHeader('Content-Type', 'text/html; charset=utf-8')
        res.end(await server.transformIndexHtml('/__search-groups', html))
      })
    }
  }] })
  await server.listen()
  const browser = await chromium.launch({ channel: 'msedge', headless: true })
  try {
    const page = await browser.newPage({ viewport: { width: 1180, height: 900 } })
    page.setDefaultTimeout(12000)
    page.setDefaultNavigationTimeout(45000)
    const errors = []; page.on('pageerror', error => errors.push(error.message))
    await page.addInitScript(() => {
      const file = (id, path, bytes = 10) => ({ id, path, bytes, kind: 'file', name: path.split('\\').at(-1), canDelete: true, plainSummary: '用于保存用户资料，请确认不再需要后处理。' })
      const items = [
        { id: 'editor', kind: 'software', name: 'Editor', location: 'D:\\Apps\\Editor', path: 'D:\\Apps\\Editor\\editor.exe', bytes: 1024 ** 3, purposeSummary: '编辑文档与项目文件。' },
        file('nested', 'D:\\Apps\\Editor\\data\\report.txt', 10), file('direct', 'D:\\Apps\\Editor\\report.txt', 20),
        file('download', 'D:\\Downloads\\Editor\\Editor.exe', 5000), file('other', 'C:\\Other\\report.txt', 25),
        ...Array.from({ length: 55 }, (_, i) => file('batch-' + i, 'D:\\Batch\\file-' + i + '.bin', 100)),
        ...Array.from({ length: 21 }, (_, i) => file('folder-' + i, 'D:\\Folder-' + i + '\\sample.txt', 1))
      ]
      const codexItems = [
        file('plugin', 'C:\\Users\\Tester\\.codex\\plugins\\.plugin-appserver\\codex.exe', 309.6 * 1024 ** 2),
        file('sandbox', 'C:\\Users\\Tester\\.codex\\.sandbox-bin\\codex.exe', 292.9 * 1024 ** 2),
        file('backup', 'D:\\Backup\\.codex\\tools\\codex.exe', 10 * 1024 ** 2),
        file('filename', 'D:\\Downloads\\codex.exe', 5 * 1024 ** 2)
      ]
      const javaItems = [{ id: 'java', kind: 'software', name: 'Java 8 Update 401 (64-bit)',
        location: 'C:\\Program Files\\Java', path: 'C:\\Program Files\\Java\\jre-1.8',
        bytes: 203.8 * 1024 ** 2, purposeLabel: 'Java 运行环境', purposeSummary: '为 Java 程序提供运行所需的环境。' }]
      let progress
      window.searchGroupFixture = { deleted: [], located: [] }
      window.trashVoidAPI = {
        onSearchProgress: callback => { progress = callback; return () => {} }, cancelSearch: async () => {},
        searchLocal: async query => {
          const name = query.trim().toLowerCase()
          const selected = name === 'codex' ? codexItems : name === 'java' ? javaItems : items
          progress?.({ phase: '搜索中', checked: 1, found: 1, items: [selected[0]] })
          return { items: selected, checked: name === 'java' ? 296928 : 80, searchedRoots: ['C:\\', 'D:\\'],
            ...(name === 'java' ? { partial: true, unreadable: 99, filteredBySize: 844, skippedDirectories: 865 } : {}) }
        },
        trashSearch: async id => { window.searchGroupFixture.deleted.push(id); return true },
        showItemInFolder: async target => { window.searchGroupFixture.located.push(target) },
        aiSettings: async () => ({ enabled: false })
      }
    })
    await page.goto('http://127.0.0.1:' + server.httpServer.address().port + '/__search-groups')
    assert.equal(await page.locator('.file-inspector').count(), 0, 'the search page no longer embeds the file inspector')
    const searchTitle = await page.locator('.search-page .workspace-heading h1').boundingBox()
    const searchForm = await page.locator('.search-page form').boundingBox()
    assert.ok(Math.abs(searchForm.x - searchTitle.x) < 4, 'the search area aligns with the page title on the left')
    assert.ok(searchForm.y - (searchTitle.y + searchTitle.height) <= 60, `the search area stays near the title and one-line helper (gap ${Math.round(searchForm.y - searchTitle.y - searchTitle.height)}px)`)
    await page.getByRole('button', { name: '不限大小', exact: true }).click()
    await page.getByRole('button', { name: '搜索', exact: true }).click()
    const appGroup = page.locator('.search-folder-group').filter({ has: page.getByText('D:\\Apps\\Editor', { exact: true }) })
    await appGroup.locator('.search-result').first().waitFor()
    assert.equal(await appGroup.locator('.search-result').count(), 3)
    assert.equal(await appGroup.locator('.data-title').filter({ hasText: /^report.txt$/ }).count(), 2)
    assert.match(await appGroup.locator('.folder-counts').innerText(), /1 个应用.*2 个匹配文件[\s\S]*30 B/)
    await appGroup.locator('.search-folder-heading').click()
    assert.equal(await appGroup.locator('.search-result').count(), 0)
    await appGroup.locator('.search-folder-heading').click()
    await page.screenshot({ path: path.join(output, 'grouped-search-1180.png'), fullPage: false })
    const selected = appGroup.locator('.search-result').filter({ has: page.getByText('D:\\Apps\\Editor\\data\\report.txt', { exact: true }) })
    await fileAction(page, selected, '删除（移入回收站）')
    await page.getByRole('dialog').getByRole('button', { name: '移入回收站', exact: true }).click()
    await selected.waitFor({ state: 'detached' })
    assert.deepEqual(await page.evaluate(() => window.searchGroupFixture.deleted), ['nested'])
    assert.equal(await appGroup.locator('.data-title').filter({ hasText: /^report.txt$/ }).count(), 1)
    const batch = page.locator('.search-folder-group').filter({ has: page.getByText('D:\\Batch', { exact: true }) })
    await batch.locator('.search-folder-heading').click()
    assert.equal(await batch.locator('.search-result').count(), 50)
    await batch.getByRole('button', { name: /展开更多/ }).click()
    assert.equal(await batch.locator('.search-result').count(), 55)
    await batch.locator('.search-folder-heading').click()
    assert.equal(await page.locator('.search-folder-group').count(), 20)
    await page.locator('.el-pagination .btn-next').click()
    assert.equal(await page.locator('.search-folder-group').count(), 5)
    await page.locator('.el-pagination .btn-prev').click()
    await page.setViewportSize({ width: 680, height: 900 })
    await page.screenshot({ path: path.join(output, 'grouped-search-680.png'), fullPage: false })
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 2))
    await page.setViewportSize({ width: 1180, height: 900 })
    await page.getByRole('textbox', { name: '搜索名称或路径' }).fill('codex')
    await page.getByRole('button', { name: '搜索', exact: true }).click()
    const codexGroup = page.locator('.search-folder-group').filter({ has: page.getByText('C:\\Users\\Tester\\.codex', { exact: true }) })
    await codexGroup.locator('.search-result').first().waitFor()
    assert.equal(await page.locator('.search-folder-group').count(), 3)
    assert.equal(await codexGroup.locator('.folder-title strong').innerText(), '.codex')
    assert.equal(await codexGroup.locator('.search-result').count(), 2)
    assert.equal(await page.locator('.folder-title strong').filter({ hasText: /^\.plugin-appserver$|^\.sandbox-bin$/ }).count(), 0)
    await page.screenshot({ path: path.join(output, 'codex-ancestor-group.png'), fullPage: false })
    await codexGroup.locator('.search-folder-heading').click()
    assert.equal(await codexGroup.locator('.search-result').count(), 0)
    await page.getByRole('textbox', { name: '搜索名称或路径' }).fill('another query')
    assert.equal(await page.locator('.search-folder-group').count(), 3)
    assert.equal(await codexGroup.locator('.folder-title strong').innerText(), '.codex')
    await page.getByRole('textbox', { name: '搜索名称或路径' }).fill('java')
    await page.getByRole('button', { name: '搜索', exact: true }).click()
    assert.equal(await page.locator('.search-details').count(),0)
    const notice=page.locator('.search-notice')
    await notice.waitFor()
    assert.match(await notice.innerText(),/部分|未完成/)
    assert.match(await notice.innerText(),/99 个位置无法读取/)
    assert.doesNotMatch(await notice.innerText(),/秒|结果上限/)
    assert.equal((await notice.innerText()).match(/99/g)?.length,1)
    assert.match(await page.locator('.search-filtered-count').innerText(),/844/)
    assert.match(await notice.innerText(),/865/)
    await page.screenshot({path:path.join(output,'compact-search-information.png'),fullPage:false})
    await page.setViewportSize({ width: 680, height: 900 })
    assert.ok((await page.locator('.search-information').boundingBox()).height <= 100)
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 2))
    await page.screenshot({ path: path.join(output, 'compact-search-information-680.png'), fullPage: false })
    assert.deepEqual(errors, [])
    console.log(JSON.stringify({ checks: ['same-name paths', 'app totals', 'folding', 'delete identity', 'show more', 'group pagination', 'narrow layout', 'matching ancestor', 'submitted query stays stable', 'compact information row', 'inline partial-result warnings without a details panel'], output }))
  } finally { await browser.close(); await server.close() }
}
run().catch(error => { console.error(error); process.exitCode = 1 })
