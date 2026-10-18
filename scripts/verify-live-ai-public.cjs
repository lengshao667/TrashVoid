const fs = require('node:fs/promises')
const path = require('node:path')
const os = require('node:os')
const { _electron } = require(process.env.PLAYWRIGHT_MODULE || 'C:/Users/qsrgu/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright')

async function run() {
  if (!['--execute-public-live', '--finish-public-live'].includes(process.argv[2]) || !path.isAbsolute(process.argv[3] || '')) {
    throw Error('Paid live test requires --execute-public-live and an explicit existing config path')
  }
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'tv-live-ai-public-'))
  // Windows v10 ciphertext depends on the profile's DPAPI-wrapped key.
  // Copy only encrypted key metadata, never decrypted secrets or browsing state.
  const localState = JSON.parse(await fs.readFile(path.join(path.dirname(process.argv[3]), 'Local State'), 'utf8'))
  const userData = path.join(root, 'electron-user-data')
  await fs.mkdir(userData)
  await fs.writeFile(path.join(userData, 'Local State'), JSON.stringify({ os_crypt: localState.os_crypt }), { flag: 'wx', mode: 0o600 })
  const env = { ...process.env, TV_PUBLIC_AI_TEST_ROOT: root, TV_PUBLIC_AI_CONFIG: process.argv[3] }
  if (process.argv[2] === '--finish-public-live') {
    if (!path.isAbsolute(process.argv[4] || '')) throw Error('Finishing requires the previous public report')
    env.TV_PUBLIC_AI_REPLAY_REPORT = process.argv[4]
  } else delete env.TV_PUBLIC_AI_REPLAY_REPORT
  delete env.ELECTRON_RUN_AS_NODE
  let electron
  try {
    electron = await _electron.launch({ executablePath: path.resolve(require('../package.json').build.electronDist, 'electron.exe'),
      args: [path.resolve('scripts/fixtures/live-ai-public-main.cjs')], env })
    const report = await electron.evaluate(() => global.publicLiveAiRun)
    const reportFile = path.join(root, 'report.json')
    await fs.writeFile(reportFile, JSON.stringify(report, null, 2))
    console.log(JSON.stringify({ ...report, reportFile }))
    if (!report.passed) process.exitCode = 1
  } finally {
    if (electron) await electron.close()
    await fs.unlink(path.join(userData, 'Local State')).catch(error => { if (error.code !== 'ENOENT') throw error })
  }
}
run().catch(error => { console.error(error.message); process.exitCode = 1 })
