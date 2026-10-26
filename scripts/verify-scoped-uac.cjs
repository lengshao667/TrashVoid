const fs = require('node:fs/promises')
const path = require('node:path')
const assert = require('node:assert/strict')
const { execFile } = require('node:child_process')
const { promisify } = require('node:util')
const { createHash } = require('node:crypto')
const { createScopedRuntime } = require('../electron/scoped-runtime')
const { requestElevatedRead } = require('../electron/elevated-index-reader')
const exec = promisify(execFile)
const source = path.resolve(__dirname, '..')
const approved = 'D:\\Download\\2026-10-22\\hibit-18-52-8-7-35\\outputs\\permission-channel-e2e-8559b7e90450441d8d20ba450abf2c19'
const powershell = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32/WindowsPowerShell/v1.0/powershell.exe')
const hash = async filename => createHash('sha256').update(await fs.readFile(filename)).digest('hex')
const pause = ms => new Promise(resolve => setTimeout(resolve, ms))
async function run() {
  const mode = process.argv[2]
  if (!['accept', 'refuse', 'cancel', 'launch-failure'].includes(mode)) throw Error('Choose accept, refuse, cancel or launch-failure')
  const admin = await exec(powershell, ['-NoProfile', '-NonInteractive', '-Command', '([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)'], { windowsHide: true })
  assert.equal(admin.stdout.trim(), 'False', 'the normal parent must not already have administrator access')
  assert.equal((await fs.lstat(approved)).isSymbolicLink(), false)
  const folder = await fs.mkdtemp(path.join(approved, `case-${mode}-`)), root = path.join(folder, 'data'), denied = path.join(root, 'denied')
  await fs.mkdir(path.join(denied, 'blocked'), { recursive: true })
  await fs.writeFile(path.join(root, 'readable.tmp'), 'public synthetic fixture')
  await fs.writeFile(path.join(denied, 'own.tmp'), 'administrator metadata fixture')
  await fs.writeFile(path.join(denied, 'blocked', 'private.tmp'), 'remains denied fixture')
  const helperEntry = path.join(approved, 'helper-main.cjs')
  // The bootstrap isolates helper bookkeeping under the approved test root.
  const report = { kind: 'TV-scoped-real-uac-v1', mode, folder, elevatedHelperReadsOnlyOwnFixtureMetadata: true, actualUserMutations: 0 }
  const inputs = []
  async function sourceFiles(directory) {
    for (const entry of await fs.readdir(path.join(source, directory), { withFileTypes: true })) {
      const relative = directory + '/' + entry.name
      if (entry.isDirectory()) await sourceFiles(relative)
      else if (entry.isFile() && !entry.name.endsWith('.test.js')) inputs.push(relative)
    }
  }
  await sourceFiles('electron')
  inputs.push('scripts/fixtures/scoped-permission-acl.ps1', 'scripts/verify-scoped-uac.cjs')
  report.sourceHashes = Object.fromEntries(await Promise.all(inputs.map(async name => [name, await hash(path.join(source, name))])))
  report.helperBootstrapHash = await hash(helperEntry)
  const events = [], index = createScopedRuntime({ directory: path.join(folder, 'records'), onProgress: value => events.push(value) })
  const options = { label: 'real UAC isolated fixture', root, scopes: [root] }
  const count = () => index.read(root, reader => reader.page(root).total)
  let restore = false, helperPid, originalError, profileCleaned
  try {
    assert.equal(await index.run(options, count), 3)
    const complete = (await fs.readdir(path.join(folder, 'records'), { withFileTypes: true })).find(entry => entry.isDirectory()).name
    const recordFolder = path.join(folder, 'records', complete)
    const reference = (await fs.readdir(recordFolder)).find(name => /^volume-/.test(name))
    const completeFile = JSON.parse(await fs.readFile(path.join(recordFolder, reference), 'utf8')).completeFile
    const completeHash = await hash(path.join(recordFolder, completeFile))
    restore = true
    await exec(powershell, ['-NoProfile', '-NonInteractive', '-File', path.join(__dirname, 'fixtures/scoped-permission-acl.ps1'), '-Action', 'restrict', '-Case', folder], { windowsHide: true })
    await assert.rejects(fs.readdir(denied), error => ['EACCES', 'EPERM'].includes(error.code))
    assert.equal(await index.run(options, count), 1)
    const state = events.at(-1), input = { recordId: state.recordId, taskId: state.taskId, generation: state.generation }
    const plan = index.permissionPlan(input)
    assert.deepEqual(plan.targets, [denied])
    const controller = new AbortController()
    const request = { ...input, scopeToken: plan.scopeToken }
    console.log(JSON.stringify({ phase: 'awaiting-manual-uac', mode, expectedAction: mode === 'refuse' ? 'Choose No/Cancel in Windows UAC' : mode === 'launch-failure' ? 'No UAC expected: own missing executable' : 'Choose Yes if Windows UAC appears', folder }))
    const bridge = async (request, settings) => {
      try {
        const result = await requestElevatedRead(request, { ...settings,
          executable: mode === 'launch-failure' ? path.join(folder, 'missing-reader.exe') : path.join(source, 'node_modules/electron/dist/electron.exe'), appPath: helperEntry, development: true, profileBase: approved,
          onRecord: row => { settings.onRecord(row); if (mode === 'cancel' && row.type === 'entry' && row.kind === 'file') controller.abort() } })
        helperPid = result.helperPid; profileCleaned = result.helperProfileCleaned; return result
      } catch (error) { helperPid = error.helperPid; profileCleaned = error.helperProfileCleaned; throw error }
    }
    const pending = index.retryPermissions(request, bridge, { signal: controller.signal })
    if (mode === 'accept') {
      const result = await pending
      assert.equal(result.files, 2); assert.equal(result.partial, true); assert.ok(result.permissions >= 1)
      assert.equal(await index.run(options, count), 2)
      report.readableFilesAfterRepair = result.files; report.unreadableAfterRepair = result.permissions
    } else {
      await assert.rejects(pending, error => mode === 'cancel' ? error.code === 'ABORT_ERR' : /授权已取消|未能启动/.test(error.message))
      assert.equal(events.at(-1).files, 1); assert.equal(events.at(-1).generation, input.generation)
      report.originalPartialGenerationPreserved = true
    }
    assert.equal(await hash(path.join(recordFolder, completeFile)), completeHash)
    report.completeBaselineHashPreserved = true
    assert.equal(profileCleaned, true, 'the real reader profile must be isolated and removed by the normal parent')
    report.isolatedReaderProfileCleaned = true
    if (helperPid) {
      const deadline = Date.now() + 8000
      let alive = true
      while (Date.now() < deadline) {
        try { process.kill(helperPid, 0) } catch (error) { if (error.code === 'ESRCH') { alive = false; break } if (error.code !== 'EPERM') throw error }
        await pause(50)
      }
      assert.equal(alive, false, 'the exact real helper must exit after completion/cancellation')
      report.helperPid = helperPid; report.helperExited = true
    }
    for (const name of inputs) assert.equal(await hash(path.join(source, name)), report.sourceHashes[name], 'source changed during actual UAC acceptance')
    assert.equal(await hash(helperEntry), report.helperBootstrapHash)
    report.passed = true
  } catch (error) { originalError = error; report.error = error.message; throw error
  } finally {
    let cleanupError
    try { await index.dispose() } catch (error) { cleanupError = error; report.disposeError = error.message }
    if (restore && await fs.stat(path.join(folder, 'acl-backup.json')).catch(() => null)) {
      try {
        await exec(powershell, ['-NoProfile', '-NonInteractive', '-File', path.join(__dirname, 'fixtures/scoped-permission-acl.ps1'), '-Action', 'restore', '-Case', folder], { windowsHide: true })
        assert.deepEqual((await fs.readdir(denied)).sort(), ['blocked', 'own.tmp'])
        report.ownFixturePermissionsRestored = true
      } catch (error) { cleanupError ||= error; report.restoreError = error.message; report.passed = false }
    }
    await fs.writeFile(path.join(folder, 'report.json'), JSON.stringify(report, null, 2))
    console.log(JSON.stringify({ ...report, sourceHashes: Object.keys(report.sourceHashes).length }))
    if (!originalError && cleanupError) throw cleanupError
  }
}
run().catch(error => { console.error(error); process.exitCode = 1 })
