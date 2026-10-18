const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const path = require('node:path')
const os = require('node:os')
const { sourceVersion } = require('../scripts/source-version.cjs')
test('renderer version includes source, images, shared wording, build settings and dependencies', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'trashvoid-source-version-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  const files = ['src/App.vue', 'src/image.png', 'package.json', 'vite.config.js', 'scripts/source-version.cjs', 'electron/plain-language-terms.json', 'electron/desktop-security.js']
  for (const filename of files) { await fs.mkdir(path.dirname(path.join(root, filename)), { recursive: true }); await fs.writeFile(path.join(root, filename), 'fixture') }
  const original = sourceVersion(root)
  assert.match(original, /^[a-f0-9]{64}$/)
  for (const filename of files) {
    await fs.writeFile(path.join(root, filename), 'updated')
    assert.notEqual(sourceVersion(root), original, filename)
    await fs.writeFile(path.join(root, filename), 'fixture')
  }
  assert.equal(sourceVersion(root), original)
})
