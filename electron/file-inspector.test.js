const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const path = require('node:path')
const { createFileInspector } = require('./file-inspector')

async function fixture(t) {
  // Deletion-permission tests must stay outside Windows Temp, which is intentionally protected.
  const root = await fs.mkdtemp(path.join(process.cwd(), '.trashvoid-inspect-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  const file = path.join(root, 'notes.txt')
  await fs.writeFile(file, 'hello')
  return { root, file }
}

test('Tiny files and folders can be explained without a full scan or size threshold', async t => {
  const { file, root } = await fixture(t)
  const inspector = createFileInspector()
  const result = await inspector.inspect(`"${file}"`, 1)
  assert.equal(result.bytes, 5)
  assert.match(result.what, /文档|文本/)
  assert.notEqual(result.risk, 'safe')
  assert.equal((await inspector.inspect(root, 1)).kind, 'folder')
  assert.equal((await inspector.inspect(root, 1)).canDelete, false)
  await assert.rejects(inspector.inspect('notes.txt', 1), /完整路径/)
})

test('Manual recycling requires an unexpired owner-bound analysis and rechecks file changes', async t => {
  const { file } = await fixture(t)
  const trashed = []
  let clock = 1000
  const inspector = createFileInspector({ now: () => clock, trashItem: async p => trashed.push(p) })
  let item = await inspector.inspect(file, 1)
  assert.equal(item.canDelete, true)
  await assert.rejects(inspector.trash(item.id, 2), /失效/)
  await fs.appendFile(file, 'changed')
  await assert.rejects(inspector.trash(item.id, 1), /变化/)
  item = await inspector.inspect(file, 1)
  clock += 11 * 60 * 1000
  await assert.rejects(inspector.trash(item.id, 1), /失效/)
  item = await inspector.inspect(file, 1)
  await inspector.trash(item.id, 1)
  assert.deepEqual(trashed, [file])
  await assert.rejects(inspector.trash(item.id, 1), /失效/)
})

test('Ignored files, executables and linked paths never acquire deletion permission', async t => {
  const { root, file } = await fixture(t)
  let ignored = []
  const inspector = createFileInspector({ exclusions: async () => ignored, trashItem: async () => assert.fail('must not delete') })
  const item = await inspector.inspect(file, 1)
  ignored = [{ path: file }]
  await assert.rejects(inspector.trash(item.id, 1), /忽略/)
  assert.equal((await inspector.inspect(file, 1)).canDelete, false)
  const executable = path.join(root, 'Steam.exe')
  await fs.writeFile(executable, 'test fixture, not an executable')
  const program = await inspector.inspect(executable, 1)
  assert.equal(program.label, '游戏平台')
  assert.equal(program.canDelete, false)
  const linked = path.join(root, 'linked')
  await fs.symlink(root, linked, 'junction')
  assert.equal((await inspector.inspect(path.join(linked, 'notes.txt'), 1)).canDelete, false)
})

test('Grouping retains every item and never merges different safety levels', async () => {
  const { summarizeCleanup } = await import('../src/utils/space-summary.mjs')
  const entries = [
    { id: 'a', ruleId: 'cache', bytes: 10, risk: 'safe' },
    { id: 'b', ruleId: 'cache', bytes: 20, risk: 'safe' },
    { id: 'c', ruleId: 'cache', bytes: 40, risk: 'forbidden' }
  ]
  const groups = summarizeCleanup([{ key: 'safe', items: entries }])
  assert.equal(groups.length, 2)
  assert.deepEqual(groups.map(g => g.bytes), [40, 30])
  assert.deepEqual(groups.find(g => g.risk === 'safe').items.map(i => i.id), ['a', 'b'])
  const software = summarizeCleanup([{ key: 'forbidden', items: [{ id: 'software', name: 'Steam', what: 'Steam 是游戏平台。', plainSummary: 'Steam 是游戏平台。' }] }])[0]
  assert.equal(software.name, 'Steam')
  assert.equal(software.summary, 'Steam 是游戏平台。')
})
