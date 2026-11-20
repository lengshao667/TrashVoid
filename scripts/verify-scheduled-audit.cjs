const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { spawn } = require('node:child_process')
const root = path.resolve(__dirname, '..')
const executable = path.resolve(root, require('../package.json').build.electronDist, 'electron.exe')

async function verify(flag) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'tv-scheduled-audit-'))
  try {
    const env = { ...process.env, TV_AUDIT_TEST_ROOT: directory }
    delete env.ELECTRON_RUN_AS_NODE
    const result = await new Promise((resolve, reject) => {
      const child = spawn(executable, [path.join(__dirname, 'fixtures/scheduled-audit-main.cjs'), flag, 'C:'],
        { cwd: root, env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
      let output = ''
      child.stdout.on('data', data => { output += data }); child.stderr.on('data', data => { output += data })
      const timer = setTimeout(() => { child.kill(); reject(Error('Scheduled audit did not exit: ' + output.slice(-1000))) }, 60000)
      child.once('error', error => { clearTimeout(timer); reject(error) })
      child.once('close', code => { clearTimeout(timer); resolve({ code, output }) })
    })
    assert.equal(result.code, 0, result.output.slice(-1500))
    const report = JSON.parse(await fs.readFile(path.join(directory, 'result.json'), 'utf8'))
    assert.deepEqual({ windows: report.windows, deletes: report.deletes, cleanedBytes: report.cleanedBytes }, { windows: 0, deletes: 0, cleanedBytes: 0 })
    assert.equal(report.status, 'audited')
    assert.equal(report.version, 2)
    assert.equal(report.fileBytes, 3 * 1024 * 1024)
    assert.ok(report.rows > 0, 'the isolated old temp file must reach the saved review')
    return { flag, ...report }
  } finally {
    assert.ok(path.resolve(directory).startsWith(path.join(os.tmpdir(), 'tv-scheduled-audit-')))
    await fs.rm(directory, { recursive: true, force: true })
  }
}
;(async () => {
  const runs = []
  for (const flag of ['--scheduled-audit', '--scheduled-clean']) runs.push(await verify(flag))
  console.log(JSON.stringify({ passed: true, runs }))
})().catch(error => { console.error(error); process.exitCode = 1 })
