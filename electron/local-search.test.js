const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { validateSearchDeletion, searchLocal, normalizeSearchOptions, resolveSearchInput } = require('./local-search')
const { measureSoftwareDirectory } = require('./software-catalog')
test('Search deletion rejects protected, changed and ignored files', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'trashvoid-search-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  const target = path.join(root, 'example.txt')
  await fs.writeFile(target, 'example')
  const stat = await fs.stat(target)
  const item = { path: target, kind: 'file', canDelete: true, bytes: stat.size, mtimeMs: stat.mtimeMs }
  assert.equal(await validateSearchDeletion(item, []), target)
  await assert.rejects(validateSearchDeletion({ ...item, canDelete: false }, []))
  await assert.rejects(validateSearchDeletion(item, [{ path: root }]))
  await fs.appendFile(target, 'changed')
  await assert.rejects(validateSearchDeletion(item, []))
})

async function searchFixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'trashvoid-search-fixture-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  const roots = ['drive-a', 'drive-b'].map(name => path.join(root, name))
  await Promise.all(roots.map(p => fs.mkdir(p)))
  return roots
}

test('Path resolution narrows only absolute paths within the selected scope', async t => {
  const roots = await searchFixture(t)
  const target = path.join(roots[0], '文件.txt')
  await fs.writeFile(target, 'test')
  assert.deepEqual((await resolveSearchInput(roots, '  needle  ')).searchRoots, roots)
  assert.deepEqual((await resolveSearchInput(roots, `"${roots[0]}"`)).searchRoots, [roots[0]])
  assert.deepEqual((await resolveSearchInput(roots, target)).searchRoots, [target])
  await assert.rejects(resolveSearchInput([roots[0]], path.join(roots[1], 'file')), /所选磁盘/)
  await assert.rejects(resolveSearchInput(roots, path.join(roots[0], 'missing')), /找不到/)
  await assert.rejects(resolveSearchInput(roots, 'x'.repeat(2001)), /2000/)
})

test('Absolute search does not follow an intermediate junction outside the scope', { skip: process.platform !== 'win32' }, async t => {
  const roots = await searchFixture(t)
  const target = path.join(roots[1], 'outside.txt')
  const link = path.join(roots[0], 'link')
  await fs.writeFile(target, 'untouched')
  await fs.symlink(roots[1], link, 'junction')
  const viaLink = path.join(link, 'outside.txt')
  const lstat = fs.lstat
  let targetRead = false
  t.mock.method(fs, 'lstat', (value, ...args) => { if (value === viaLink) targetRead = true; return lstat(value, ...args) })
  await assert.rejects(resolveSearchInput([roots[0]], viaLink), /链接/)
  assert.equal(targetRead, false)
  assert.equal(await fs.readFile(target, 'utf8'), 'untouched')
})

test('Search visits all selected roots and custom directories, with adjustable file size', async t => {
  const roots = await searchFixture(t)
  await fs.mkdir(path.join(roots[1], '自建资料'))
  const small = path.join(roots[0], 'needle-small.txt')
  const large = path.join(roots[1], '自建资料', 'needle-large.txt')
  await fs.writeFile(small, Buffer.alloc(64))
  await fs.writeFile(large, Buffer.alloc(512))
  const noCatalog = { listSoftware: async () => [] }
  const streamed = []
  let result = await searchLocal(roots, 'needle', new AbortController().signal, p => streamed.push(...p.items),
    { minFileMB: 0, kind: 'file' }, noCatalog)
  assert.deepEqual(result.items.map(i => i.path), [large, small])
  assert.equal(streamed.length, 2)
  assert.equal(result.partial, false)
  result = await searchLocal(roots, 'needle', undefined, undefined, { minFileMB: 128 / 1024 ** 2, kind: 'file' }, noCatalog)
  assert.deepEqual(result.items.map(i => i.path), [large])
  assert.equal(result.filteredBySize, 1)
  result = await searchLocal([roots[0]], '', undefined, undefined, { minFileMB: 0, kind: 'file' }, noCatalog)
  assert.deepEqual(result.items.map(i => i.path), [small])
})

test('Software search measures its directory and includes registry-only apps on selected drives', async t => {
  const roots = await searchFixture(t)
  const programRoot = path.join(roots[0], 'Example')
  await fs.mkdir(programRoot)
  const executable = path.join(programRoot, 'Example.exe')
  await fs.writeFile(executable, Buffer.alloc(32))
  await fs.writeFile(path.join(programRoot, 'resources.bin'), Buffer.alloc(2 * 1024 ** 2))
  const catalog = [
    { name: 'Example', path: executable, executablePath: executable, sizePath: programRoot, bytes: 32, sizeScope: 'executable', source: 'desktop-shortcut' },
    { name: 'Example registered', path: path.join(roots[1], 'RegistryApp'), bytes: 3 * 1024 ** 2, sizeScope: 'registry-estimate', source: 'installed-registry' }
  ]
  const dependencies = { listSoftware: async options => { assert.equal(options.measureDirectories, false); return catalog } }
  let result = await searchLocal(roots, 'Example', undefined, undefined, { kind: 'software', minSoftwareMB: 1 }, dependencies)
  assert.equal(result.items.length, 2)
  assert.equal(result.items.find(i => i.name === 'Example').bytes, 2 * 1024 ** 2 + 32)
  assert.equal(result.items.find(i => i.name === 'Example').sizeScope, 'software-directory')
  result = await searchLocal([roots[0]], 'Example', undefined, undefined, { kind: 'software', minSoftwareMB: 1 }, dependencies)
  assert.equal(result.items.length, 1)
})

test('Exact paths and unlimited size work without searching unrelated directories', async t => {
  const roots = await searchFixture(t)
  const target = path.join(roots[1], '测试.txt')
  await fs.writeFile(target, 'ok')
  const result = await searchLocal(roots, target, undefined, undefined, { kind: 'file', minFileMB: 0 })
  assert.equal(result.items[0].path, target)
  assert.equal(result.checked, 1)
  await assert.rejects(searchLocal([roots[0]], target), /所选磁盘/)
  await assert.rejects(searchLocal(roots, path.join(roots[1], 'missing.txt')), /找不到/)
})

test('Cancellation, result limits and unknown sizes are visible instead of silent empty results', async t => {
  const roots = await searchFixture(t)
  await fs.writeFile(path.join(roots[0], 'first.txt'), '1')
  await fs.writeFile(path.join(roots[0], 'second.txt'), '2')
  const controller = new AbortController()
  controller.abort()
  let result = await searchLocal(roots, '', controller.signal, undefined, { kind: 'file', minFileMB: 0 })
  assert.equal(result.stopReason, 'cancelled')
  result = await searchLocal(roots, '', undefined, undefined, { kind: 'file', minFileMB: 0 }, { maxResults: 1 })
  assert.equal(result.stopReason, 'result-limit')
  assert.equal(result.items.length, 1)
  const unknownCatalog = { listSoftware: async () => [{ name: 'Unmeasured', path: path.join(roots[0], 'unknown.exe'), bytes: null }] }
  result = await searchLocal(roots, '', undefined, undefined, { kind: 'software', minSoftwareMB: 1 }, unknownCatalog)
  assert.equal(result.unknownSoftwareSizes, 1)
  assert.equal(result.items.length, 0)
  result = await searchLocal(roots, '', undefined, undefined, { kind: 'software', minSoftwareMB: 0 }, unknownCatalog)
  assert.equal(result.items.length, 1)
  assert.equal(result.items[0].bytes, null)
  const size = await measureSoftwareDirectory(roots[0], { deadline: Date.now() - 1 })
  assert.equal(size.partial, true)
})

test('Search settings reject invalid limits', () => {
  assert.equal(normalizeSearchOptions({ minFileMB: 0 }).minFileMB, 0)
  for (const value of [-1, NaN, Infinity, '0']) assert.throws(() => normalizeSearchOptions({ minFileMB: value }))
  assert.throws(() => normalizeSearchOptions({ kind: 'other' }))
})
