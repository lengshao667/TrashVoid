const test = require('node:test')
const assert = require('node:assert/strict')
const grouping = import('../src/utils/search-groups.mjs')
const file = (id, path, bytes = 10) => ({ id, path, bytes, kind: 'file', name: path.split('\\').at(-1) })

test('Same names at different paths survive; duplicate full paths ignore slash direction and case', async () => {
  const { groupSearchResults } = await grouping
  const groups = groupSearchResults([file('a', 'D:\\one\\same.txt'), file('b', 'D:\\two\\same.txt'), file('dup', 'd:/ONE/same.txt')])
  assert.equal(groups.length, 2)
  assert.equal(groups.flatMap(group => group.items).length, 2)
  assert.equal(groups.reduce((sum, group) => sum + group.fileBytes, 0), 20)
})

test('Applications contain nested matches only within their directory boundary, without double counting app size', async () => {
  const { groupSearchResults } = await grouping
  const app = { id: 'app', kind: 'software', name: 'Editor', path: 'D:\\Apps\\Editor\\editor.exe', location: 'D:\\Apps\\Editor', bytes: 1000 }
  const groups = groupSearchResults([app, file('nested', 'D:\\Apps\\Editor\\data\\same.txt', 30),
    file('direct', 'D:\\Apps\\Editor\\same.txt', 20), file('outside', 'D:\\Apps\\EditorPlus\\same.txt', 10),
    file('exe', 'd:/apps/editor/editor.exe', 500)])
  const group = groups.find(g => g.apps)
  assert.equal(group.files, 2)
  assert.equal(group.apps, 1)
  assert.equal(group.fileBytes, 50)
  assert.equal(group.items[0].id, 'app')
  assert.equal(groups.length, 2)
  assert.equal(groups.find(g => !g.apps).items[0].id, 'outside')
})

test('Nested app registrations choose the deepest root; shared roots keep all application rows', async () => {
  const { groupSearchResults } = await grouping
  const apps = [{ id: 'a', kind: 'software', name: 'Suite', path: 'D:\\Apps\\Suite', bytes: 1000 },
    { id: 'b', kind: 'software', name: 'Tool', path: 'D:\\Apps\\Suite\\Tool\\tool.exe', bytes: 100 },
    { id: 'c', kind: 'software', name: 'Helper', path: 'D:\\Apps\\Suite\\Tool\\helper.exe', bytes: 80 }]
  const groups = groupSearchResults([...apps, file('f', 'D:\\Apps\\Suite\\Tool\\data\\file.bin')])
  const nested = groups.find(g => g.files)
  assert.equal(nested.apps, 2)
  assert.equal(nested.fileBytes, 10)
  assert.equal(groups.flatMap(g => g.items).length, 4)
})

test('Shortcuts and broad registration roots never claim all Desktop or Downloads files', async () => {
  const { groupSearchResults } = await grouping
  const items = [{ id: 'shortcut', name: 'Editor', kind: 'software', path: 'C:\\Users\\u\\Desktop\\Editor.lnk' },
    { id: 'broad', name: 'Tool', kind: 'software', location: 'D:\\Downloads', path: 'D:\\Downloads\\Tool.exe' },
    file('desktop', 'C:\\Users\\u\\Desktop\\photo.jpg'), file('download', 'D:\\Downloads\\notes.txt')]
  const groups = groupSearchResults(items)
  assert.ok(groups.filter(g => g.apps).every(g => g.files === 0))
  assert.equal(groups.reduce((sum, g) => sum + g.files, 0), 2)
})

test('Unknown sizes sort last in either direction and totals only count known matching file sizes', async () => {
  const { groupSearchResults } = await grouping
  const items = [file('large', 'D:\\Large\\a', 100), file('small', 'D:\\Small\\b', 5),
    file('unknown', 'D:\\Unknown\\c', null), file('known', 'D:\\Large\\d', null)]
  for (const ascending of [true, false]) {
    const groups = groupSearchResults(items, { ascending })
    assert.equal(groups.at(-1).name, 'Unknown')
    assert.equal(groups.find(g => g.name === 'Large').fileBytes, 100)
    assert.equal(groups.find(g => g.name === 'Large').unknownFiles, 1)
  }
})

test('A search term merges all nested matches into the first matching ancestor folder', async () => {
  const { groupSearchResults } = await grouping
  const items = [file('plugin', 'C:\\Users\\u\\.codex\\plugins\\.plugin-appserver\\codex.exe', 30),
    file('sandbox', 'C:\\Users\\u\\.codex\\.sandbox-bin\\codex.exe', 20),
    file('nested', 'C:\\Users\\u\\.codex\\plugins\\codex-tools\\other.bin', 10)]
  const groups = groupSearchResults(items, { query: 'CODEX' })
  assert.equal(groups.length, 1)
  assert.equal(groups[0].name, '.codex')
  assert.equal(groups[0].path, 'C:\\Users\\u\\.codex')
  assert.equal(groups[0].files, 3)
  assert.equal(groups[0].fileBytes, 60)
})

test('Equal folder names at different locations remain separate and filename-only matches use their own parent', async () => {
  const { groupSearchResults } = await grouping
  const groups = groupSearchResults([file('c', 'C:\\Users\\u\\.codex\\one\\codex.exe'),
    file('d', 'D:\\Backup\\.codex\\two\\codex.exe'), file('download', 'D:\\Downloads\\codex.exe')], { query: 'codex' })
  assert.equal(groups.length, 3)
  assert.equal(groups.filter(group => group.name === '.codex').length, 2)
  assert.ok(groups.some(group => group.path === 'D:\\Downloads'))
})

test('Queried ancestors also unite nested application rows, and complete path queries keep that exact scope', async () => {
  const { groupSearchResults } = await grouping
  const root = 'C:\\Users\\u\\.codex'
  const app = { id: 'app', kind: 'software', path: root + '\\tools\\codex.exe', location: root + '\\tools', name: 'Codex', bytes: 1000 }
  for (const query of ['codex', '"' + root + '"']) {
    const groups = groupSearchResults([app, file('f', root + '\\.sandbox-bin\\codex.exe', 10)], { query })
    assert.equal(groups.length, 1)
    assert.equal(groups[0].path, root)
    assert.equal(groups[0].apps, 1)
    assert.equal(groups[0].fileBytes, 10)
  }
})
