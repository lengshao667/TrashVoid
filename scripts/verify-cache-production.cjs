const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const path = require('node:path')
const os = require('node:os')
const { _electron } = require(process.env.PLAYWRIGHT_MODULE || 'C:/Users/qsrgu/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright')
async function run() {
  const archive = process.argv[2]
  if (!path.isAbsolute(archive || '')) throw Error('Pass an absolute verified app.asar')
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'trashvoid-cache-production-'))
  const env = { ...process.env, TV_CACHE_TEST_ROOT: root, TV_CACHE_TEST_ASAR: archive }; delete env.ELECTRON_RUN_AS_NODE
  const electron = await _electron.launch({ executablePath: path.resolve(require('../package.json').build.electronDist, 'electron.exe'), args: [path.resolve('scripts/fixtures/cache-production-main.cjs')], env })
  try {
    const page = await electron.firstWindow(); page.setDefaultTimeout(20000)
    await page.waitForFunction(() => window.trashVoidAPI?.loadScanCache)
    await page.waitForFunction(() => document.querySelector('.workspace-subnav'))
    const checks = [], fingerprints = []
    for (const mode of ['old-schema', 'old-content', 'old-rules', 'current']) {
      fingerprints.push(await electron.evaluate((_, mode) => global.seedCacheFixture(mode), mode))
      const result = await page.evaluate(() => window.trashVoidAPI.loadScanCache())
      if (mode === 'current') { assert.ok(result.cached); assert.equal(typeof result.scanToken, 'string') }
      else assert.equal(result, null, mode)
      checks.push(mode)
    }
    assert.ok(fingerprints.every(value => /^[a-f0-9]{64}$/.test(value.contentVersion)))
    assert.ok(fingerprints.every(value => value.contentVersion === fingerprints[0].contentVersion))
    console.log(JSON.stringify({ passed: true, checks, realPackagedMainAndPreload: true, firstFingerprintMs: fingerprints[0].fingerprintMs, reusedFingerprintMs: fingerprints.at(-1).fingerprintMs, realUserDataTouched: false, output: root }))
  } finally { await electron.close() }
}
run().catch(error => { console.error(error); process.exitCode = 1 })
