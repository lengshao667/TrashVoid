const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const path = require('node:path')
const os = require('node:os')
const { createDiskMonitor } = require('./disk-monitor')
const { openMonitorDatabase } = require('./disk-monitor-store')

async function fixture(t) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'tv-monitor-service-'))
  const root = path.join(directory, 'data'), profile = path.join(directory, 'profile'), events = []
  await fs.mkdir(root)
  const monitors = [], control = { busy: false }
  const create = (options = {}) => {
    const monitor = createDiskMonitor({ directory: profile, validateDrive: async drive => { assert.equal(drive, 'C:'); return root },
      isBusy: () => control.busy, ...options, onChange: event => { events.push(event); control.onEvent?.(event) } })
    monitors.push(monitor); return monitor
  }
  t.after(async () => { await Promise.all(monitors.map(monitor => monitor.dispose())); await fs.rm(directory, { recursive: true, force: true }) })
  return { root, profile, create, events, control }
}

test('Disposal waits for a cancelled in-flight preflight and preserves saved settings', async t => {
  const f = await fixture(t), entered = Promise.withResolvers(), release = Promise.withResolvers()
  const monitor = f.create({ validateDrive: async () => { entered.resolve(); await release.promise; return f.root } })
  await monitor.configure({ drive: 'C:', enabled: false, minimumMb: 5 })
  const settings = path.join(f.profile, 'disk-monitor/settings.json'), original = await fs.readFile(settings, 'utf8')
  const checking = monitor.check('C:'); await entered.promise
  let stopped = false
  const done = monitor.dispose().then(() => { stopped = true })
  await new Promise(resolve => setImmediate(resolve)); assert.equal(stopped, false)
  release.resolve(); await Promise.all([done, checking])
  assert.equal(stopped, true); assert.equal(await fs.readFile(settings, 'utf8'), original)
  await assert.rejects(monitor.check('C:'), /已停止/)
})

test('Native stage labels cannot overwrite checking state when reading a running monitor', async t => {
  const f = await fixture(t), entered = Promise.withResolvers(), release = Promise.withResolvers()
  const monitor = f.create({ scanIndex: async (_input, { onProgress }) => {
    onProgress({ phase: '正在检查所选范围', state: 'running', files: 100 })
    onProgress({ phase: '正在比较上次记录', files: 16 })
    entered.resolve(); await release.promise
    return { baseline: false, files: 16, at: Date.now() }
  } })
  const checking = monitor.check('C:')
  try {
    await entered.promise
    const event = f.events.at(-1)
    assert.equal(event.phase, 'checking'); assert.equal(event.scanPhase, '正在比较上次记录')
    const report = await monitor.report({ drive: 'C:' })
    assert.equal(report.phase, 'checking'); assert.equal(report.files, 16)
  } finally { release.resolve(); await checking }
  assert.equal(f.events.at(-1).phase, 'idle')
})

test('Late native progress cannot restart the checking state after cancellation', async t => {
  const f = await fixture(t), entered = Promise.withResolvers(), release = Promise.withResolvers()
  let progress
  const monitor = f.create({ scanIndex: async (_input, { onProgress }) => {
    progress = onProgress; entered.resolve(); await release.promise
    return { baseline: false, files: 0, at: Date.now() }
  } })
  const checking = monitor.check('C:')
  try {
    await entered.promise
    const cancellation = monitor.cancel('C:')
    progress({ phase: '正在比较上次记录', files: 999 })
    assert.equal(f.events.at(-1).phase, 'stopping')
    release.resolve(); await cancellation
  } finally { release.resolve(); await checking }
  assert.equal(f.events.at(-1).phase, 'idle')
})

test('Monitor report and details protect newly registered sync roots in their worker', async t => {
  const f = await fixture(t), synced = path.join(f.root, 'custom-sync'), local = path.join(f.root, 'local.bin')
  await fs.mkdir(synced)
  const cloudFile = path.join(synced, 'cloud.bin')
  await Promise.all([fs.writeFile(cloudFile, 'a'), fs.writeFile(local, 'a')])
  let roots = []
  const monitor = f.create({ getStorageRoots: async () => roots })
  await monitor.check('C:')
  await Promise.all([fs.appendFile(cloudFile, 'growth'), fs.appendFile(local, 'growth')])
  await monitor.check('C:')
  assert.ok((await monitor.report({ drive: 'C:', period: 30, minimumMb: 0 })).groups.some(group => group.path === synced))
  roots = [{ path: synced, kind: 'cloud' }]
  const report = await monitor.report({ drive: 'C:', period: 30, minimumMb: 0 })
  assert.equal(report.groups.some(group => group.path === synced), false)
  assert.equal(report.groups.some(group => group.path === local), true)
  const details = await monitor.details({ drive: 'C:', period: 30, minimumMb: 0, groupPath: synced })
  assert.deepEqual(details.items, [])
})

test('The production scoped-index path keeps typed progress states and persists a real comparison', async t => {
  const f = await fixture(t)
  const { createScopedRuntime } = require('./scoped-runtime')
  const { scanIndexedMonitor } = require('./indexed-monitor')
  const index = createScopedRuntime({ directory: path.join(f.profile, 'scoped-records') })
  const monitor = f.create({ scanIndex: (input, options) => index.run({
    label: '磁盘监管', root: input.root, scopes: [input.root], signal: options.signal, onProgress: options.onProgress
  }, (_snapshot, signal) => scanIndexedMonitor(index, { ...input, ...options, signal })) })
  try {
    await Promise.all(Array.from({ length: 300 }, (_, number) => fs.writeFile(path.join(f.root, number + '.txt'), 'a')))
    await monitor.check('C:')
    await fs.appendFile(path.join(f.root, '0.txt'), 'b')
    await monitor.check('C:')
    assert.ok(f.events.some(event => event.scanPhase === '正在比较上次记录'))
    assert.ok(f.events.every(event => ['checking', 'idle'].includes(event.phase)))
    const report = await monitor.report({ drive: 'C:', period: 30, minimumMb: 0 })
    assert.equal(report.baseline, false); assert.equal(report.added, 1); assert.equal(report.phase, 'idle')
  } finally { await monitor.dispose(); await index.dispose() }
})


test('Explicit folder checks keep their own baseline and never replace legacy drive history', async t => {
  const f = await fixture(t), monitor = f.create()
  const selected = path.join(f.root, 'selected'), other = path.join(f.root, 'other')
  await fs.mkdir(selected); await fs.mkdir(other)
  await fs.writeFile(path.join(selected, 'inside.tmp'), 'before')
  await fs.writeFile(path.join(other, 'outside.tmp'), 'unselected fixture')
  await monitor.check('C:')
  const legacy = await monitor.report({ drive: 'C:' })
  const filename = path.join(f.profile, 'disk-monitor', 'C.sqlite')
  const original = await fs.readFile(filename)
  await monitor.check('C:', selected)
  assert.equal((await monitor.report({ drive: 'C:', scopeRoot: selected })).baseline, true)
  await fs.appendFile(path.join(selected, 'inside.tmp'), ' after')
  await monitor.check('C:', selected)
  const scoped = await monitor.report({ drive: 'C:', scopeRoot: selected, minimumMb: 0 })
  assert.equal(scoped.scopeRoot, selected); assert.equal(scoped.legacyHistory, false)
  assert.equal(scoped.added, 6); assert.equal(scoped.groups.length, 1)
    assert.equal((await monitor.report({ drive: 'C:' })).at, legacy.at)
  assert.deepEqual(await fs.readFile(filename), original)
  const different = await monitor.report({ drive: 'C:', scopeRoot: other })
  assert.equal(different.recorded, false, 'another folder cannot borrow the selected folder baseline')
  assert.equal(await fs.readFile(path.join(other, 'outside.tmp'), 'utf8'), 'unselected fixture')
  await assert.rejects(monitor.report({ drive: 'C:', scopeRoot: 'relative' }), /范围无效/)
})

test('Worker-backed service establishes a baseline and persists comparisons across restart', async t => {
  const f = await fixture(t), monitor = f.create(), file = path.join(f.root, 'sample.txt')
  await fs.writeFile(file, 'before')
  const initial = await monitor.report({ drive: 'C:' })
  assert.equal(initial.recorded, false); assert.equal(initial.minimumMb, 200)
  await monitor.configure({ drive: 'C:', minimumMb: 0 })
  await monitor.check('C:')
  assert.equal((await monitor.report({ drive: 'C:' })).baseline, true)
  await fs.appendFile(file, ' added')
  await monitor.check('C:')
  const report = await monitor.report({ drive: 'C:' })
  assert.equal(report.added, 6); assert.equal(report.groups.length, 1)
  assert.equal(f.events.some(event => event.phase === 'checking'), true)
  monitor.dispose()
  const restarted = f.create(), restored = await restarted.report({ drive: 'C:' })
  assert.equal(restored.added, 6)
  assert.equal((await restarted.details({ drive: 'C:', groupPath: file })).items[0].present, 1)
})

test('Busy foreground tasks postpone a manual check and settings still validate', async t => {
  const f = await fixture(t), monitor = f.create()
  f.control.busy = true
  await monitor.check('C:')
  assert.equal((await monitor.report({ drive: 'C:' })).recorded, false)
  assert.equal((await monitor.report({ drive: 'C:' })).phase, 'waiting')
  await monitor.configure({ drive: 'C:', minimumMb: 200 })
  await assert.rejects(monitor.configure({ drive: '../', minimumMb: 200 }), /有效磁盘/)
})

test('A foreground task starting during preflight stops the pending disk check', async t => {
  const f = await fixture(t)
  let release, entered
  const started = new Promise(resolve => entered = resolve)
  const monitor = f.create({ validateDrive: async () => { entered(); return new Promise(resolve => release = () => resolve(f.root)) } })
  const pending = monitor.check('C:')
  await started; f.control.busy = true; release(); await pending
  const report = await monitor.report({ drive: 'C:' })
  assert.equal(report.recorded, false); assert.equal(report.phase, 'waiting')
})

test('Corrupt settings remain untouched and fail closed; IPC exposes no monitor deletion API', async t => {
  const f = await fixture(t), monitor = f.create()
  await monitor.configure({ drive: 'C:', minimumMb: 100 })
  const target = path.join(f.profile, 'disk-monitor/settings.json')
  await fs.writeFile(target, 'broken settings')
  await assert.rejects(monitor.report({ drive: 'C:' }), /原文件已保留/)
  assert.equal(await fs.readFile(target, 'utf8'), 'broken settings')
  const main = await fs.readFile(path.join(__dirname, 'main.js'), 'utf8')
  const preload = await fs.readFile(path.join(__dirname, 'preload.js'), 'utf8')
  for (const channel of ['disk-monitor-report', 'disk-monitor-details', 'disk-monitor-configure', 'disk-monitor-check', 'cancel-disk-monitor']) {
    assert.ok(main.includes("ipcMain.handle('trashvoid:" + channel + "'"))
    assert.ok(preload.includes("ipcRenderer.invoke('trashvoid:" + channel + "'"))
  }
  assert.doesNotMatch(preload, /(?:trash|delete|remove)DiskMonitor/)
})

test('Saved settings keep only the increase threshold and ignore retired background keys', async t => {
  const f = await fixture(t), monitor = f.create()
  await monitor.configure({ drive: 'C:', minimumMb: 10 })
  await monitor.configure({ drive: 'D:', minimumMb: 50 })
  assert.deepEqual((await monitor.status()), { checking: false })
  monitor.dispose()
  const restarted = f.create()
  assert.equal((await restarted.report({ drive: 'C:' })).minimumMb, 10)
  assert.equal((await restarted.report({ drive: 'D:' })).minimumMb, 50)
  const settings = path.join(f.profile, 'disk-monitor/settings.json')
  const saved = JSON.parse(await fs.readFile(settings, 'utf8'))
  assert.deepEqual(saved, { version: 1, drives: { 'C:': { minimumMb: 10 }, 'D:': { minimumMb: 50 } } })
  await fs.writeFile(settings, JSON.stringify({ version: 1, paused: true, runInBackground: false,
    drives: { 'C:': { enabled: true, intervalMinutes: 15, minimumMb: 300 } } }))
  assert.equal((await restarted.report({ drive: 'C:' })).minimumMb, 300)
})
