const fs = require('node:fs/promises')
const path = require('node:path')
const os = require('node:os')
const { _electron } = require(process.env.PLAYWRIGHT_MODULE || 'C:/Users/qsrgu/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright')
async function main() {
  const output = await fs.mkdtemp(path.join(os.tmpdir(), 'trashvoid-icon-diagnostic-'))
  const dataPath = path.join(output, 'user-data'), resultPath = path.join(output, 'result.json')
  const env = { ...process.env, TV_ICON_DIAGNOSTIC_DATA: dataPath, TV_ICON_DIAGNOSTIC_RESULT: resultPath }
  delete env.ELECTRON_RUN_AS_NODE
  let instance
  try {
    instance = await _electron.launch({ executablePath: path.resolve(require('../package.json').build.electronDist, 'electron.exe'),
      args: [path.resolve('scripts/fixtures/application-icon-diagnostic-main.cjs')], env })
    const deadline = Date.now() + 90000
    while (Date.now() < deadline) {
      try {
        const result = JSON.parse(await fs.readFile(resultPath, 'utf8'))
        console.log(JSON.stringify({ ...result, output }))
        if (result.total && result.withIcon === 0) process.exitCode = 1
        return
      } catch (error) { if (error.code !== 'ENOENT' && !(error instanceof SyntaxError)) throw error }
      await new Promise(resolve => setTimeout(resolve, 100))
    }
    throw Error('图标诊断超过 90 秒未完成。')
  } finally { if (instance) await instance.close() }
}
main().catch(error => { console.error(error.message); process.exitCode = 1 })
