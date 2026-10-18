const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const path = require('node:path')
const { createHash } = require('node:crypto')
const { execFile } = require('node:child_process')
const { promisify } = require('node:util')
const { inspectPlainPath } = require('./file-operation-guard')
const { fileActionPolicy } = require('./file-action-policy')
const { validateSearchDeletion } = require('./local-search')
const { validateAdviceDeletion } = require('./space-advisor')
const { createFileInspector } = require('./file-inspector')
const { createAiService } = require('./ai-explainer')
const { createLargeFileManager } = require('./large-file-manager')
const { trashDuplicateGroup } = require('./duplicate-cleaner')
const { trashSafeItems } = require('./cleanup-engine')

async function fixture(t) {
  const root = await fs.mkdtemp(path.join(process.cwd(), '.tv-path-alias-'))
  t.after(async () => {
    assert.ok(path.resolve(root).startsWith(path.resolve(process.cwd()) + path.sep + '.tv-path-alias-'))
    await fs.rm(root, { recursive: true, force: true })
  })
  const directory = path.join(root, 'Directory With Long Names'), target = path.join(directory, 'Picture With Long Names.png')
  await fs.mkdir(directory); await fs.writeFile(target, Buffer.from('89504e470d0a1a0a', 'hex'))
  const stat = await fs.stat(target)
  const item = { id: 'fixture', path: target, kind: 'file', itemType: 'file', canDelete: true, canTrash: true,
    bytes: stat.size, mtimeMs: stat.mtimeMs, roleKind: 'media-file', formatKind: 'media-file' }
  assert.equal(fileActionPolicy(item, { apps: [], exclusions: [] }).canDelete, true, 'Fixture must not be masked by another directory protection')
  return { root, directory, target, stat, item }
}
async function short(target, t) {
  if (process.platform !== 'win32') { t.skip('Windows native short-name metadata'); return null }
  assert.doesNotMatch(target, /[&|<>^%!"\r\n]/u)
  const { stdout } = await promisify(execFile)('cmd.exe', ['/d', '/c', `for %I in ("${target}") do @echo %~sI`],
    { windowsHide: true, windowsVerbatimArguments: true })
  const alias = stdout.trim()
  if (alias.toLowerCase() === target.toLowerCase()) { t.skip('This test volume does not generate 8.3 names; not evidence for aliases'); return null }
  return alias
}

test('A real Windows short file path resolves to the same safe canonical file and respects ignored parents', async t => {
  const f = await fixture(t), alias = await short(f.target, t); if (!alias) return
  const stat = await fs.stat(alias); assert.equal(stat.ino, f.stat.ino)
  assert.equal((await inspectPlainPath(alias)).target.toLowerCase(), f.target.toLowerCase())
  await assert.rejects(inspectPlainPath(alias, [{ path: f.directory }]), /忽略清单/)
  await assert.rejects(validateSearchDeletion({ ...f.item, path: alias }, [{ path: f.directory }], []), /忽略清单/)
  await assert.rejects(validateAdviceDeletion({ ...f.item, path: alias }, [{ path: f.directory }], []), /忽略清单/)
})

test('Actual file inspection cannot delete ignored or installed-application files using their short aliases', async t => {
  const f = await fixture(t), alias = await short(f.target, t); if (!alias) return
  for (const mode of ['ignored', 'owned']) {
    let calls = 0
    const inspector = createFileInspector({ listRegisteredApps: async () => mode === 'owned' ? [{ location: f.directory }] : [],
      exclusions: async () => mode === 'ignored' ? [{ path: f.directory }] : [], trashItem: async () => { calls++ } })
    const item = await inspector.inspect(alias, 1)
    assert.equal(item.path.toLowerCase(), f.target.toLowerCase()); assert.equal(item.name, path.basename(f.target))
    assert.equal(item.canDelete, false)
    await assert.rejects(inspector.trash(item.id, 1)); assert.equal(calls, 0)
  }
})

test('Protection records written as short directory names also protect the normal long file path', async t => {
  const f = await fixture(t), alias = await short(f.directory, t); if (!alias) return
  await assert.rejects(validateSearchDeletion(f.item, [{ path: alias }], []), /忽略清单/)
  await assert.rejects(validateSearchDeletion(f.item, [], [{ location: alias }]), /应用|位置/)
  await assert.rejects(validateAdviceDeletion(f.item, [], [{ location: alias }]), /应用|位置/)
})

test('Local AI preview and cache treat a real alias and normal path as the same file without sending raw paths', async t => {
  const f = await fixture(t), alias = await short(f.target, t); if (!alias) return
  let calls = 0
  const service = createAiService({ directory: path.join(f.root, 'profile'),
    encryption: { isEncryptionAvailable: () => true, encryptString: value => Buffer.from(value), decryptString: value => value.toString() },
    request: async (_config, _key, body) => {
      calls++; assert.ok(!JSON.stringify(body).includes(f.root)); assert.ok(!JSON.stringify(body).includes(alias))
      return { choices: [{ message: { content: '这是图片。清理结论：不再需要时可以清理。' } }] }
    } })
  await service.save({ enabled: true, provider: 'compatible', baseUrl: 'https://example.invalid/v1', model: 'fixture', key: 'FAKE', searchProvider: 'none' })
  assert.deepEqual(await service.preview(alias), await service.preview(f.target))
  await service.analyze(alias); const cached = await service.analyze(f.target)
  assert.equal(cached.cached, true); assert.equal(calls, 1)
})

test('Large-file execution rechecks actual app ownership even if the result was originally unowned', async t => {
  const f = await fixture(t), alias = await short(f.target, t); if (!alias) return
  let apps = [], calls = 0
  const manager = createLargeFileManager({ findLargeFiles: async () => ({ items: [{ ...f.item, path: alias }] }),
    listRegisteredApps: async () => apps, listExclusions: async () => [], validateDeletion: validateSearchDeletion,
    trashItem: async () => { calls++ } })
  const result = await manager.find('C:', 1)
  assert.equal(result.items[0].canDelete, true)
  apps = [{ location: await short(f.directory, t) }]
  await assert.rejects(manager.trash(result.token, f.item.id, 1), /归属|应用|位置/)
  assert.equal(calls, 0)
})

test('Duplicate cleanup cannot mistake two names for the only physical directory entry for separate copies', async t => {
  const f = await fixture(t), alias = await short(f.target, t); if (!alias) return
  const group = { hash: createHash('sha256').update(await fs.readFile(f.target)).digest('hex'), files: [f.target, alias],
    copies: [{ ...f.item }, { ...f.item, path: alias }] }
  let calls = 0
  await assert.rejects(trashDuplicateGroup(group, f.target, async () => { calls++ }), /同一份文件/)
  assert.equal(calls, 0); assert.equal((await fs.stat(f.target)).size, f.stat.size)
})

test('Daily cleanup rechecks canonical exclusions even when a prior filter missed the alias form', async t => {
  const f = await fixture(t), alias = await short(f.target, t); if (!alias) return
  let calls = 0
  const result = await trashSafeItems([{ ...f.item, path: alias, type: 'cache', risk: 'safe', itemKind: 'file' }],
    async () => { calls++ }, null, { exclusions: [{ path: f.directory }] })
  assert.equal(calls, 0); assert.equal(result.count, 0)
})

test('An ordinary literal tilde name stays usable, while linked ancestors remain blocked', async t => {
  const f = await fixture(t), target = path.join(f.directory, 'ordinary~notes.png')
  await fs.writeFile(target, Buffer.from('89504e470d0a1a0a', 'hex'))
  const stat = await fs.stat(target), actual = await validateSearchDeletion({ ...f.item, path: target, bytes: stat.size, mtimeMs: stat.mtimeMs }, [], [])
  assert.equal(actual, target)
  const linked = path.join(f.root, 'link'); await fs.symlink(f.directory, linked, process.platform === 'win32' ? 'junction' : 'dir')
  await assert.rejects(inspectPlainPath(path.join(linked, path.basename(target))), /链接|云端|本机|读取|处理/)
})

test('File inspection retains an exact identity and refuses replacement during the final context refresh', async t => {
  const f = await fixture(t)
  let refreshes = 0, moves = 0
  const inspector = createFileInspector({ trashItem: async () => { moves++ }, listRegisteredApps: async () => {
    if (++refreshes === 2) {
      await fs.unlink(f.target); await fs.writeFile(f.target, Buffer.from('89504e470d0a1a0a', 'hex'))
      await fs.utimes(f.target, f.stat.atimeMs / 1000, f.stat.mtimeMs / 1000)
    }
    return []
  } })
  const item = await inspector.inspect(f.target, 1)
  assert.equal(item.canDelete, true); assert.equal(item.fileIdentity.exact, true)
  await assert.rejects(inspector.trash(item.id, 1), /变化/)
  assert.equal(moves, 0); assert.equal((await fs.stat(f.target)).size, f.stat.size)
})
