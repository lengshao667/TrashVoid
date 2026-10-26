const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const path = require('node:path')
const { createHash } = require('node:crypto')
const { spawnSync } = require('node:child_process')
const { createArtifact } = require('./temp-artifacts.cjs')
const hash = async file => createHash('sha256').update(await fs.readFile(file)).digest('hex')

async function run() {
  const [candidate, existing] = process.argv.slice(2)
  if (!path.isAbsolute(candidate || '') || !path.isAbsolute(existing || '')) throw Error('Pass verified candidate and read-only existing runtime directories')
  const artifact = await createArtifact(path.resolve(__dirname, '..')), root = artifact.output
  let passed = false
  try {
  async function seed(name) {
    const directory = path.join(root, name, 'TrashVoid')
    await fs.mkdir(path.join(directory, 'resources'), { recursive: true })
    await fs.copyFile(path.join(existing, 'TrashVoid.exe'), path.join(directory, 'TrashVoid.exe'))
    await fs.copyFile(path.join(existing, 'resources/app.asar'), path.join(directory, 'resources/app.asar'))
    return directory
  }
  const update = (installed, extra = []) => spawnSync(process.execPath, [path.resolve('scripts/deliver.cjs'), '--resume', '--install-dir', installed,
    '--candidate', path.join(candidate, 'resources/app.asar'), ...(extra.includes('-VerifyOnly') ? ['--verify-only'] : [])],
    { encoding: 'utf8', windowsHide: true, timeout: 180000, maxBuffer: 1024 * 1024 })
  const updateReport = result => result.stdout.split(/\r?\n/).map(line => { try { return JSON.parse(line) } catch { return null } })
    .findLast(row => typeof row?.Status === 'string')
  const installed = await seed('success')
  const originalHash = await hash(path.join(installed, 'resources/app.asar'))
  const originalExeHash = await hash(path.join(installed, 'TrashVoid.exe'))
  const backup = path.join(path.dirname(installed), 'TrashVoid.previous')
  await fs.cp(installed, backup, { recursive: true })
  const receipt = { Kind: 'TrashVoid-complete-backup', OriginalDirectory: installed, Files: [
    { Relative: 'TrashVoid.exe', SHA256: originalExeHash.toUpperCase() },
    { Relative: 'resources\\app.asar', SHA256: originalHash.toUpperCase() }
  ] }
  await fs.writeFile(path.join(backup, '.trashvoid-version-backup.json'), JSON.stringify(receipt))
  const unrelated = path.join(path.dirname(installed), 'TrashVoid.previous-20000101-000000-002')
  await fs.mkdir(unrelated); await fs.writeFile(path.join(unrelated, 'user-file.txt'), 'unowned directory remains')
  const checked = update(installed, ['-VerifyOnly'])
  assert.equal(checked.status, 0, checked.stderr); assert.equal(await hash(path.join(installed, 'TrashVoid.exe')), originalExeHash)
  const result = update(installed)
  assert.equal(result.status, 0, result.stderr)
  const report = updateReport(result)
  assert.equal(report.Status, 'updated-complete')
  assert.equal(await hash(path.join(installed, 'resources/app.asar')), await hash(path.join(candidate, 'resources/app.asar')))
  assert.equal(await hash(path.join(installed, 'TrashVoid.exe')), await hash(path.join(candidate, 'TrashVoid.exe')))
  assert.equal(await hash(path.join(report.PreviousVersion, 'resources/app.asar')), originalHash)
  assert.equal(await hash(path.join(report.PreviousVersion, 'TrashVoid.exe')), originalExeHash)
  assert.equal(await fs.readFile(path.join(unrelated, 'user-file.txt'), 'utf8'), 'unowned directory remains')
  assert.equal((await fs.readdir(path.dirname(installed))).filter(name => name.includes('previous-retired')).length, 0)
  const again = update(installed)
  assert.equal(again.status, 0, again.stderr)
  assert.equal(updateReport(again).Status, 'already-current')
  const unknown = await seed('unknown-file')
  await fs.writeFile(path.join(unknown, 'user-added.txt'), 'keep the user addition')
  assert.notEqual(update(unknown).status, 0)
  assert.equal(await hash(path.join(unknown, 'TrashVoid.exe')), originalExeHash)
  assert.equal(await fs.readFile(path.join(unknown, 'user-added.txt'), 'utf8'), 'keep the user addition')
  const failed = await seed('rollback')
  await fs.mkdir(path.join(failed, '.trashvoid-version-backup.json'))
  const failure = update(failed)
  assert.notEqual(failure.status, 0)
  assert.equal(await hash(path.join(failed, 'resources/app.asar')), originalHash)
  assert.equal(await hash(path.join(failed, 'TrashVoid.exe')), originalExeHash)
  console.log(JSON.stringify({ passed: true, realInstalledRuntimeTouched: false, output: root,
    checks: ['read-only preflight', 'complete runtime and archive update', 'one prior runtime retained', 'owned older backup recycled', 'unowned directory retained', 'same version does not replace twice', 'unknown user files stop replacement', 'post-swap failure rolls back'] }))
  passed = true
  } finally { await artifact.seal(passed) }
}
run().catch(error => { console.error(error); process.exitCode = 1 })
