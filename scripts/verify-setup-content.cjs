const fs = require('node:fs')
const path = require('node:path')
const assert = require('node:assert/strict')
const { createHash } = require('node:crypto')
const { spawn } = require('node:child_process')
const { verifyPackageContent } = require('./verify-package-content.cjs')

async function embeddedHash(seven, setup, filename) {
  // Read archive members to a hash stream; never run or install the setup.
  const child = spawn(seven, ['x', '-so', setup, filename], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
  const hash = createHash('sha256')
  let bytes = 0, errorText = ''
  const timer = setTimeout(() => child.kill(), 120000)
  child.stdout.on('data', chunk => { bytes += chunk.length; if (bytes > 512 * 1024 ** 2) child.kill(); else hash.update(chunk) })
  child.stderr.on('data', chunk => { errorText += chunk.toString(); if (errorText.length > 8192) child.kill() })
  try {
    await new Promise((resolve, reject) => {
      child.on('error', reject)
      child.on('close', code => code === 0 && bytes > 0 && bytes <= 512 * 1024 ** 2 ? resolve() : reject(Error('Installer member could not be read: ' + filename + ' ' + errorText)))
    })
    return { bytes, sha256: hash.digest('hex') }
  } finally { clearTimeout(timer) }
}

async function run() {
  const [setup, directory] = process.argv.slice(2)
  if (!path.isAbsolute(setup || '') || !path.isAbsolute(directory || '')) throw Error('Pass explicit setup and verified unpacked runtime paths')
  const handle = fs.openSync(setup, 'r'), header = Buffer.alloc(2)
  try { fs.readSync(handle, header, 0, 2, 0) } finally { fs.closeSync(handle) }
  assert.equal(header.toString(), 'MZ', 'Setup must be a Windows executable')
  const builder = path.dirname(require.resolve('electron-builder'))
  const lib = path.dirname(require.resolve('app-builder-lib/package.json', { paths: [builder] }))
  const seven = await require(path.join(lib, 'out/toolsets/7zip.js')).getPath7za()
  const archive = path.join(directory, 'resources/app.asar')
  const verified = verifyPackageContent(archive)
  for (const filename of ['resources/app.asar', 'TrashVoid.exe']) {
    const embedded = await embeddedHash(seven, setup, filename)
    const expected = fs.readFileSync(path.join(directory, filename))
    assert.equal(embedded.bytes, expected.length)
    assert.equal(embedded.sha256, createHash('sha256').update(expected).digest('hex'), 'Installer contains a stale member: ' + filename)
  }
  console.log(JSON.stringify({ passed: true, installerExecuted: false, matchedFiles: verified.matchedFiles, archiveSha256: verified.sha256, setup }))
}
run().catch(error => { console.error(error.message); process.exitCode = 1 })
