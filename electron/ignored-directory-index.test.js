const test = require('node:test')
const assert = require('node:assert/strict')
const path = require('node:path')
const { isIgnored, createIgnoredMatcher, prepareIgnoredExclusions, minimalIgnoredDirectories } = require('./file-operation-guard')
const { fileActionPolicy } = require('./file-action-policy')

function previous(directories, root) {
  return directories.filter((entry, i, all) => isIgnored(entry.path, [{ path: root }]) && !all.some((parent, j) => j !== i && isIgnored(entry.path, [parent]) && (!isIgnored(parent.path, [entry]) || j < i)))
}

test('Indexed ignored directories preserve exact nested, duplicate, root and sibling behavior', () => {
  const root = path.resolve('fixture-忽略'), parent = path.join(root, 'Folder'), nested = path.join(parent, '子目录')
  const dirs = [nested, path.join(root, 'folder-sibling'), parent, parent.toUpperCase(), path.join(root, 'alone'), path.join(path.dirname(root), 'outside')].map(path => ({ path }))
  for (const scope of [root, parent, nested, path.dirname(root), path.parse(root).root]) {
    const expected = previous(dirs, scope), actual = minimalIgnoredDirectories(dirs, scope)
    assert.deepEqual(actual, expected)
    const matcher = createIgnoredMatcher(actual)
    for (const target of [root, parent, nested, path.join(nested, 'x.tmp'), path.join(root, 'folder-sibling', 'x.tmp'), path.join(root, 'folder-sibling-extra', 'x.tmp'), path.join(root, 'free.tmp')]) {
      assert.equal(matcher(target), isIgnored(target, expected), `${scope} :: ${target}`)
    }
  }
  const rootMatcher = createIgnoredMatcher([{ path: path.parse(root).root }])
  assert.equal(rootMatcher(root), isIgnored(root, [{ path: path.parse(root).root }]))
})

test('Indexed matching agrees with the original across many overlapping paths', () => {
  const root = path.resolve('fixture-index'), dirs = []
  for (let i = 0; i < 180; i++) {
    const dir = path.join(root, `dir-${i}`)
    dirs.push({ path: path.join(dir, 'nested') }, { path: dir }, { path: dir.toUpperCase() + path.sep })
  }
  const expected = previous(dirs, root), actual = minimalIgnoredDirectories(dirs, root)
  assert.deepEqual(actual, expected)
  const matcher = createIgnoredMatcher(actual)
  for (let i = 0; i < 300; i++) for (const suffix of ['nested', 'nested-neighbour']) {
    const target = path.join(root, `dir-${i}`, suffix, 'cache.tmp')
    assert.equal(matcher(target), isIgnored(target, expected), target)
  }
})

test('Prepared exclusions match the original and retain an immutable per-operation snapshot', () => {
  const root = path.resolve('fixture-exclusions'), original = [{ path: path.join(root, 'Ignored') }, { path: path.join(root, 'single.tmp') }]
  const prepared = prepareIgnoredExclusions(original)
  assert.equal(prepareIgnoredExclusions(prepared), prepared, 'reuse only the same immutable snapshot')
  const targets = [root, original[0].path, path.join(original[0].path, 'nested', 'file.tmp'), path.join(root, 'ignored-sibling', 'file.tmp'), original[1].path]
  for (const target of targets) assert.equal(isIgnored(target, prepared), isIgnored(target, original), target)
  original[0].path = path.join(root, 'changed'); original.pop()
  assert.equal(isIgnored(path.join(root, 'Ignored', 'nested', 'file.tmp'), prepared), true)
  assert.equal(isIgnored(path.join(root, 'single.tmp'), prepared), true)
  assert.ok(Object.isFrozen(prepared)); assert.ok(Object.isFrozen(prepared[0]))
})

test('Prepared action policy matches unprepared Windows paths and handles changed or malformed lists', () => {
  const lists = [
    [{ path: 'D:\\Data\\Ignored' }, { path: 'D:\\Data\\single.jpg' }],
    [{ path: 'D:\\' }],
    [{ path: 'D:/Data/Mixed/../Case/' }, { path: 'D:\\Data\\Folder\\' }],
    [{ path: '\\\\server\\share\\folder' }],
    [{ path: '' }, { path: 'C:\\Windows' }]
  ]
  const targets = ['D:\\Data\\Ignored\\nested\\image.jpg', 'D:\\Data\\ignored-sibling\\image.jpg', 'D:\\Data\\single.jpg',
    'D:\\Data\\Case\\image.jpg', 'D:\\Data\\Folder\\child.jpg', 'D:\\Other\\image.jpg', 'C:\\Windows\\notepad.exe', '\\\\server\\share\\folder\\image.jpg']
  for (const exclusions of lists) {
    const prepared = prepareIgnoredExclusions(exclusions)
    for (const target of targets) {
      const item = { path: target, bytes: 12, mtimeMs: 123, kind: 'file' }
      assert.deepEqual(fileActionPolicy(item, { apps: [], exclusions: prepared }), fileActionPolicy(item, { apps: [], exclusions }), target)
    }
  }
  const mutable = [{ path: 'D:\\Other' }], item = { path: 'D:\\Data\\photo.jpg', bytes: 12, mtimeMs: 123, kind: 'file' }
  const snapshot = prepareIgnoredExclusions(mutable)
  assert.equal(fileActionPolicy(item, { apps: [], exclusions: mutable }).canDelete, true)
  mutable.push({ path: 'D:\\Data' })
  assert.equal(fileActionPolicy(item, { apps: [], exclusions: mutable }).canDelete, false)
  assert.equal(fileActionPolicy(item, { apps: [], exclusions: snapshot }).canDelete, true)
  const malformed = [{ path: 'D:\\Data' }, null], preparedMalformed = prepareIgnoredExclusions(malformed)
  assert.deepEqual(fileActionPolicy(item, { apps: [], exclusions: preparedMalformed }), fileActionPolicy(item, { apps: [], exclusions: malformed }))
  assert.throws(() => fileActionPolicy({ ...item, path: 'D:\\Other\\photo.jpg' }, { apps: [], exclusions: preparedMalformed }))
})
