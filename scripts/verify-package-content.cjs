const fs = require('node:fs')
const path = require('node:path')
const { createHash } = require('node:crypto')
const assert = require('node:assert/strict')
const builder = path.dirname(require.resolve('electron-builder'))
const lib = path.dirname(require.resolve('app-builder-lib', { paths: [builder] }))
const asar = require(require.resolve('@electron/asar', { paths: [lib] }))
const archive = process.argv[2]
if (!archive || !path.isAbsolute(archive)) throw Error('Pass an absolute app.asar path')
const root = path.resolve(__dirname, '..')
const files = []
function walk(relative) {
  for (const item of fs.readdirSync(path.join(root, relative), { withFileTypes: true })) {
    const name = path.posix.join(relative, item.name)
    if (item.isDirectory()) walk(name)
    else if (item.isFile() && !name.endsWith('.test.js')) files.push(name)
  }
}
walk('electron'); walk('dist'); files.push('package.json')
for (const file of files) {
  const packaged = asar.extractFile(archive, path.normalize(file))
  const source = fs.readFileSync(path.join(root, file))
  if (file === 'package.json') {
    const a = JSON.parse(packaged), b = JSON.parse(source)
    assert.equal(a.main, b.main); assert.equal(a.version, b.version); assert.equal(a.name, b.name)
  } else assert.ok(packaged.equals(source), 'Packaged content differs: ' + file)
}
assert.equal(asar.listPackage(archive).some(file => file.endsWith('.test.js') && /^[/\\]electron[/\\]/.test(file)), false)
console.log(JSON.stringify({ matchedFiles: files.length, archive, sha256: createHash('sha256').update(fs.readFileSync(archive)).digest('hex') }))
