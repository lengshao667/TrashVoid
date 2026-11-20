const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { createScopedRuntime } = require('./scoped-runtime')
const { buildScopedIndex } = require('./scoped-index-scan')

async function fixture(t, { internalExclusion = false, cleanupDirectory = false, wholeScope = false } = {}) {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'tv-scoped-permission-'))
  const root = path.join(base, 'data'), denied = path.join(root, cleanupDirectory ? 'Temp' : 'denied'), other = path.join(root, 'other')
  await fs.mkdir(denied, { recursive: true }); await fs.mkdir(other)
  const file = path.join(denied, 'own.tmp'), outside = path.join(other, 'outside.tmp')
  await fs.writeFile(file, 'own fixture'); await fs.writeFile(outside, 'not approved')
  const internal = path.join(denied, 'reader-profiles')
  if (internalExclusion) { await fs.mkdir(internal); await fs.writeFile(path.join(internal, 'keep.tmp'), 'internal fixture') }
  const events = [], scans = [], service = createScopedRuntime({ directory: path.join(base, 'records'), readerProfileDirectory: internalExclusion ? internal : undefined, onProgress: value => events.push(value),
    ...(wholeScope ? { changeJournalFactory: () => ({ query: async () => ({ id: '1', first: '0', next: '10' }),
      read: async (_root, _point, _start, end) => ({ next: end, rows: [] }), resolve: async () => [], dispose() {} }) } : {}),
    scan: (container, filename, config) => {
      scans.push([...config.scopes])
      return buildScopedIndex(container, filename, { scopes: config.scopes, excludedRoots: config.excludedRoots, native: false, probe: async () => ({ allowed: true }),
        io: { ...fs, async opendir(target, options) { if (target === denied) throw Object.assign(Error('fixture list denied'), { code: 'EACCES' }); return fs.opendir(target, options) } },
        signal: { get aborted() { return Boolean(Atomics.load(new Int32Array(config.cancellation), 0)) } }, onProgress: config.onProgress })
    } })
  t.after(async () => {
    await service.dispose(); assert.equal(path.dirname(base), os.tmpdir()); assert.ok(path.basename(base).startsWith('tv-scoped-permission-'))
    await fs.rm(base, { recursive: true, force: true })
  })
  const options = { label: 'scoped fixture', root, scopes: [wholeScope ? root : denied] }
  const count = async () => service.read(root, reader => reader.page(root).total)
  assert.equal(await service.run(options, count), wholeScope ? 1 : 0)
  const progress = events.at(-1)
  const input = { recordId: progress.recordId, taskId: progress.taskId, generation: progress.generation }
  const plan = service.permissionPlan(input)
  const approve = { ...input, scopeToken: plan.scopeToken }
  async function read(request, { onRecord }) {
    assert.deepEqual(request.targets, [denied])
    onRecord({ type: 'entry', kind: 'directory', path: denied, stat: await fs.lstat(denied, { bigint: true }) })
    onRecord({ type: 'entry', kind: 'file', path: file, stat: await fs.lstat(file, { bigint: true }) })
    onRecord({ type: 'target-done', path: denied })
  }
  return { service, root, denied, other, file, outside, internal, events, scans, options, count, input, plan, approve, read }
}

test('Permission repair preserves internal exclusions and rejects excluded rows atomically', async t => {
  const f = await fixture(t, { internalExclusion: true })
  await assert.rejects(f.service.retryPermissions(f.approve, async (request, { onRecord }) => {
    assert.deepEqual(request.excludedRoots, [f.internal])
    onRecord({ type: 'entry', kind: 'directory', path: f.internal, stat: await fs.lstat(f.internal, { bigint: true }) })
  }), /已排除/)
  let latest = f.events.at(-1)
  assert.equal(latest.generation, f.input.generation); assert.equal(latest.files, 0)
  const plan = f.service.permissionPlan({ recordId: latest.recordId, taskId: latest.taskId, generation: latest.generation })
  const result = await f.service.retryPermissions({ ...plan }, async (request, config) => {
    assert.deepEqual(request.excludedRoots, [f.internal]); return f.read(request, config)
  })
  assert.equal(result.files, 1); assert.equal(result.permissions, 0)
  assert.equal(result.partial, true); assert.equal(result.scopeComplete, false)
  assert.deepEqual(result.excludedRoots, [f.internal])
  assert.equal(await f.service.run(f.options, f.count), 1)
  assert.equal(await fs.readFile(path.join(f.internal, 'keep.tmp'), 'utf8'), 'internal fixture')
})

test('Permission repair is generation/scope bound and its data is consumed by the next same-scope analysis', async t => {
  const f = await fixture(t)
  assert.deepEqual(f.plan.targets, [f.denied]); assert.deepEqual(f.plan.scopes, [f.denied])
  const result = await f.service.retryPermissions(f.approve, f.read)
  assert.equal(result.files, 1); assert.equal(result.permissions, 0)
  assert.notEqual(result.generation, f.input.generation)
  assert.equal(await f.service.run(f.options, f.count), 1)
  assert.equal(f.scans.length, 1, 'the elevated results are actually queried without a normal re-enumeration')
  assert.equal(await f.service.run(f.options, f.count), 0)
  assert.equal(f.scans.length, 2, 'ordinary later scans are not converted into a general stale-result cache')
  assert.equal(await fs.readFile(f.outside, 'utf8'), 'not approved')
})

test('An elevated repair stays with its initiating feature when normal scope records are shared', { skip: process.platform !== 'win32' }, async t => {
  const f = await fixture(t, { wholeScope: true })
  await f.service.retryPermissions(f.approve, f.read)
  assert.equal(await f.service.run({ ...f.options, label: 'another feature' }, f.count), 1)
  assert.equal(f.scans.length, 2)
  assert.equal(await f.service.run(f.options, f.count), 2)
  assert.equal(f.scans.length, 2)
  assert.equal(await f.service.run({ ...f.options, label: 'another feature' }, f.count), 1)
  assert.equal(f.scans.length, 3)
})

test('Daily cleanup analyzes repaired records while preserving recent files, configuration and user exclusions', async t => {
  const f = await fixture(t, { cleanupDirectory: true })
  const { buildCleanupRuleCandidates } = require('./cleanup-rule-engine')
  const { configureUnifiedRuntime } = require('./unified-runtime')
  const { buildIndexedCleanup, cleanupPage } = require('./indexed-cleanup')
  const old = new Date(Date.now() - 72 * 3600000), expected = []
  for (let index = 0; index < 14; index++) {
    const filename = path.join(f.denied, 'old-' + index + '.log')
    await fs.writeFile(filename, 'public synthetic log ' + index)
    await fs.utimes(filename, old, old)
    expected.push(filename)
  }
  const recent = path.join(f.denied, 'recent.log'), config = path.join(f.denied, 'catalog.json')
  await fs.writeFile(recent, 'public synthetic recent log')
  await fs.writeFile(config, '{"synthetic":true}')
  await fs.utimes(config, old, old)
  const build = await buildCleanupRuleCandidates({ environment: { WINDIR: f.root }, detectedVersions: { 'windows.temp': '10.0.26200' } })
  const rules = build.candidates.filter(rule => rule.ruleId === 'windows.temp').map(rule => ({ ...rule, risk: rule.ruleRisk }))
  assert.equal(rules.length, 1)
  assert.equal(rules[0].root, f.denied)
  const exclusions = [{ path: f.file }]
  configureUnifiedRuntime(f.service)
  t.after(() => configureUnifiedRuntime(null))
  const analyze = () => f.service.run(f.options, async () => {
    const indexed = await f.service.filesystem(f.root)
    try {
      const plan = await buildIndexedCleanup(rules, indexed, null, exclusions)
      const files = plan.summary.groups.flatMap(group => cleanupPage(plan.filename, plan.rules, group.key, 0, null, false).items.map(item => item.path))
      return { files, statistics: plan.statistics }
    } finally { indexed.close() }
  })
  assert.deepEqual((await analyze()).files, [])
  const before = f.events.at(-1), plan = f.service.permissionPlan({ recordId: before.recordId, taskId: before.taskId, generation: before.generation })
  const scopesReadBeforeRepair = f.scans.length
  await f.service.retryPermissions(plan, async (request, { onRecord }) => {
    assert.deepEqual(request.targets, [f.denied])
    onRecord({ type: 'entry', kind: 'directory', path: f.denied, stat: await fs.lstat(f.denied, { bigint: true }) })
    for (const filename of [...expected, recent, config, f.file]) onRecord({ type: 'entry', kind: 'file', path: filename, stat: await fs.lstat(filename, { bigint: true }) })
    onRecord({ type: 'target-done', path: f.denied })
  })
  const repaired = await analyze()
  assert.deepEqual(repaired.files.sort(), expected.sort())
  assert.equal(f.scans.length, scopesReadBeforeRepair, 'cleanup queries repaired records without losing them to an ordinary denied rescan')
  assert.equal(repaired.statistics[0].tooNewFiles, 1)
  assert.equal(repaired.statistics[0].ignoredFiles, 1)
  assert.equal(repaired.statistics[0].preservedFiles, 2)
  assert.deepEqual((await analyze()).files, [], 'permission data is consumed only by the explicitly requested matching analysis')
  assert.equal(f.scans.length, scopesReadBeforeRepair + 1)
  assert.equal(await fs.readFile(config, 'utf8'), '{"synthetic":true}')
  assert.equal(await fs.readFile(recent, 'utf8'), 'public synthetic recent log')
  assert.equal(await fs.readFile(f.file, 'utf8'), 'own fixture')
  assert.equal(await fs.readFile(f.outside, 'utf8'), 'not approved')
})

test('Old generation, wrong task and changed token never reach the administrator launcher', async t => {
  const f = await fixture(t)
  let launches = 0
  const launch = async () => { launches++; assert.fail() }
  await assert.rejects(f.service.retryPermissions({ ...f.approve, scopeToken: '0'.repeat(64) }, launch), /范围已变化/)
  await assert.rejects(f.service.retryPermissions({ ...f.approve, taskId: '00000000-0000-0000-0000-000000000000' }, launch), /代次已变化/)
  await f.service.run(f.options, f.count)
  await assert.rejects(f.service.retryPermissions(f.approve, launch), /代次已变化/)
  assert.equal(launches, 0)
})

test('Scope validity is checked again after waiting in the scan queue', async t => {
  const f = await fixture(t), entered = Promise.withResolvers(), finish = Promise.withResolvers()
  const blocked = f.service.run({ label: 'blocker', root: f.root, scopes: [] }, async () => { entered.resolve(); await finish.promise })
  await entered.promise
  const change = f.service.run({ ...f.options, scopes: [f.other] }, f.count)
  let launches = 0
  const retry = f.service.retryPermissions(f.approve, async () => { launches++ })
  const rejected = assert.rejects(retry, /代次已变化/)
  finish.resolve(); await Promise.all([blocked, change, rejected])
  assert.equal(launches, 0)
})

test('A helper cannot insert a sibling outside the authorized denied subtree', async t => {
  const f = await fixture(t)
  await assert.rejects(f.service.retryPermissions(f.approve, async (_request, { onRecord }) => {
    onRecord({ type: 'entry', kind: 'file', path: f.outside, stat: await fs.lstat(f.outside, { bigint: true }) })
  }), /超出/)
  const latest = f.events.at(-1)
  assert.equal(latest.generation, f.input.generation); assert.equal(latest.files, 0)
  assert.equal(f.service.permissionPlan({ recordId: latest.recordId, taskId: latest.taskId, generation: latest.generation }).targetCount, 1)
})

test('Refused or cancelled reads preserve the readable result and never leave a running task', async t => {
  const f = await fixture(t), controller = new AbortController()
  await assert.rejects(f.service.retryPermissions(f.approve, async () => { throw Error('UAC refused fixture') }), /refused/)
  let latest = f.events.at(-1)
  assert.equal(latest.generation, f.input.generation)
  const input = { recordId: latest.recordId, taskId: latest.taskId, generation: latest.generation }
  const plan = f.service.permissionPlan(input)
  await assert.rejects(f.service.retryPermissions({ ...input, scopeToken: plan.scopeToken }, async (_request, { onRecord }) => {
    onRecord({ type: 'entry', kind: 'directory', path: f.denied, stat: await fs.lstat(f.denied, { bigint: true }) })
    controller.abort()
    onRecord({ type: 'entry', kind: 'file', path: f.file, stat: await fs.lstat(f.file, { bigint: true }) })
  }, { signal: controller.signal }), { code: 'ABORT_ERR' })
  latest = f.events.at(-1)
  assert.equal(latest.generation, f.input.generation); assert.equal(latest.files, 0)
  assert.equal(f.service.busy(), false)
})

test('Changing the next requested scope cannot reuse permission results from a different subtree', async t => {
  const f = await fixture(t)
  await f.service.retryPermissions(f.approve, f.read)
  assert.equal(await f.service.run({ ...f.options, scopes: [f.other] }, f.count), 1)
  assert.equal(f.scans.length, 2); assert.deepEqual(f.scans.at(-1), [f.other])
})

test('Returning to the old scope after switching scope cannot consume an earlier authorization', async t => {
  const f = await fixture(t)
  await f.service.retryPermissions(f.approve, f.read)
  assert.equal(await f.service.run({ ...f.options, scopes: [f.other] }, f.count), 1)
  assert.equal(await f.service.run(f.options, f.count), 0)
  assert.equal(f.scans.length, 3)
})
