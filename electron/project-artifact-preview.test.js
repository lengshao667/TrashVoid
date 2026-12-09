const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { scanProjectArtifacts } = require('./project-artifact-preview')
const { diagnosticPromptLines } = require('./ai-junk-diagnostics')

async function setup(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'tv-project-preview-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  async function add(...parts) {
    const file = path.join(root, ...parts)
    await fs.mkdir(path.dirname(file), { recursive: true })
    await fs.writeFile(file, 'fixture')
    return file
  }
  return { root, add }
}
test('project preview detects only known artifact folders at the selected project root', async t => {
  const { root, add } = await setup(t)
  await add('package.json')
  await add('vite.config.ts')
  await add('Cargo.toml')
  await add('node_modules', 'package', 'fixture.js')
  await add('dist', 'fixture.html')
  await add('.next', 'unknown')
  await add('subfolder', 'node_modules', 'not-in-scope')
  const excluded = await add('node_modules', 'local-notes')
  await add('target', 'debug', '.git')
  const rows = await scanProjectArtifacts(root, { exclusions: [{ path: excluded }], checkUntracked: async () => true })
  assert.equal(rows.partial, true)
  assert.deepEqual(rows.rows.map(x => [x.name, x.fileCount]), [['node_modules', 1], ['dist', 1]])
  assert.doesNotMatch(diagnosticPromptLines(rows.rows).join(' '), /tv-project-preview|fixture\.js|local-notes/)
  assert.equal(await fs.readFile(excluded, 'utf8'), 'fixture')
  const tracked = await scanProjectArtifacts(root, { checkUntracked: async (_, dir) => dir !== 'dist' })
  assert.ok(!tracked.rows.some(x => x.name === 'dist'))
})

test('rejects a drive root and does not follow a redirected artifact directory', async t => {
  const { root, add } = await setup(t)
  const other = await add('other', 'fixture.js')
  await add('package.json')
  await fs.symlink(path.dirname(other), path.join(root, 'node_modules'), 'junction')
  assert.deepEqual((await scanProjectArtifacts(root)).rows, [])
  await assert.rejects(scanProjectArtifacts(path.parse(root).root), /项目的根目录/)
})
