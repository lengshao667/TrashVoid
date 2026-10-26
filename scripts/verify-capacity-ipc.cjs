const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const path = require('node:path')
const os = require('node:os')
const { _electron } = require(process.env.PLAYWRIGHT_MODULE || 'C:/Users/qsrgu/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright')
async function artifactEvidence(artifactPath) {
  const stat = await fs.stat(artifactPath)
  const packaged = stat.isFile() && path.extname(artifactPath).toLowerCase() === '.asar'
  if (!packaged && !stat.isDirectory()) throw Error('Expected an ASAR file or source directory')
  return { artifactKind: packaged ? 'asar' : 'source-directory', artifactPath, realPackagedMain: packaged }
}
async function run() {
  const archive = process.argv[2]
  if (!archive || !path.isAbsolute(archive)) throw Error('An absolute verified candidate app.asar is required')
  const artifact = await artifactEvidence(archive)
  const output = await fs.mkdtemp(path.join(os.tmpdir(), 'tv-capacity-production-'))
  await fs.mkdir(path.join(output, 'samples'))
  for (let index = 0; index < 123; index++) await fs.writeFile(path.join(output, 'samples', `sample-${index}.tmp`), 'isolated capacity fixture')
  const env = { ...process.env, TV_CAPACITY_TEST_DATA: path.join(output, 'user-data'), TV_CAPACITY_TEST_ASAR: archive }
  delete env.ELECTRON_RUN_AS_NODE
  let electron
  try {
    electron = await _electron.launch({ executablePath: path.resolve(require('../package.json').build.electronDist, 'electron.exe'),
      args: [path.resolve('scripts/fixtures/capacity-production-main.cjs')], env })
    const page = await electron.firstWindow(), errors = []
    page.on('pageerror', error => errors.push(error.message))
    await page.waitForFunction(() => Boolean(window.trashVoidAPI?.scanCapacity))
    assert.equal((await electron.evaluate(() => global.capacityFixtureTrace.requests)).length, 0, 'startup must not enumerate samples or the volume')
    const result = await page.evaluate(async root => {
      const api = window.trashVoidAPI, id = 'packaged-capacity-readonly-test'
      const drives = await api.listDrives()
      if (!drives.length) throw Error('No drive available for read-only smoke test')
      let stoppedAt = 0, ticks = 0, progressCount = 0
      const heartbeat = setInterval(() => ticks++, 10)
      const stop = () => { if (stoppedAt) return; stoppedAt = Date.now(); api.cancelCapacity(id) }
      const unsubscribe = api.onCapacityProgress(p => { if (p.scanId === id) progressCount++ })
      const timer = setTimeout(stop, 4000)
      const started = Date.now()
      try {
        const snapshot = await api.scanCapacity(drives[0].letter, id, { root })
        const page = snapshot.roots.find(row => row.hasChildren)
        const child = page ? await api.getCapacityChildren(snapshot.capacityToken, page.path, 0, 30) : null
        return { elapsedMs: Date.now() - started, stopMs: stoppedAt ? Date.now() - stoppedAt : null, ticks, progressCount,
          cancelled: snapshot.cancelled, roots: snapshot.roots.length, totalFiles: snapshot.files,
          token: typeof snapshot.capacityToken === 'string', childRows: child?.children?.length ?? 0, stopReason: snapshot.stopReason || '' }
      } finally { clearTimeout(timer); clearInterval(heartbeat); unsubscribe() }
    }, path.join(output, 'samples'))
    console.log(JSON.stringify({ checkpoint: 'capacity-result', ...result, output }))
    assert.equal(await electron.evaluate(() => global.capacityFixtureBlocked), 'index', 'the controlled base scan must actually reach its pause')
    assert.equal(result.cancelled, true)
    if (!result.token) assert.equal(result.roots, 0, 'a cancelled base scan must not fabricate a capacity snapshot token')
    assert.ok(result.progressCount > 0); assert.ok(result.ticks > 0)
    assert.ok(result.roots <= 30 && result.childRows <= 30)
    if (result.stopMs !== null) { assert.equal(result.cancelled, true); assert.ok(result.stopMs < 7000, 'stop must not wait for a complete disk scan') }
    assert.deepEqual(errors, [])
    assert.equal(await electron.evaluate(() => global.capacityFixtureEnrichmentCalls), 0, 'capacity rows do not eagerly request explanations')
    const trace = await electron.evaluate(() => global.capacityFixtureTrace)
    assert.deepEqual(trace.scopeViolations, [])
    assert.ok(trace.requests.length > 0)
    assert.ok(trace.requests.every(request => request.root === path.join(output, 'samples') && JSON.stringify(request.scopes) === JSON.stringify([path.join(output, 'samples')])))
    console.log(JSON.stringify({ passed: true, ...artifact, realPreload: true, realIndexEnumeration: true, metadataOnly: true, isolatedScanScope: true, isolatedUserData: true, ...result, output }))
  } finally {
    if (electron) { const timer = setTimeout(() => electron.process().kill(), 10000); try { await electron.close() } finally { clearTimeout(timer) } }
  }
}
async function verifyBlockedPrerequisite(phase) {
  const artifact = await artifactEvidence(process.argv[2])
  const output = await fs.mkdtemp(path.join(os.tmpdir(), 'tv-capacity-blocked-'))
  await fs.mkdir(path.join(output, 'samples'))
  await fs.writeFile(path.join(output, 'samples', 'fixture.tmp'), 'isolated recognition fixture')
  const env = { ...process.env, TV_CAPACITY_TEST_DATA: path.join(output, 'user-data'), TV_CAPACITY_TEST_ASAR: process.argv[2], TV_CAPACITY_TEST_BLOCK: phase }
  delete env.ELECTRON_RUN_AS_NODE
  let electron
  try {
    electron = await _electron.launch({ executablePath: path.resolve(require('../package.json').build.electronDist, 'electron.exe'),
      args: [path.resolve('scripts/fixtures/capacity-production-main.cjs')], env })
    const page = await electron.firstWindow()
    await page.waitForFunction(() => Boolean(window.trashVoidAPI?.scanCapacity))
    await page.evaluate(root => { window.pendingCapacity = window.trashVoidAPI.scanCapacity('C:', 'blocked-prerequisite', { root }) }, path.join(output, 'samples'))
    let reached = false
    for (let attempt = 0; attempt < 100; attempt++) {
      if (await electron.evaluate((_, expected) => global.capacityFixtureBlocked === expected, phase)) { reached = true; break }
      await new Promise(resolve => setTimeout(resolve, 50))
    }
    assert.equal(reached, true, `must exercise the blocked ${phase} prerequisite`)
    if (phase === 'response') assert.equal(await electron.evaluate(() => global.capacityFixtureWorkerCompleted), true, 'the real capacity worker must finish before response preferences are blocked')
    const result = await page.evaluate(async () => {
      const started = Date.now()
      await window.trashVoidAPI.cancelCapacity('blocked-prerequisite')
      const snapshot = await window.pendingCapacity
      return { cancelled: snapshot.cancelled, roots: snapshot.roots.length, token: snapshot.capacityToken, elapsedMs: Date.now() - started }
    })
    assert.equal(result.cancelled, true); assert.equal(result.roots, 0); assert.equal(result.token, undefined)
    assert.ok(result.elapsedMs < 2000, 'cancellation must not wait for a stalled prerequisite')
    console.log(JSON.stringify({ passed: true, ...artifact, blockedPrerequisite: phase, ...result, output }))
  } finally {
    if (electron) { const timer = setTimeout(() => electron.process().kill(), 10000); try { await electron.close() } finally { clearTimeout(timer) } }
  }
}
run().then(async () => { for (const phase of ['drive', 'context', 'response']) await verifyBlockedPrerequisite(phase) })
  .catch(error => { console.error(error); process.exitCode = 1 })
