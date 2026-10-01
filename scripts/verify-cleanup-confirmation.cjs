const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { createServer } = require('vite')
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'C:/Users/qsrgu/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright')

async function run() {
  const output = await fs.mkdtemp(path.join(os.tmpdir(), 'trashvoid-cleanup-confirmation-'))
  const server = await createServer({ server: { host: '127.0.0.1', port: 0 }, plugins: [{
    name: 'cleanup-confirmation-fixture', configureServer(server) {
      server.middlewares.use('/__cleanup-confirmation', async (req, res) => {
        const html = '<html><head><meta charset="utf-8"></head><body><div id="fixture"></div><script type="module">import {createApp,h,ref} from "vue";import ElementPlus from "element-plus";import "element-plus/dist/index.css";import "/src/styles.css";import CleanupView from "/src/views/CleanupView.vue";createApp({setup(){const token=ref("cleanup-fixture"),ruleError=ref(null);window.cleanupFixture.replaceToken=value=>token.value=value;window.cleanupFixture.failRules=()=>ruleError.value="fixture-rule-error";return()=>h(CleanupView,{groups:window.cleanupFixture.groups,scanToken:token.value,ruleError:ruleError.value,scanTruncations:[{id:"r",ruleLabel:"浏览器缓存",reason:"file-limit",collected:2,ruleRoot:"C:\\\\Cache"}],onDone:value=>window.cleanupFixture.done.push(value)});}}).use(ElementPlus).mount("#fixture");</script></body></html>'
        res.setHeader('Content-Type', 'text/html; charset=utf-8')
        res.end(await server.transformIndexHtml('/__cleanup-confirmation', html))
      })
    }
  }] })
  await server.listen()
  const browser = await chromium.launch({ channel: 'msedge', headless: true })
  try {
    const page = await browser.newPage({ viewport: { width: 1180, height: 850 } })
    page.setDefaultTimeout(12000)
    const errors = []; page.on('pageerror', error => errors.push(error.message))
    await page.addInitScript(() => {
      const groups = [
        { key: 'safe', items: ['a', 'b'].map((id, i) => ({ id, name: id + '.tmp', path: 'C:\\Cache\\' + id + '.tmp',
          risk: 'safe', ruleId: 'browser.cache', ruleLabel: '浏览器网页缓存', bytes: (i + 1) * 10, plainSummary: '网页临时缓存。' })) },
        { key: 'caution', items: [{ id: 'c', name: '着色器缓存_' + '6be4b32a815743d70875948c10b275fe_'.repeat(5) + '0_0.4.bin', path: 'C:\\Graphics\\' + '6be4b32a815743d70875948c10b275fe_'.repeat(5) + '0_0.4.bin', risk: 'caution',
          ruleId: 'shader.cache', ruleLabel: '显卡着色器缓存', bytes: 40, plainSummary: '清理后可能重新编译着色器。' }] },
        { key: 'forbidden', items: [{ id: 'system', name: 'do-not-delete.sys', path: 'C:\\Windows\\System32\\do-not-delete.sys', risk: 'forbidden', bytes: 100 }] }
      ]
      let progress
      window.cleanupFixture = { groups, calls: [], done: [], mode: 'normal' }
      window.trashVoidAPI = {
        onCleanupProgress: callback => { progress = callback; return () => {} },
        addCleanupExclusion: async () => [], listCleanupExclusions: async () => [],
        showItemInFolder: async () => {}, aiSettings: async () => ({ enabled: false }),
        cleanup: async (token, ids, allowCaution) => {
          window.cleanupFixture.calls.push({ token, ids, allowCaution })
          if (window.cleanupFixture.mode === 'expired') return { status: 'expired' }
          for (let i = 0; i < ids.length; i++) { progress?.({ completed: i + 1, total: ids.length, name: ids[i] }); await Promise.resolve() }
          const items = groups.flatMap(group => group.items).filter(item => ids.includes(item.id))
          return { count: items.length, bytes: items.reduce((sum, item) => sum + item.bytes, 0), results: items.map(item => ({ ...item, status: 'trashed' })) }
        }
      }
    })
    await page.goto('http://127.0.0.1:' + server.httpServer.address().port + '/__cleanup-confirmation')
    await page.locator('.cleanup-summary').getByText('本次 2 个文件，共 30 B', { exact: true }).waitFor()
    assert.equal(await page.locator('.cleanup-plan-bucket').count(), 1)
    assert.equal(await page.locator('.risk-filter,.zone-list,.batch-tools,.quick-confirm').count(), 0)
    assert.equal(await page.getByText('do-not-delete.sys', { exact: true }).count(), 0)
    assert.equal(await page.getByText('显卡着色器缓存', { exact: true }).count(), 0)
    await page.locator('.plan-toggle').click()
    assert.equal(await page.locator('.cleanup-item').count(), 2)
    await page.screenshot({ path: path.join(output, 'cleanup-confirmation-1180.png'), fullPage: false })
    for (const width of [680, 390]) {
      await page.setViewportSize({ width, height: 850 })
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 2))
    }
    await page.screenshot({ path: path.join(output, 'cleanup-confirmation-390.png'), fullPage: false })
    await page.setViewportSize({ width: 1180, height: 850 })
    await page.locator('.cleanup-item').filter({ has: page.getByText('a.tmp', { exact: true }) }).getByRole('button', { name: '本次保留', exact: true }).click()
    assert.match(await page.locator('.cleanup-summary').innerText(), /本次 1 个文件，共 20 B/)
    await page.getByRole('button', { name: '调整项目', exact: true }).click()
    const selection = page.getByRole('dialog', { name: '调整本次清理', exact: true })
    assert.equal(await selection.getByText('do-not-delete.sys', { exact: true }).count(), 0)
    await selection.locator('.choice-group').filter({ has: page.getByRole('heading', { name: '低风险缓存', exact: true }) }).getByText('选择本组', { exact: true }).click()
    const cautionGroup = selection.locator('.choice-group').filter({ has: page.getByRole('heading', { name: '需确认项目', exact: true }) })
    const caution = cautionGroup.getByRole('checkbox', { name: '选择本组', exact: true })
    assert.equal(await caution.isChecked(), false)
    await cautionGroup.locator('summary').click()
    for (const width of [1180, 800, 390]) {
      await page.setViewportSize({ width, height: 850 })
      const layout = await cautionGroup.locator('.choice-file').evaluate(row => {
        const title = row.querySelector('strong')
        const filename = title.getBoundingClientRect()
        const pathname = row.querySelector('small').getBoundingClientRect()
        const bounds = row.getBoundingClientRect()
        return { name: title.textContent, lineHeight: parseFloat(getComputedStyle(title).lineHeight),
          nameBottom: filename.bottom, pathTop: pathname.top,
          overflow: row.scrollWidth - row.clientWidth, rowRight: bounds.right, windowWidth: innerWidth }
      })
      assert.match(layout.name, /^着色器缓存_.*0_0\.4\.bin$/)
      assert.ok(layout.lineHeight >= 16, 'long filenames need a readable line height')
      assert.ok(layout.nameBottom <= layout.pathTop + 1, 'filename and path must not overlap')
      assert.ok(layout.overflow <= 2 && layout.rowRight <= layout.windowWidth, 'file rows must fit the dialog')
      await page.screenshot({ path: path.join(output, 'cleanup-adjust-long-name-' + width + '.png'), fullPage: false })
    }
    await page.setViewportSize({ width: 1180, height: 850 })
    await cautionGroup.getByText('选择本组', { exact: true }).click()
    await selection.getByRole('button', { name: '完成调整', exact: true }).click()
    assert.match(await page.locator('.cleanup-summary').innerText(), /本次 3 个文件，共 70 B/)
    await page.getByRole('button', { name: '确认清理', exact: true }).click()
    const warning = page.getByRole('dialog', { name: '确认清理需确认项目', exact: true })
    await warning.getByRole('button', { name: '返回检查', exact: true }).click()
    assert.equal(await page.evaluate(() => window.cleanupFixture.calls.length), 0)
    await page.getByRole('button', { name: '确认清理', exact: true }).click()
    await warning.waitFor()
    await page.evaluate(() => window.cleanupFixture.replaceToken('changed-token'))
    await warning.getByRole('button', { name: '确认放入回收站', exact: true }).click()
    await page.getByText('清单在确认期间发生变化，请重新核对后再清理。', { exact: true }).waitFor()
    assert.equal(await page.evaluate(() => window.cleanupFixture.calls.length), 0)
    await page.evaluate(() => window.cleanupFixture.replaceToken('cleanup-fixture'))
    await page.getByRole('button', { name: '调整项目', exact: true }).click()
    await selection.getByRole('button', { name: '只选低风险', exact: true }).click()
    await selection.getByRole('button', { name: '完成调整', exact: true }).click()
    assert.match(await page.locator('.cleanup-summary').innerText(), /本次 2 个文件/)
    await page.evaluate(() => { window.cleanupFixture.mode = 'expired' })
    await page.getByRole('button', { name: '确认清理', exact: true }).click()
    await page.getByText('这份扫描结果已经过期，请返回重新扫描后再清理。', { exact: true }).waitFor()
    assert.equal(await page.evaluate(() => window.cleanupFixture.done.length), 0)
    assert.deepEqual(await page.evaluate(() => window.cleanupFixture.calls[0].ids), ['a', 'b'])
    assert.equal(await page.evaluate(() => window.cleanupFixture.calls[0].allowCaution), false)
    await page.evaluate(() => { window.cleanupFixture.mode = 'normal' })
    await page.getByRole('button', { name: '调整项目', exact: true }).click()
    await cautionGroup.getByText('选择本组', { exact: true }).click()
    await selection.getByRole('button', { name: '完成调整', exact: true }).click()
    await page.getByRole('button', { name: '确认清理', exact: true }).click()
    await warning.getByRole('button', { name: '确认放入回收站', exact: true }).click()
    await page.waitForFunction(() => window.cleanupFixture.done.length === 1)
    const last = await page.evaluate(() => window.cleanupFixture.calls.at(-1))
    assert.deepEqual(last.ids, ['a', 'b', 'c']); assert.equal(last.allowCaution, true)
    await page.evaluate(() => window.cleanupFixture.failRules())
    assert.equal(await page.locator('.cleanup-plan-bucket').count(), 0)
    assert.equal(await page.getByRole('button', { name: '确认清理', exact: true }).isDisabled(), true)
    assert.deepEqual(errors, [])
    console.log(JSON.stringify({ checks: ['only selected files', 'safe defaults', 'keep and adjust', 'caution confirmation', 'changed-token guard', 'expired-token guard', 'exact submitted IDs', 'rule failure', 'responsive layout', 'long filenames and paths do not overlap'], output }))
  } finally { await browser.close(); await server.close() }
}
run().catch(error => { console.error(error); process.exitCode = 1 })
