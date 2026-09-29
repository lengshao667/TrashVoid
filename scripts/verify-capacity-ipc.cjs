const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const path = require('node:path')
const os = require('node:os')
const { _electron } = require(process.env.PLAYWRIGHT_MODULE || 'C:/Users/qsrgu/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright')
async function run() {
  const archive = process.argv[2]
  if (!archive || !path.isAbsolute(archive)) throw Error('An absolute verified candidate app.asar is required')
  const output = await fs.mkdtemp(path.join(os.tmpdir(), 'tv-capacity-production-'))
  const env = { ...process.env, TV_CAPACITY_TEST_DATA: path.join(output, 'user-data'), TV_CAPACITY_TEST_ASAR: archive }
  delete env.ELECTRON_RUN_AS_NODE
  let electron
  try {
    electron = await _electron.launch({ executablePath: path.resolve(require('../package.json').build.electronDist, 'electron.exe'),
      args: [path.resolve('scripts/fixtures/capacity-production-main.cjs')], env })
    const page = await electron.firstWindow(), errors = []
    page.on('pageerror', error => errors.push(error.message))
    await page.waitForFunction(() => Boolean(window.trashVoidAPI?.scanCapacity))
    const result = await page.evaluate(async () => {
      const api = window.trashVoidAPI, id = 'packaged-capacity-readonly-test'
      const drives = await api.listDrives()
      if (!drives.length) throw Error('No drive available for read-only smoke test')
      let stoppedAt = 0, ticks = 0, progressCount = 0
      const heartbeat = setInterval(() => ticks++, 10)
      const stop = () => { if (stoppedAt) return; stoppedAt = Date.now(); api.cancelCapacity(id) }
      const unsubscribe = api.onCapacityProgress(p => { if (p.scanId === id) { progressCount++; if (p.files >= 100 || p.directories >= 30) stop() } })
      const timer = setTimeout(stop, 4000)
      const started = Date.now()
      try {
        const snapshot = await api.scanCapacity(drives[0].letter, id)
        const page = snapshot.roots.find(row => row.hasChildren)
        const child = page ? await api.getCapacityChildren(snapshot.capacityToken, page.path, 0, 30) : null
        return { elapsedMs: Date.now() - started, stopMs: stoppedAt ? Date.now() - stoppedAt : null, ticks, progressCount,
          cancelled: snapshot.cancelled, roots: snapshot.roots.length, totalFiles: snapshot.files,
          token: typeof snapshot.capacityToken === 'string', childRows: child?.children?.length ?? 0, stopReason: snapshot.stopReason || '' }
      } finally { clearTimeout(timer); clearInterval(heartbeat); unsubscribe() }
    })
    assert.equal(result.token, true)
    assert.ok(result.progressCount > 0); assert.ok(result.ticks > 0)
    assert.ok(result.roots <= 30 && result.childRows <= 30)
    if (result.stopMs !== null) { assert.equal(result.cancelled, true); assert.ok(result.stopMs < 7000, 'stop must not wait for a complete disk scan') }
    assert.deepEqual(errors, [])
    console.log(JSON.stringify({ passed: true, realPackagedMain: true, realWorkerAndPreload: true, metadataOnly: true, isolatedUserData: true, ...result, output }))
  } finally {
    if (electron) { const timer = setTimeout(() => electron.process().kill(), 10000); try { await electron.close() } finally { clearTimeout(timer) } }
  }
}
run().catch(error => { console.error(error); process.exitCode = 1 })
