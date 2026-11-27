const fs = require('node:fs')
const path = require('node:path')
const { createHash } = require('node:crypto')
const assert = require('node:assert/strict')
const builder = path.dirname(require.resolve('electron-builder'))
const lib = path.dirname(require.resolve('app-builder-lib', { paths: [builder] }))
const asar = require(require.resolve('@electron/asar', { paths: [lib] }))
const { sourceVersion } = require('./source-version.cjs')
function assertControlledArchiveFiles(archive, expected) {
  const actual = []
  for (const entry of asar.listPackage(archive)) {
    const filename = entry.replace(/\\/g, '/').replace(/^\/+/, '')
    if (!/^(?:electron|dist|scripts)\//u.test(filename)) continue
    const stat = asar.statFile(archive, path.normalize(filename), false)
    assert.ok(!stat.link, 'Controlled program path is redirected: ' + filename)
    if (!stat.files) actual.push(filename)
  }
  assert.deepEqual(actual.sort(), expected.filter(name => /^(?:electron|dist|scripts)\//u.test(name)).sort(), 'Package contains obsolete or missing program files')
}
function verifyPackageContent(archive) {
  if (!archive || !path.isAbsolute(archive)) throw Error('Pass an absolute app.asar path')
  const root = path.resolve(__dirname, '..'), files = []
  function walk(relative) {
    for (const item of fs.readdirSync(path.join(root, relative), { withFileTypes: true })) {
      const name = path.posix.join(relative, item.name)
      if (item.isDirectory()) walk(name)
      else if (item.isFile() && !name.endsWith('.test.js')) files.push(name)
    }
  }
  walk('electron'); walk('dist'); files.push('package.json',
    'scripts/temp-artifacts.cjs', 'scripts/delivery-state.cjs', 'scripts/recycle-temp-artifact.ps1')
  assertControlledArchiveFiles(archive, files)
  const stamp = JSON.parse(asar.extractFile(archive, path.normalize('dist/source-version.json')))
  assert.equal(stamp.sourceVersion, sourceVersion(root), 'Renderer was built from stale source; rebuild before packaging')
  for (const file of files) {
    const packaged = asar.extractFile(archive, path.normalize(file))
    const source = fs.readFileSync(path.join(root, file))
    if (file === 'package.json') {
      const a = JSON.parse(packaged), b = JSON.parse(source)
      assert.equal(a.main, b.main); assert.equal(a.version, b.version); assert.equal(a.name, b.name)
    } else assert.ok(packaged.equals(source), 'Packaged content differs: ' + file)
  }
  return { matchedFiles: files.length, archive, sha256: createHash('sha256').update(fs.readFileSync(archive)).digest('hex') }
}
if (require.main === module) console.log(JSON.stringify(verifyPackageContent(process.argv[2])))
module.exports = { assertControlledArchiveFiles, verifyPackageContent }
