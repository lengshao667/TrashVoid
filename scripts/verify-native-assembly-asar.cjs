const fs = require('node:fs/promises'), os = require('node:os'), path = require('node:path')
const assert = require('node:assert/strict'), { spawn } = require('node:child_process')

async function child(archive, base) {
  const cp = require('node:child_process'), actualSpawn = cp.spawn
  let sentAssembly = false, sentProbeAssembly = false
  cp.spawn = (...args) => {
    const process = actualSpawn(...args), write = process.stdin.write.bind(process.stdin)
    const options = args[1], script = options?.includes('-EncodedCommand') ? Buffer.from(options[options.indexOf('-EncodedCommand') + 1], 'base64').toString('utf16le') : ''
    process.stdin.write = (data, ...rest) => {
      const parts = String(data).split('\n')
      if (parts.length >= 3 && parts[1].length > 1000) sentAssembly = true
      if (script.includes('TvStorageAttributeProbe') && script.includes('[Reflection.Assembly]::Load') && parts[0].length > 1000) sentProbeAssembly = true
      return write(data, ...rest)
    }
    return process
  }
  const scanner = require(path.join(archive, 'native-index-scan.js'))
  const root = path.join(base, 'fixture'), filename = path.join(base, 'index.sqlite')
  await fs.mkdir(root); await fs.writeFile(path.join(root, 'sample.txt'), 'sample')
  const state = await scanner.scanNativeIndex(root, filename, { initial: await fs.lstat(root, { bigint: true }) })
  assert.equal(state.files, 1); assert.equal(state.partial, false); assert.equal(sentAssembly, true)
  const probe = require(path.join(archive, 'file-storage-state.js'))
  const [row] = await probe.readWindowsPathStates([path.join(root, 'sample.txt')])
  assert.equal(row.state, 'local'); assert.equal(sentProbeAssembly, true)
  console.log(JSON.stringify({ passed: true, readCompiledAssemblyFromAsar: true, readCompiledProbeFromAsar: true, scannedOwnFixture: true }))
}

async function main() {
  if (process.argv[2] === '--child') return child(process.argv[3], process.argv[4])
  const builder = path.dirname(require.resolve('electron-builder'))
  const asar = require(require.resolve('@electron/asar', { paths: [builder] }))
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'tv-native-asar-'))
  try {
    const archive = path.join(base, 'fixture.asar')
    await asar.createPackage(path.resolve(__dirname, '../electron'), archive)
    const electron = path.resolve(__dirname, '../node_modules/electron/dist/electron.exe')
    await new Promise((resolve, reject) => {
      const process = spawn(electron, [__filename, '--child', archive, base], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], env: { ...global.process.env, ELECTRON_RUN_AS_NODE: '1' } })
      let output = '', error = ''
      process.stdout.on('data', value => { output += value }); process.stderr.on('data', value => { error += value })
      process.on('error', reject); process.on('close', code => { if (code) reject(Error(error)); else { console.log(output.trim()); resolve() } })
    })
  } finally {
    assert.equal(path.dirname(base), os.tmpdir()); assert.ok(path.basename(base).startsWith('tv-native-asar-'))
    await fs.rm(base, { recursive: true, force: true })
  }
}
main().catch(error => { console.error(error); process.exitCode = 1 })
