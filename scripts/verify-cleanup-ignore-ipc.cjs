// Verifies the batch ignore path through the real context bridge and the real
// exclusion manager. The cleanup list offers "以后忽略" for any selection larger
// than one file, and that request used to fail for every path containing a
// space, so a second ignore never took effect.
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const path = require('node:path')
const os = require('node:os')
const { pathToFileURL } = require('node:url')
const { createServer } = require('vite')
const { _electron } = require(process.env.PLAYWRIGHT_MODULE || 'C:/Users/qsrgu/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright')

async function run() {
  const output = await fs.mkdtemp(path.join(os.tmpdir(), 'trashvoid-ignore-ipc-'))
  const production = process.argv.includes('--production')
  const archive = process.argv.slice(2).find(argument => !argument.startsWith('--')) || null
  // When a packaged archive is passed, the handlers and the preload come from
  // inside it, so the check covers exactly the files that will ship.
  if (archive && (!path.isAbsolute(archive) || !(await fs.stat(archive)).isFile())) throw Error('Pass an absolute verified app.asar path')
  const server = production ? null : await createServer({ server: { host: '127.0.0.1', port: 0 } })
  if (server) await server.listen()
  const url = production ? pathToFileURL(path.resolve('dist/index.html')).href : 'http://127.0.0.1:' + server.httpServer.address().port
  let electron
  try {
    const executablePath = path.resolve(require('../package.json').build.electronDist, 'electron.exe')
    const environment = { ...process.env, TV_IPC_TEST_USERDATA: path.join(output, 'user data'), TV_IPC_TEST_URL: url, ...(archive ? { TV_IPC_TEST_ASAR: archive } : {}) }
    delete environment.ELECTRON_RUN_AS_NODE
    electron = await _electron.launch({ executablePath, args: [path.resolve('scripts/fixtures/cleanup-ignore-ipc-main.cjs')], env: environment })
    const page = await electron.firstWindow(); page.setDefaultTimeout(15000)
    const errors = []; page.on('pageerror', error => errors.push(error.message))
    await page.waitForFunction(() => !!window.trashVoidAPI?.addCleanupExclusions)

    const fixture = ['C:\\Users\\Tester\\AppData\\Local\\Some App\\browser cache.bin', 'C:\\Users\\Tester\\AppData\\Local\\Some App\\video cache.bin']
    const first = await page.evaluate(paths => window.trashVoidAPI.addCleanupExclusions(paths), fixture)
    assert.deepEqual(first.map(item => item.path), fixture, 'paths containing a space are accepted')

    // The reported symptom: after one successful ignore, the next one silently
    // did nothing. The second batch must still land.
    const second = await page.evaluate(paths => window.trashVoidAPI.addCleanupExclusions(paths),
      ['C:\\Users\\Tester\\AppData\\Local\\Another App\\cache.bin'])
    assert.equal(second.length, 3, 'a second batch still adds')
    const listed = await page.evaluate(() => window.trashVoidAPI.listCleanupExclusions())
    assert.equal(listed.length, 3)
    assert.ok(listed.some(item => item.path.endsWith('video cache.bin')))
    await page.evaluate(target => window.trashVoidAPI.removeCleanupExclusion(target), fixture[0])
    const afterRemoval = await page.evaluate(() => window.trashVoidAPI.listCleanupExclusions())
    assert.deepEqual(afterRemoval.map(item => item.path), listed.map(item => item.path).filter(target => target !== fixture[0]))

    const invalid = await page.evaluate(() => window.trashVoidAPI.addCleanupExclusions(['relative.tmp']).then(() => null, error => error.message))
    // Older archives still say "Invalid exclusion path"; what matters is that a
    // relative path is refused instead of silently accepted.
    assert.match(String(invalid), /无法加入忽略清单|Invalid exclusion path/, 'a relative path is refused')
    assert.deepEqual(errors, [])
    console.log(JSON.stringify({ passed: true, output, checks: [
      'paths with spaces are accepted',
      'a second batch still adds',
      'the list keeps every ignored path',
      'removing one ignored path retains the others',
      'relative paths fail with a readable reason'
    ] }))
  } finally {
    await electron?.close().catch(() => {})
    await server?.close().catch(() => {})
  }
}

run().catch(error => { console.error(error); process.exitCode = 1 })
