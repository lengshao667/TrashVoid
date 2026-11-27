const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const path = require('node:path')
const os = require('node:os')
const { createArtifact, planRetirement, retireArtifacts, retainReport } = require('../scripts/temp-artifacts.cjs')

async function fixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'tv-temp-ownership-test-'))
  const outputs = []
  t.after(async () => {
    for (const output of outputs) await fs.rm(output, { recursive: true, force: true })
    await fs.rm(root, { recursive: true, force: true })
  })
  async function seed(index, { live = false, passed = true, seal = true } = {}) {
    const artifact = await createArtifact(root)
    outputs.push(artifact.output)
    await fs.writeFile(path.join(artifact.output, 'sample.exe'), 'test runtime ' + index)
    if (seal) await artifact.seal(passed)
    const id = path.basename(artifact.output).replace('trashvoid-release-check-', '')
    const filename = path.join(root, '.trashvoid-delivery/temp-artifacts', id + '.json')
    const value = JSON.parse(await fs.readFile(filename, 'utf8'))
    value.ownerPid = live ? process.pid : 2147483647
    value.createdAt = `2026-01-01T00:00:${String(index).padStart(2, '0')}.000Z`
    if (seal) value.completedAt = value.createdAt
    await fs.writeFile(filename, JSON.stringify(value))
    return { ...artifact, filename, id }
  }
  return { root, seed, outputs }
}

test('Only registered new directories are managed; prefix matching cannot adopt old files', async t => {
  const { root } = await fixture(t)
  await fs.mkdir(path.join(root, 'trashvoid-release-check-foreign'))
  await fs.writeFile(path.join(root, 'trashvoid-release-check-foreign/user.exe'), 'private file')
  assert.deepEqual(await planRetirement(root), [])
  assert.equal(await fs.readFile(path.join(root, 'trashvoid-release-check-foreign/user.exe'), 'utf8'), 'private file')
})
test('Each run creates an isolated child temporary environment without changing the host environment', async t => {
  const { root, outputs } = await fixture(t), original = process.env.TEMP
  const artifact = await createArtifact(root); outputs.push(artifact.output)
  assert.equal(artifact.env.TEMP, path.join(artifact.output, 'scratch'))
  assert.equal(artifact.env.TMP, artifact.env.TEMP); assert.equal(artifact.env.TMPDIR, artifact.env.TEMP)
  assert.equal(process.env.TEMP, original)
  assert.equal((await planRetirement(root))[0].reason, 'unfinished')
})
test('The latest two successful runs and the latest failed diagnostic run are retained', async t => {
  const { root, seed } = await fixture(t)
  const old = await seed(1); await seed(2); await seed(3)
  const failed = await seed(4, { passed: false }); await seed(5, { passed: false })
  const plan = await planRetirement(root)
  assert.deepEqual(plan.filter(p => p.eligible).map(p => p.id).sort(), [old.id, failed.id].sort())
  assert.equal(plan.filter(p => p.reason === 'retained').length, 3)
})
test('Current and previous delivery references survive newer check-only runs', async t => {
  const { root, seed } = await fixture(t)
  const first = await seed(1)
  const receipt = path.join(root, '.trashvoid-delivery/verified.json')
  await fs.writeFile(receipt, JSON.stringify({ kind: 'TV-verified-delivery-v1', report: path.join(first.output, 'report.json') }))
  const second = await seed(2)
  await retainReport(root, path.join(second.output, 'report.json'))
  await fs.writeFile(receipt, JSON.stringify({ kind: 'TV-verified-delivery-v1', report: path.join(second.output, 'report.json') }))
  await seed(3); await seed(4)
  assert.equal((await planRetirement(root)).filter(p => p.eligible).length, 0)
  assert.equal((await planRetirement(root)).filter(p => p.reason === 'referenced').length, 2)
})
test('A live owner, unfinished runs and changed or added files remain untouched', async t => {
  const { root, seed } = await fixture(t)
  const live = await seed(1, { live: true }), unfinished = await seed(2, { seal: false })
  const changed = await seed(3), added = await seed(4)
  await seed(5); await seed(6)
  await fs.writeFile(path.join(changed.output, 'sample.exe'), 'changed')
  await fs.writeFile(path.join(added.output, 'user.txt'), 'do not delete')
  const plan = await planRetirement(root)
  assert.equal(plan.find(p => p.id === live.id).reason, 'owner-running')
  assert.equal(plan.find(p => p.id === unfinished.id).reason, 'unfinished')
  for (const value of [changed, added]) assert.equal(plan.find(p => p.id === value.id).reason, 'changed-or-unknown-content')
  assert.equal(plan.some(p => p.eligible), false)
})
test('A path escaped from the registered parent stops recycling', async t => {
  const { root, seed } = await fixture(t), value = await seed(1)
  const record = JSON.parse(await fs.readFile(value.filename, 'utf8'))
  record.output = root
  await fs.writeFile(value.filename, JSON.stringify(record))
  await assert.rejects(planRetirement(root), /归属/)
})
test('A replaced directory is not adopted even if it has the same path and contents', async t => {
  const { root, seed, outputs } = await fixture(t), old = await seed(1)
  await seed(2); await seed(3)
  const moved = old.output + '-original'; outputs.push(moved)
  await fs.rename(old.output, moved); await fs.cp(moved, old.output, { recursive: true })
  assert.equal((await planRetirement(root)).find(p => p.id === old.id).reason, 'changed-or-unknown-content')
})
test('Links are rejected when sealing a new run', async t => {
  const { root, seed } = await fixture(t), artifact = await seed(1, { seal: false })
  await fs.symlink(root, path.join(artifact.output, 'linked'), process.platform === 'win32' ? 'junction' : 'dir')
  await assert.rejects(artifact.seal(true), /链接/)
})
test('Retirement requires a lease and records recoverable disposal, not permanent deletion', async t => {
  const { root, seed } = await fixture(t), old = await seed(1)
  await seed(2); await seed(3)
  await assert.rejects(retireArtifacts(root), /保护/)
  const calls = []
  const results = await retireArtifacts(root, { assertHeld() {}, recycle: async filename => calls.push(filename) })
  assert.deepEqual(calls, [old.filename]); assert.equal(results[0].recycled, true)
  assert.equal((await planRetirement(root)).find(p => p.id === old.id).reason, 'recycled')
  const compact = JSON.parse(await fs.readFile(old.filename, 'utf8'))
  assert.equal(compact.entries, undefined); assert.ok(compact.bytes > 0)
})
test('A daily selection recycles only completely selected and non-ignored registered directories', async t => {
  const { root, seed } = await fixture(t)
  const { selectedArtifact } = require('./managed-temp-recycle')
  const whole = await seed(1), partial = await seed(2), ignored = await seed(3)
  await seed(4); await seed(5)
  const files = [whole, ignored].map(item => path.join(item.output, 'sample.exe'))
  const selection = new Set(files.map(file => path.resolve(file).toLowerCase()))
  const moves = []
  const results = await retireArtifacts(root, {
    assertHeld() {},
    select: record => selectedArtifact(record, selection, [{ path: files[1] }], os.tmpdir()),
    recycle: async record => moves.push(record)
  })
  assert.deepEqual(moves, [whole.filename])
  assert.equal(results[0].recycled, true)
  for (const artifact of [partial, ignored]) assert.equal((await fs.stat(path.join(artifact.output, 'sample.exe'))).isFile(), true)
})
test('Recycle failure preserves the original record and has no deletion fallback', async t => {
  const { root, seed } = await fixture(t), old = await seed(1)
  await seed(2); await seed(3)
  const results = await retireArtifacts(root, { assertHeld() {}, recycle: async () => { throw Error('recycle unavailable') } })
  assert.equal(results[0].recycled, false)
  assert.equal((await fs.stat(path.join(old.output, 'sample.exe'))).isFile(), true)
  assert.equal(JSON.parse(await fs.readFile(old.filename, 'utf8')).status, 'passed')
})
test('Losing the lease before recycling stops the action', async t => {
  const { root, seed } = await fixture(t)
  await seed(1); await seed(2); await seed(3)
  let actions = 0, checks = 0
  await assert.rejects(retireArtifacts(root, { assertHeld() { if (++checks === 2) throw Error('lost lease') }, recycle: async () => { actions++ } }), /lost lease/)
  assert.equal(actions, 0)
})
test('A change after the preview is rechecked before any recycle action', async t => {
  const { root, seed } = await fixture(t), old = await seed(1)
  await seed(2); await seed(3)
  let actions = 0, checks = 0
  await retireArtifacts(root, { assertHeld() {
    if (++checks === 1) require('node:fs').writeFileSync(path.join(old.output, 'new-user-file.txt'), 'preserve')
  }, recycle: async () => { actions++ } })
  assert.equal(actions, 0)
  assert.equal(await fs.readFile(path.join(old.output, 'new-user-file.txt'), 'utf8'), 'preserve')
})
test('A missing or unreadable current receipt cannot authorize recycling', async t => {
  const { root, seed } = await fixture(t)
  await seed(1); await seed(2); await seed(3)
  await fs.writeFile(path.join(root, '.trashvoid-delivery/verified.json'), '{"kind":"foreign"}')
  await assert.rejects(planRetirement(root), /交付记录/)
})
test('The Windows helper really recycles a tiny owned fixture, never an existing user directory', { skip: process.platform !== 'win32' }, async t => {
  const { root, seed } = await fixture(t), old = await seed(1)
  await seed(2); await seed(3)
  const results = await retireArtifacts(root, { assertHeld() {} })
  assert.equal(results.length, 1)
  assert.equal(results[0].recycled, true, results[0].error)
  await assert.rejects(fs.stat(old.output), { code: 'ENOENT' })
})
