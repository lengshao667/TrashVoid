// Verifies the audit-driven cleanup through the real context bridge: the module
// expands rule targets into children, skips ignored paths, and reports counts.
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const path = require('node:path')
const os = require('node:os')
const { createServer } = require('vite')
const { _electron } = require(process.env.PLAYWRIGHT_MODULE || 'C:/Users/qsrgu/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright')

async function run() {
  const output = await fs.mkdtemp(path.join(os.tmpdir(), 'trashvoid-audit-ipc-'))
  const server = await createServer({ server: { host: '127.0.0.1', port: 0 } })
  await server.listen()
  const url = 'http://127.0.0.1:' + server.httpServer.address().port
  let electron
  try {
    const executablePath = path.resolve(require('../package.json').build.electronDist, 'electron.exe')
    const environment = { ...process.env, TV_IPC_TEST_USERDATA: path.join(output, 'user data'), TV_IPC_TEST_URL: url }
    delete environment.ELECTRON_RUN_AS_NODE
    electron = await _electron.launch({ executablePath, args: [path.resolve('scripts/fixtures/audit-cleanup-ipc-main.cjs')], env: environment })
    const page = await electron.firstWindow(); page.setDefaultTimeout(15000)
    const errors = []; page.on('pageerror', error => errors.push(error.message))
    await page.waitForFunction(() => !!window.trashVoidAPI?.auditCleanup)

    const result = await page.evaluate(() => window.trashVoidAPI.auditCleanup(['cache', 'whole'], 'recycle', 'isolated-audit-token'))
    // Only recorded files are moved; both cache roots remain in place.
    assert.equal(result.count, 2, 'two targets are moved')
    assert.equal(result.failed, 1, 'the ignored path is reported instead of moved')
    const quarantine = path.join(output, 'user data', 'quarantine')
    const moved = (await fs.readdir(quarantine)).sort()
    assert.deepEqual(moved, ['nested.tmp', 'two.tmp'])
    assert.deepEqual(await fs.readdir(path.join(output, 'user data', 'fixture-whole')), [])
    assert.deepEqual(await fs.readdir(path.join(output, 'user data', 'fixture-cache')), ['one.tmp'])

    const stale = await page.evaluate(() => window.trashVoidAPI.auditCleanup(['gone'], 'recycle', 'isolated-audit-token').then(() => null, error => error.message))
    assert.match(String(stale), /不在可清理范围内/, 'a stale target is refused')
    assert.deepEqual(errors, [])
    console.log(JSON.stringify({ passed: true, output, checks: [
      'only audited files are moved',
      'ignored paths are skipped and counted',
      'cache roots remain in place',
      'stale targets are refused'
    ] }))
  } finally {
    await electron?.close().catch(() => {})
    await server?.close().catch(() => {})
    await fs.rm(output, { recursive: true, force: true }).catch(() => {})
  }
}
run().catch((error) => { console.error(error); process.exit(1) })
