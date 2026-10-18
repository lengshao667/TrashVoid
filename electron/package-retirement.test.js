const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const path = require('node:path')
const os = require('node:os')
const { assertControlledArchiveFiles } = require('../scripts/verify-package-content.cjs')
const builder = path.dirname(require.resolve('electron-builder'))
const lib = path.dirname(require.resolve('app-builder-lib', { paths: [builder] }))
const asar = require(require.resolve('@electron/asar', { paths: [lib] }))
const expected = ['electron/main.js', 'dist/index.html', 'dist/assets/new.js']
async function fixture(t, extra = [], omitted = []) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'trashvoid-package-retirement-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  const source = path.join(root, 'source'), archive = path.join(root, 'fixture.asar')
  for (const filename of [...expected.filter(name => !omitted.includes(name)), ...extra]) {
    await fs.mkdir(path.dirname(path.join(source, filename)), { recursive: true })
    await fs.writeFile(path.join(source, filename), 'fixture')
  }
  await asar.createPackage(source, archive)
  return archive
}
test('current archive files match exactly while ordinary runtime dependencies stay allowed', async t => {
  const archive = await fixture(t, ['node_modules/runtime/index.js'])
  assert.doesNotThrow(() => assertControlledArchiveFiles(archive, expected))
})
test('leftover renderer chunks and obsolete backend functions fail package verification', async t => {
  for (const old of ['dist/assets/old-ui.js', 'electron/old-feature.js', 'electron/accidentally-shipped.test.js']) {
    const archive = await fixture(t, [old])
    assert.throws(() => assertControlledArchiveFiles(archive, expected), /obsolete or missing/)
  }
})
test('missing current renderer code cannot pass as a valid package', async t => {
  const archive = await fixture(t, [], ['dist/assets/new.js'])
  assert.throws(() => assertControlledArchiveFiles(archive, expected), /obsolete or missing/)
})
