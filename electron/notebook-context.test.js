const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { contextFor } = require('./file-context')
const { createFileInspector } = require('./file-inspector')
const { publicFeatures } = require('./ai-features')
const { rankSearchResults, searchQuery } = require('./web-search')

test('An exact Jupyter checkpoint directory keeps its compound identity, not a generic training word', () => {
  for (const target of ['D:\\PrivateResearch\\.ipynb_checkpoints', 'C:\\Users\\private-user\\AppData\\Local\\Temp\\.ipynb_checkpoints']) {
    const features = publicFeatures(target, { type: 'folder' })
    assert.equal(features.software, 'Jupyter'); assert.equal(features.kind, 'development-data'); assert.equal(features.preserve, true)
    assert.deepEqual(features.publicNameClues, ['.ipynb_checkpoints'])
    assert.match(features.localDescription, /笔记本.*历史副本/)
    assert.doesNotMatch(JSON.stringify(features), /PrivateResearch|private-user/)
    assert.match(searchQuery(features), /Jupyter.*\.ipynb_checkpoints/)
    const generic = rankSearchResults([{ title: 'Checkpoints', domain: 'palantir.com', url: 'https://www.palantir.com/docs/foundry/checkpoints', snippet: 'Checkpoints preserve workflow execution state.' }], features)
    assert.equal(generic[0].relevance, 'unverified')
    const exact = rankSearchResults([{ title: 'Jupyter file checkpoints', domain: 'github.com', url: 'https://github.com/jupyter-server/jupyter_server/blob/main/jupyter_server/services/contents/filecheckpoints.py', snippet: 'Jupyter uses .ipynb_checkpoints for stored notebook copies.' }], features)
    assert.equal(exact[0].relevance, 'identity-match'); assert.equal(exact[0].officialSource, true)
  }
})

test('Generic or lookalike checkpoint names do not identify Jupyter', () => {
  for (const name of ['checkpoints', 'private.ipynb_checkpoints', '.ipynb_checkpoints_old', 'my.ipynb_checkpoints-data']) {
    assert.notEqual(contextFor('D:\\PublicFixture\\' + name, 'folder').owner, 'Jupyter')
  }
  assert.notEqual(contextFor('D:\\PublicFixture\\.ipynb_checkpoints', 'file').owner, 'Jupyter')
})

test('Notebook checkpoint copies remain protected even inside a temporary test directory', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'tv-notebook-context-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  const directory = path.join(root, '.ipynb_checkpoints')
  await fs.mkdir(directory)
  const file = path.join(directory, 'private-notebook-checkpoint.ipynb')
  await fs.writeFile(file, '{"cells":[],"metadata":{},"nbformat":4,"nbformat_minor":5}')
  const inspector = createFileInspector()
  for (const target of [directory, file]) {
    const result = await inspector.inspect(target)
    assert.equal(result.canDelete, false); assert.match(result.what, /Jupyter|笔记本/)
  }
})
