const { revealWorkspaceTools } = require('./fixtures/workspace-nav.cjs')
const fs = require('node:fs/promises')
const path = require('node:path')
const os = require('node:os')
const assert = require('node:assert/strict')
const { chromium } = require('C:/Users/qsrgu/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright')
const { createFileInspector } = require('../electron/file-inspector')
async function main() {
  const output = path.resolve(__dirname, '../build/local-domains-qa')
  await fs.mkdir(output, { recursive: true })
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'trashvoid-domain-ui-'))
  const samples = [
    ['Footage', 'folder', /拍摄素材/], ['MaterialTextures', 'folder', /材质、贴图/],
    ['Checkpoints', 'folder', /检查点/], ['DerivedDataCache', 'folder', /派生数据缓存/],
    ['World.umap', 'file', /Unreal Engine.*关卡/], ['session.aup3', 'file', /Audacity/],
    ['surface.ktx2', 'file', /纹理/], ['scene.usdz', 'file', /USD.*场景/],
    ['workflow.vsdx', 'file', /Visio/], ['worker.cjs', 'file', /JavaScript/],
    ['vectors.npy', 'file', /NumPy/], ['board.kicad_pcb', 'file', /KiCad/],
    ['terrain.gpkg', 'file', /地理/], ['scan.nii.gz', 'file', /医学影像/],
    ['network.har', 'file', /网络请求/], ['ambiguous.mat', 'file', /可能.*需结合/]
  ]
  for (const [name, type] of samples) {
    const target = path.join(root, name)
    if (type === 'folder') await fs.mkdir(target)
    else await fs.writeFile(target, 'isolated format fixture')
  }
  const inspector = createFileInspector()
  const { createServer } = require('vite')
  const server = await createServer({ server: { host: '127.0.0.1', port: 5189, strictPort: true } })
  await server.listen()
  const browser = await chromium.launch({ channel: 'msedge', headless: true })
  try {
    const page = await browser.newPage({ viewport: { width: 1180, height: 850 } }), errors = []
    page.on('pageerror', e => errors.push(e.message))
    await page.exposeFunction('inspectDomain', target => inspector.inspect(target, 1))
    await page.addInitScript(() => {
      localStorage.setItem('trashvoid-onboarding-v1', 'done'); window.domainAiCalls = 0
      window.trashVoidAPI = {
        listDrives: async () => [{ letter: 'C:', label: '测试盘', totalGb: 100, usedGb: 50 }], loadScanCache: async () => null,
        onScanProgress: () => () => {}, onCleanupProgress: () => () => {},
        inspectFile: target => window.inspectDomain(target), aiSettings: async () => ({ enabled: false, autoExplain: false }),
        aiAutoExplain: async () => { window.domainAiCalls++; throw new Error('AI must remain unused') },
        showItemInFolder: async () => true
      }
    })
    await page.goto('http://127.0.0.1:5189')
    await revealWorkspaceTools(page)
    await page.locator('.workspace-nav-links').getByRole('button', { name: '文件识别', exact: true }).click()
    await page.getByRole('textbox', { name: '文件或文件夹完整路径' }).waitFor()
    const rows = []
    for (const [name, , phrase] of samples) {
      await page.getByRole('textbox', { name: '文件或文件夹完整路径' }).fill(path.join(root, name))
      await page.getByRole('button', { name: '看用途', exact: true }).click()
      await page.locator('.inspector-item-title strong').filter({ hasText: name }).waitFor()
      await page.locator('.inspector-purpose').filter({ hasText: phrase }).waitFor()
      const text = await page.locator('.inspector-purpose').textContent()
      assert.ok(text.length <= 100, name)
      assert.equal(await page.locator('.inspector-actions').getByRole('button', { name: '移入回收站' }).count(), 0, name)
      rows.push({ name, explanation: text })
      if (['Footage', 'MaterialTextures', 'board.kicad_pcb'].includes(name)) await page.locator('.file-inspector').screenshot({ path: path.join(output, name.replaceAll('.', '-') + '.png') })
    }
    await page.setViewportSize({ width: 390, height: 844 })
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1))
    assert.equal(await page.evaluate(() => window.domainAiCalls), 0)
    assert.deepEqual(errors, [])
    const report = { checked: rows.length, aiCalls: 0, status: 'passed', rows }
    await fs.writeFile(path.join(output, 'report.json'), JSON.stringify(report, null, 2))
    console.log(JSON.stringify({ checked: rows.length, aiCalls: 0, status: 'passed', output }))
  } finally {
    await browser.close(); await server.close()
    assert.ok(root.startsWith(path.join(os.tmpdir(), 'trashvoid-domain-ui-')))
    await fs.rm(root, { recursive: true, force: true })
  }
}
main().catch(error => { console.error(error); process.exitCode = 1 })
