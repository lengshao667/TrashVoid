const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const path = require('node:path')
const os = require('node:os')
const { buildIndex } = require('./unified-index-scan')
const { indexReader } = require('./unified-index-store')
const { indexWriter } = require('./unified-index-store')
const probe = async () => ({ allowed: true })
async function fixture(t) {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'tv-scan-speed-')), root = path.join(base, 'data')
  await fs.mkdir(root)
  t.after(async () => { assert.equal(path.dirname(base), os.tmpdir()); assert.ok(path.basename(base).startsWith('tv-scan-speed-')); await fs.rm(base, { recursive: true, force: true }) })
  for (let i = 0; i < 130; i++) await fs.writeFile(path.join(root, 'sample-' + i + '.tmp'), 'fixture')
  return { base, root }
}
test('Parallel metadata reads are bounded and retain all precise records and indexes', async t => {
  const f = await fixture(t)
  let active = 0, peak = 0
  const io = { ...fs, lstat: async (...args) => {
    active++; peak = Math.max(peak, active)
    try { await new Promise(resolve => setTimeout(resolve, 1)); return await fs.lstat(...args) } finally { active-- }
  } }
  const filename = path.join(f.base, 'index.sqlite')
  const state = await buildIndex(f.root, filename, { probe, io, concurrency: 8 })
  assert.equal(state.files, 130); assert.ok(peak > 1 && peak <= 8)
  const reader = indexReader(filename)
  try {
    assert.equal(reader.page().total, 130)
    const row = reader.page().items[0], stat = await fs.lstat(row.path, { bigint: true })
    assert.equal(row.mtimeNs, String(stat.mtimeNs)); assert.equal(row.fileIdentity.ino, String(stat.ino))
  } finally { reader.close() }
})
test('Parallel reads keep permission failures explicit and cancellation never finishes a candidate', async t => {
  const f = await fixture(t), controller = new AbortController()
  const denied = path.join(f.root, 'sample-5.tmp')
  const state = await buildIndex(f.root, path.join(f.base, 'partial.sqlite'), { probe, io: { ...fs,
    lstat: async (target, options) => { if (target === denied) throw Object.assign(Error('fixture denied'), { code: 'EACCES' }); return fs.lstat(target, options) }
  } })
  assert.equal(state.files, 129); assert.equal(state.permissions, 1); assert.equal(state.partial, true)
  let started = 0, finished = false, closed = false
  await assert.rejects(buildIndex(f.root, 'unused', { probe, signal: controller.signal, io: { ...fs,
    lstat: async (target, options) => { if (target !== f.root && ++started === 3) controller.abort(); return fs.lstat(target, options) }
  }, writerFactory: () => ({ directory: () => 1, file: () => {}, finish: () => { finished = true }, close: () => { closed = true } }) }), { code: 'ABORT_ERR' })
  assert.equal(finished, false); assert.equal(closed, true); assert.ok(started <= 8)
})

test('Narrow directories overlap while sharing a global metadata limit and keeping parent relationships', async t => {
  const f = await fixture(t)
  for (let i = 0; i < 12; i++) { const target = path.join(f.root, 'folder-' + i); await fs.mkdir(target); await fs.writeFile(path.join(target, 'one.txt'), 'one') }
  let active = 0, peak = 0, opening = 0, peakOpening = 0, parentLookups = 0
  const filename = path.join(f.base, 'parallel.sqlite')
  const state = await buildIndex(f.root, filename, { probe, concurrency: 8, writerFactory: target => {
    const writer = indexWriter(target)
    return { ...writer, directory: (target, stat, parent) => { if (!stat) parentLookups++; return writer.directory(target, stat, parent) } }
  }, io: { ...fs, lstat: async (...args) => {
    active++; peak = Math.max(peak, active)
    try { await new Promise(resolve => setTimeout(resolve, 2)); return await fs.lstat(...args) } finally { active-- }
  }, opendir: async (...args) => {
    opening++; peakOpening = Math.max(peakOpening, opening)
    try { await new Promise(resolve => setTimeout(resolve, 8)); return await fs.opendir(...args) } finally { opening-- }
  } } })
  assert.ok(peak > 1 && peak <= 8); assert.ok(peakOpening > 1 && peakOpening <= 4)
  assert.equal(parentLookups, 0); assert.equal(state.files, 142); assert.equal(state.directories, 13)
  const reader = indexReader(filename)
  try {
    const folders = [...reader.capacityFolders()], byId = new Map(folders.map(row => [row.id, row.path]))
    for (const folder of folders) if (folder.path !== f.root) assert.equal(byId.get(folder.parent), path.dirname(folder.path))
  } finally { reader.close() }
})

test('A fatal writer error waits for all active directories before closing the candidate', async t => {
  const f = await fixture(t)
  for (let i = 0; i < 8; i++) { const target = path.join(f.root, 'folder-' + i); await fs.mkdir(target); await fs.writeFile(path.join(target, 'fail.tmp'), 'one') }
  let active = 0, closed = false, finished = false, writesAfterClose = 0, readsAfterClose = 0, id = 0
  await assert.rejects(buildIndex(f.root, 'unused', { probe, concurrency: 8, io: { ...fs, lstat: async (...args) => {
    active++
    try {
      await new Promise(resolve => setTimeout(resolve, 3))
      if (closed) readsAfterClose++
      return await fs.lstat(...args)
    } finally { active-- }
  } }, writerFactory: () => ({
    directory: () => { if (closed) writesAfterClose++; return ++id },
    file: target => { if (closed) writesAfterClose++; if (target.endsWith('fail.tmp')) throw Error('fixture disk full') },
    issue: () => { if (closed) writesAfterClose++ },
    finish: () => { finished = true }, close: () => { assert.equal(active, 0); closed = true }
  }) }), /fixture disk full/)
  assert.equal(closed, true); assert.equal(finished, false); assert.equal(writesAfterClose, 0); assert.equal(readsAfterClose, 0)
})

test('Concurrent scans still probe each directory before metadata and never enter denied locations', async t => {
  const f = await fixture(t), denied = path.join(f.root, 'denied')
  await fs.mkdir(denied); await fs.writeFile(path.join(denied, 'keep.tmp'), 'keep')
  const allowed = new Set(), opened = []
  const state = await buildIndex(f.root, path.join(f.base, 'denied.sqlite'), { probe: async target => {
    if (target === denied) return { allowed: false, code: 'EACCES' }
    allowed.add(target); return { allowed: true }
  }, io: { ...fs, opendir: async (target, options) => {
    assert.equal(allowed.has(target), true); opened.push(target); return fs.opendir(target, options)
  } } })
  assert.equal(opened.includes(denied), false); assert.equal(state.files, 130)
  assert.equal(state.permissions, 1); assert.equal(state.partial, true)
  assert.equal(await fs.readFile(path.join(denied, 'keep.tmp'), 'utf8'), 'keep')
})

test('Cancellation waits for slow in-flight metadata reads before closing the writer', async t => {
  const f = await fixture(t), controller = new AbortController()
  let active = 0, started = 0, closed = false
  await assert.rejects(buildIndex(f.root, 'unused', { probe, signal: controller.signal, io: { ...fs,
    lstat: async (target, options) => {
      if (target === f.root) return fs.lstat(target, options)
      const first = ++started === 1; active++
      try {
        await new Promise(resolve => setTimeout(resolve, first ? 1 : 30))
        if (first) controller.abort()
        return await fs.lstat(target, options)
      } finally { active-- }
    }
  }, writerFactory: () => ({ directory: () => 1, file: () => assert.fail('Cancelled batch cannot be written'),
    finish: () => assert.fail('Cancelled candidate cannot finish'), close: () => { assert.equal(active, 0); closed = true } }) }), { code: 'ABORT_ERR' })
  assert.ok(started <= 8); assert.equal(closed, true)
})
