const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const path = require('node:path')
const os = require('node:os')
const { spawn } = require('node:child_process')
const { createHash } = require('node:crypto')
const builder = path.dirname(require.resolve('app-builder-lib/package.json', { paths: [require.resolve('electron-builder')] }))
const asar = require(require.resolve('@electron/asar', { paths: [builder] }))
const { readAsarHeader } = require(path.join(builder, 'out/asar/asar.js'))
const { expectedRuntime } = require('./verify-runtime-integrity.cjs')
const { applyFuses } = require('./after-pack-fuses.cjs')
const hash = value => createHash('sha256').update(value).digest('hex')

async function main() {
  const parent = path.resolve(process.env.TV_INTEGRITY_FIXTURE_PARENT || os.tmpdir())
  if ((await fs.realpath(parent)).toLowerCase() !== parent.toLowerCase()) throw Error('Unexpected fixture parent')
  const base = await fs.mkdtemp(path.join(parent, 'tv-asar-integrity-fixture-'))
  try {
    const source = path.join(base, 'source'), runtime = path.join(base, 'runtime'), home = path.join(base, 'profile')
    await fs.mkdir(source); await fs.mkdir(home)
    await fs.writeFile(path.join(source, 'package.json'), JSON.stringify({ name: 'tv-integrity-fixture', version: '1.0.0', main: 'main.js' }))
    const marker = 'tv_fixture_payload_original_87c92318'
    await fs.writeFile(path.join(source, 'main.js'), `// ${marker}\nconst {app}=require('electron'); const fs=require('node:fs'); app.setPath('userData',process.env.TV_FIXTURE_HOME); app.whenReady().then(()=>{fs.writeFileSync(process.env.TV_FIXTURE_SENTINEL,'executed');app.quit()})\n`)
    const electronDist = path.resolve(__dirname, '../node_modules/electron/dist')
    await fs.cp(electronDist, runtime, { recursive: true })
    const resources = path.join(runtime, 'resources'), archive = path.join(resources, 'app.asar'), executable = path.join(runtime, 'electron.exe')
    await asar.createPackage(source, archive)
    const archives = {}
    for (const name of ['app.asar', 'default_app.asar']) archives[path.win32.join('resources', name)] = hash((await readAsarHeader(path.join(resources, name))).header)
    const original = await fs.readFile(executable)
    await fs.writeFile(executable, expectedRuntime(original, archives))
    await applyFuses(executable)
    const sentinel = path.join(base, 'executed.txt'), env = { ...process.env, APPDATA: home, LOCALAPPDATA: home, TEMP: home, TMP: home,
      TV_FIXTURE_HOME: home, TV_FIXTURE_SENTINEL: sentinel, ELECTRON_ENABLE_LOGGING: '1' }
    delete env.ELECTRON_RUN_AS_NODE; delete env.NODE_OPTIONS
    async function launch() {
      await fs.unlink(sentinel).catch(error => { if (error.code !== 'ENOENT') throw error })
      return new Promise((resolve, reject) => {
        const child = spawn(executable, ['--noerrdialogs', '--disable-gpu'], { cwd: runtime, env, windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] })
        let stderr = '', timedOut = false
        const timer = setTimeout(() => { timedOut = true; child.kill() }, 20000)
        child.stderr.on('data', chunk => { stderr = (stderr + chunk.toString()).slice(-2000) })
        child.on('error', error => { clearTimeout(timer); reject(error) })
        child.on('close', async (code, signal) => { clearTimeout(timer); const executed = await fs.access(sentinel).then(() => true, () => false); resolve({ code, signal, timedOut, executed, stderr }) })
      })
    }
    const good = await launch()
    assert.equal(good.timedOut, false); assert.equal(good.code, 0); assert.equal(good.executed, true)
    const bytes = await fs.readFile(archive), needle = Buffer.from(marker), offset = bytes.indexOf(needle)
    assert.ok(offset > 0 && offset === bytes.lastIndexOf(needle))
    bytes[offset] ^= 1; await fs.writeFile(archive, bytes)
    assert.equal(hash((await readAsarHeader(archive)).header), archives['resources\\app.asar'])
    const altered = await launch()
    assert.equal(altered.timedOut, false); assert.equal(altered.executed, false); assert.notEqual(altered.code, 0)
    await fs.writeFile(path.join(source, 'additional.txt'), 'a different fixture header')
    await asar.createPackage(source, archive)
    assert.notEqual(hash((await readAsarHeader(archive)).header), archives['resources\\app.asar'])
    const alteredHeader = await launch()
    assert.equal(alteredHeader.timedOut, false); assert.equal(alteredHeader.executed, false); assert.notEqual(alteredHeader.code, 0)
    console.log(JSON.stringify({ passed: true, isolatedFixture: true, unsignedRuntime: true, goodExit: good.code,
      alteredExit: altered.code, unchangedHeader: true, alteredPayloadBlocked: true, alteredHeaderBlocked: true, userDataChanges: 0 }))
  } finally {
    assert.equal(path.dirname(path.resolve(base)).toLowerCase(), parent.toLowerCase())
    assert.equal((await fs.realpath(base)).toLowerCase(), path.resolve(base).toLowerCase())
    assert.ok(path.basename(base).startsWith('tv-asar-integrity-fixture-'))
    await fs.rm(base, { recursive: true, force: true })
  }
}
main().catch(error => { console.error(error); process.exitCode = 1 })
