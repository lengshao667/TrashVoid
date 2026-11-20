const test = require('node:test')
const assert = require('node:assert/strict')
const path = require('node:path').win32
const { indexedWalkingFilesystem, findHistoricalLeftovers, scopeRoots, rootPath } = require('./historical-leftovers')

function missing(target) {
  return Object.assign(Error('记录中没有这个位置。'), { code: 'ENOENT', path: target })
}

test('An index that never scanned a folder defers to the real filesystem', async () => {
  const calls = []
  const indexed = {
    lstat: async target => { calls.push(['index', target]); throw missing(target) },
    stat: async target => { calls.push(['index', target]); throw missing(target) },
    readdir: async target => { calls.push(['index', target]); throw missing(target) }
  }
  const disk = {
    lstat: async (target, options) => ({ path: target, options, isDirectory: () => true }),
    stat: async target => ({ path: target }),
    readdir: async target => [{ name: 'WeChat', isDirectory: () => true }]
  }
  const filesystem = indexedWalkingFilesystem(indexed, disk)

  const entries = await filesystem.readdir('C:\\Users\\Tester\\AppData\\Roaming')
  assert.deepEqual(entries.map(entry => entry.name), ['WeChat'])
  const stat = await filesystem.lstat('C:\\Users\\Tester', { bigint: true })
  assert.equal(stat.path, 'C:\\Users\\Tester')
  assert.deepEqual(stat.options, { bigint: true })
  assert.equal(calls.length, 2)
})

test('Real index failures are reported instead of hidden behind the fallback', async () => {
  const indexed = {
    lstat: async () => { throw Object.assign(Error('记录损坏。'), { code: 'EACCES' }) },
    stat: async () => { throw Object.assign(Error('记录损坏。'), { code: 'EACCES' }) },
    readdir: async () => { throw Object.assign(Error('记录损坏。'), { code: 'EACCES' }) }
  }
  let reached = false
  const disk = {
    lstat: async () => { reached = true },
    stat: async () => { reached = true },
    readdir: async () => { reached = true }
  }
  const filesystem = indexedWalkingFilesystem(indexed, disk)

  await assert.rejects(filesystem.readdir('C:\\Users\\Tester'), /记录损坏/)
  await assert.rejects(filesystem.lstat('C:\\Users\\Tester'), /记录损坏/)
  assert.equal(reached, false)
})

test('A drive scope looks in the folders that actually hold leftovers', () => {
  assert.deepEqual(scopeRoots(['C:\\'], { USERPROFILE: 'C:\\Users\\Tester' }), [
    'c:\\users\\tester\\appdata\\roaming',
    'c:\\users\\tester\\appdata\\local',
    'c:\\users\\tester\\appdata\\locallow',
    'c:\\programdata',
    'c:\\program files',
    'c:\\program files (x86)'
  ])
  // A folder scope stays exactly where the user pointed.
  assert.deepEqual(scopeRoots(['C:\\Users\\Tester\\Downloads'], { USERPROFILE: 'C:\\Users\\Tester' }), ['c:\\users\\tester\\downloads'])
  // "C:" without a separator is not a folder we can walk.
  assert.deepEqual(scopeRoots(['C:'], {}), [])
  assert.equal(rootPath('C:\\'), 'C:\\')
})

const nodeKey = value => value.toLowerCase().replace(/\\+$/, '')

function fakeFilesystem(nodes) {
  const key = nodeKey
  const node = target => nodes.get(key(target))
  const entry = (target, name) => {
    const child = nodes.get(key(path.join(target, name)))
    const missing = () => Object.assign(Error('ENOENT'), { code: 'ENOENT' })
    if (!child) throw missing()
    const times = { mtimeMs: child.mtimeMs, ctimeMs: child.mtimeMs, birthtimeMs: child.mtimeMs, dev: 1n, ino: BigInt(child.ino) }
    if (child.file != null) return { ...times, size: BigInt(child.file), nlink: 1n, mode: 0o100644,
      isSymbolicLink: () => false, isDirectory: () => false, isFile: () => true }
    return { ...times, size: 0n, nlink: 2n, mode: 0o040755,
      isSymbolicLink: () => false, isDirectory: () => true, isFile: () => false }
  }
  return {
    lstat: async target => entry(target, ''),
    stat: async target => entry(target, ''),
    readdir: async target => (node(target)?.children || []).map(name => ({
      name,
      isDirectory: () => nodes.get(key(path.join(target, name)))?.file == null,
      isFile: () => nodes.get(key(path.join(target, name)))?.file != null
    }))
  }
}

function tree() {
  const nodes = new Map()
  let ino = 1
  const add = (target, extra = {}) => {
    const parts = target.replace(/\\+$/, '').split('\\').filter(Boolean)
    let current = ''
    for (const part of parts) {
      current = current ? path.join(current, part) : part + '\\'
      if (!nodes.has(nodeKey(current))) nodes.set(nodeKey(current), { ino: ino++, children: [], mtimeMs: extra.mtimeMs || 0 })
    }
    const node = nodes.get(nodeKey(current))
    Object.assign(node, extra)
    const parent = path.dirname(current)
    if (parent !== current) {
      const parentNode = nodes.get(nodeKey(parent))
      if (parentNode && !parentNode.children.includes(path.basename(current))) parentNode.children.push(path.basename(current))
    }
    return node
  }
  return { nodes, add }
}

test('An old data folder under AppData is reported, a recently used one is not', async () => {
  const now = Date.UTC(2026, 9, 29)
  const day = 24 * 60 * 60 * 1000
  const { nodes, add } = tree()
  for (const folder of ['C:\\Users\\Tester\\AppData\\Roaming', 'C:\\Users\\Tester\\AppData\\LocalLow', 'C:\\ProgramData', 'C:\\Program Files', 'C:\\Program Files (x86)']) {
    add(folder, { mtimeMs: now - 30 * day })
  }
  add('C:\\Users', { mtimeMs: now - 30 * day })
  add('C:\\Users\\Tester', { mtimeMs: now - 30 * day })
  add('C:\\Users\\Tester\\AppData', { mtimeMs: now - 30 * day })
  add('C:\\Users\\Tester\\AppData\\Local', { mtimeMs: now - 30 * day })
  add('C:\\Users\\Tester\\AppData\\Local\\OldVendor', { mtimeMs: now - 30 * day })
  add('C:\\Users\\Tester\\AppData\\Local\\OldVendor\\cache.bin', { file: 2 * 1024 * 1024, mtimeMs: now - 30 * day })
  add('C:\\Users\\Tester\\AppData\\Local\\NewVendor', { mtimeMs: now - 60 * 60 * 1000 })
  add('C:\\Users\\Tester\\AppData\\Local\\NewVendor\\cache.bin', { file: 1024, mtimeMs: now - 60 * 60 * 1000 })

  const result = await findHistoricalLeftovers({
    registered: [], tracked: [], exclusions: [],
    environment: { USERPROFILE: 'C:\\Users\\Tester' },
    filesystem: fakeFilesystem(nodes), storageProbe: async () => ({ allowed: true }),
    catalogue: [['oldvendor', 'Old Vendor'], ['newvendor', 'New Vendor']],
    now: () => now, roots: ['C:\\'], maxMs: 5000, maxDirectories: 500
  })

  assert.deepEqual(result.items.map(item => item.owner), ['Old Vendor'])
  assert.equal(result.items[0].selectable, false)
  assert.match(result.items[0].reason, /不能证明软件已卸载/)
})

test('A folder the user picked is still skipped when something wrote to it recently', async () => {
  const now = Date.UTC(2026, 9, 29)
  const day = 24 * 60 * 60 * 1000
  const { nodes, add } = tree()
  add(String.raw`C:\Users`, { mtimeMs: now - 30 * day })
  add(String.raw`C:\Users\Tester`, { mtimeMs: now - 30 * day })
  add(String.raw`C:\Users\Tester\AppData`, { mtimeMs: now - 30 * day })
  add(String.raw`C:\Users\Tester\AppData\Local`, { mtimeMs: now - 30 * day })
  add(String.raw`C:\Users\Tester\AppData\Local\OldVendor`, { mtimeMs: now - 30 * day })
  add(String.raw`C:\Users\Tester\AppData\Local\OldVendor\cache.bin`, { file: 2 * 1024 * 1024, mtimeMs: now - 30 * day })
  add(String.raw`C:\Users\Tester\AppData\Local\Codex`, { mtimeMs: now - 60 * 60 * 1000 })
  add(String.raw`C:\Users\Tester\AppData\Local\Codex\log.txt`, { file: 4096, mtimeMs: now - 60 * 60 * 1000 })

  const result = await findHistoricalLeftovers({
    registered: [], tracked: [], exclusions: [],
    environment: { USERPROFILE: String.raw`C:\Users\Tester` },
    filesystem: fakeFilesystem(nodes), storageProbe: async () => ({ allowed: true }),
    catalogue: [['oldvendor', 'Old Vendor'], ['codex', 'Codex']],
    now: () => now, roots: [String.raw`C:\Users\Tester\AppData\Local`], maxMs: 5000, maxDirectories: 500
  })

  assert.deepEqual(result.items.map(item => item.owner), ['Old Vendor'])
})
