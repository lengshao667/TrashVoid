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
  const monitor = f.create({ automaticScanning: false, scanIndex: async (_input, { onProgress }) => {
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
  const monitor = f.create({ automaticScanning: false, scanIndex: async (_input, { onProgress }) => {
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

test('The production scoped-index path keeps typed progress states and persists a real comparison', async t => {
  const f = await fixture(t)
  const { createScopedRuntime } = require('./scoped-runtime')
  const { scanIndexedMonitor } = require('./indexed-monitor')
  const index = createScopedRuntime({ directory: path.join(f.profile, 'scoped-records') })
  const monitor = f.create({ automaticScanning: false, scanIndex: (input, options) => index.run({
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

function schedule(t) {
  const calls = {}, nativeTimeout = global.setTimeout, nativeInterval = global.setInterval
  t.mock.method(global, 'setTimeout', (callback, milliseconds, ...args) => {
    if (milliseconds === 5000) { calls.warmup = callback; return { unref() {} } }
    return nativeTimeout(callback, milliseconds, ...args)
  })
  t.mock.method(global, 'setInterval', (callback, milliseconds, ...args) => {
    if (milliseconds === 60000) { calls.tick = callback; return { unref() {} } }
    return nativeInterval(callback, milliseconds, ...args)
  })
  return calls
}
const startedChecks = events => events.filter(event => event.phase === 'checking' && event.files === 0 && event.directories == null)

test('Retired automatic mode never scans, even with saved enabled settings, and preserves history and configuration', async t => {
  const f = await fixture(t), calls = schedule(t)
  const first = f.create({ automaticScanning: false })
  await fs.writeFile(path.join(f.root, 'sample.tmp'), 'existing fixture')
  await first.check('C:')
  const before = await first.report({ drive: 'C:' })
  assert.equal(before.recorded, true)
  await first.configure({ drive: 'C:', enabled: true, minimumMb: 0 })
  await first.setPaused(false)
  first.start()
  assert.equal(calls.warmup, undefined); assert.equal(calls.tick, undefined)
  const restarted = f.create({ automaticScanning: false, scanIndex: () => assert.fail('retired background scan started') })
  restarted.start()
  assert.equal(await restarted.check('C:', true), undefined)
  const after = await restarted.report({ drive: 'C:' })
  assert.equal(after.recorded, true); assert.equal(after.at, before.at); assert.equal(after.enabled, true)
})

test('Explicit folder checks keep their own baseline and never replace legacy drive history', async t => {
  const f = await fixture(t), monitor = f.create({ automaticScanning: false })
  const selected = path.join(f.root, 'selected'), other = path.join(f.root, 'other')
  await fs.mkdir(selected); await fs.mkdir(other)
  await fs.writeFile(path.join(selected, 'inside.tmp'), 'before')
  await fs.writeFile(path.join(other, 'outside.tmp'), 'unselected fixture')
  await monitor.check('C:')
  const legacy = await monitor.report({ drive: 'C:' })
  const filename = path.join(f.profile, 'disk-monitor', 'C.sqlite')
  const original = await fs.readFile(filename)
  await monitor.check('C:', false, selected)
  assert.equal((await monitor.report({ drive: 'C:', scopeRoot: selected })).baseline, true)
  await fs.appendFile(path.join(selected, 'inside.tmp'), ' after')
  await monitor.check('C:', false, selected)
  const scoped = await monitor.report({ drive: 'C:', scopeRoot: selected, minimumMb: 0 })
  assert.equal(scoped.scopeRoot, selected); assert.equal(scoped.legacyHistory, false)
  assert.equal(scoped.added, 6); assert.equal(scoped.groups.length, 1)
  assert.equal(scoped.automaticScanningAvailable, false)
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
  assert.equal(initial.recorded, false); assert.equal(initial.enabled, false); assert.equal(initial.minimumMb, 100)
  await monitor.configure({ drive: 'C:', enabled: true, minimumMb: 0 })
  await monitor.check('C:')
  assert.equal((await monitor.report({ drive: 'C:' })).baseline, true)
  await fs.appendFile(file, ' added')
  await monitor.check('C:')
  const report = await monitor.report({ drive: 'C:' })
  assert.equal(report.added, 6); assert.equal(report.groups.length, 1); assert.equal(report.enabled, true)
  assert.equal(f.events.some(event => event.phase === 'checking'), true)
  monitor.dispose()
  const restarted = f.create(), restored = await restarted.report({ drive: 'C:' })
  assert.equal(restored.added, 6); assert.equal(restored.enabled, true)
  assert.equal((await restarted.details({ drive: 'C:', groupPath: file })).items[0].present, 1)
})

test('Busy foreground tasks and disabled settings cannot initiate background checks', async t => {
  const f = await fixture(t), monitor = f.create()
  f.control.busy = true
  await monitor.check('C:')
  assert.equal((await monitor.report({ drive: 'C:' })).recorded, false)
  assert.equal((await monitor.report({ drive: 'C:' })).phase, 'waiting')
  await monitor.configure({ drive: 'C:', enabled: false, minimumMb: 200 })
  assert.equal(await monitor.check('C:', true), undefined)
  await assert.rejects(monitor.configure({ drive: '../', enabled: true }), /有效磁盘/)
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

test('Enabled startup compares changes made while TV was closed once its interval is due', { timeout: 15000 }, async t => {
  const f = await fixture(t), first = f.create(), file = path.join(f.root, 'sample.txt')
  await fs.writeFile(file, 'before')
  await first.configure({ drive: 'C:', enabled: true, minimumMb: 0 }); await first.check('C:')
  const savedAt = (await first.report({ drive: 'C:' })).at
  first.dispose()
  await fs.appendFile(file, ' new download')
  const second = f.create({ clock: () => savedAt + 31 * 60000 })
  const finished = new Promise((resolve, reject) => { f.control.onEvent = event => { if (event.phase === 'idle') resolve(); if (event.phase === 'error') reject(Error(event.message)) } })
  second.start(); await finished
  assert.equal((await second.report({ drive: 'C:' })).added, Buffer.byteLength(' new download'))
})

test('Fresh records survive restart without a scan; automatic checks wait for the remaining interval', async t => {
  const timers = schedule(t), f = await fixture(t), first = f.create(), file = path.join(f.root, 'sample.txt')
  await fs.writeFile(file, 'before')
  await first.configure({ drive: 'C:', enabled: true, minimumMb: 0, intervalMinutes: 30 }); await first.check('C:')
  const saved = await first.report({ drive: 'C:' }); first.dispose()
  await fs.appendFile(file, ' pending')
  let now = saved.at + 5 * 60000
  const second = f.create({ clock: () => now }), before = startedChecks(f.events).length
  second.start(); await timers.warmup()
  const restored = await second.report({ drive: 'C:' })
  assert.equal(restored.at, saved.at); assert.equal(restored.baseline, true)
  assert.equal(startedChecks(f.events).length, before)
  now = saved.at + 30 * 60000 - 1; await timers.tick()
  assert.equal(startedChecks(f.events).length, before)
  now++; await timers.tick()
  assert.equal(startedChecks(f.events).length, before + 1)
  assert.equal((await second.report({ drive: 'C:' })).added, Buffer.byteLength(' pending'))
})

test('Manual checks bypass freshness while preference changes and pause/resume do not restart scans', async t => {
  const timers = schedule(t), f = await fixture(t), first = f.create(), file = path.join(f.root, 'sample.txt')
  await fs.writeFile(file, 'before')
  await first.configure({ drive: 'C:', enabled: true, minimumMb: 0 }); await first.check('C:')
  const savedAt = (await first.report({ drive: 'C:' })).at; first.dispose()
  const second = f.create({ clock: () => savedAt + 5 * 60000 }), before = startedChecks(f.events).length
  second.start(); await timers.warmup()
  await second.configure({ drive: 'C:', enabled: true, minimumMb: 5, intervalMinutes: 60, runInBackground: false })
  await second.setPaused(true); await second.setPaused(false); await timers.tick()
  assert.equal(startedChecks(f.events).length, before)
  await fs.appendFile(file, ' manual'); await second.check('C:')
  assert.equal(startedChecks(f.events).length, before + 1)
  assert.equal((await second.report({ drive: 'C:', minimumMb: 0 })).added, Buffer.byteLength(' manual'))
})

test('A fresh first disk cannot hide a second disk whose saved interval is due', async t => {
  const timers = schedule(t), f = await fixture(t), other = path.join(f.root, 'other')
  await fs.mkdir(other); await fs.writeFile(path.join(f.root, 'c.txt'), 'C'); await fs.writeFile(path.join(other, 'd.txt'), 'D')
  const validateDrive = async drive => drive === 'C:' ? f.root : other
  const first = f.create({ validateDrive })
  await first.check('C:'); await first.check('D:')
  await first.configure({ drive: 'C:', enabled: true, minimumMb: 0, intervalMinutes: 120 })
  await first.configure({ drive: 'D:', enabled: true, minimumMb: 0, intervalMinutes: 30 })
  const now = Math.max((await first.report({ drive: 'C:' })).at, (await first.report({ drive: 'D:' })).at) + 45 * 60000
  first.dispose(); await fs.appendFile(path.join(other, 'd.txt'), ' grew')
  const second = f.create({ validateDrive, clock: () => now }), before = startedChecks(f.events).length
  second.start(); await timers.warmup()
  assert.deepEqual(startedChecks(f.events).slice(before).map(event => event.drive), ['D:'])
  assert.equal((await second.report({ drive: 'D:' })).added, Buffer.byteLength(' grew'))
})

test('An enabled disk with no committed record starts once; concurrent timers cannot duplicate the scan', async t => {
  const timers = schedule(t), f = await fixture(t), first = f.create()
  await fs.writeFile(path.join(f.root, 'sample.txt'), 'first')
  f.control.busy = true
  await first.configure({ drive: 'C:', enabled: true, minimumMb: 0 }); await first.check('C:')
  first.dispose(); f.control.busy = false
  const second = f.create(), before = startedChecks(f.events).length
  second.start(); await Promise.all([timers.warmup(), timers.tick(), timers.tick()])
  assert.equal(startedChecks(f.events).length, before + 1)
  assert.equal((await second.report({ drive: 'C:' })).baseline, true)
})

test('A future saved timestamp after a clock correction cannot defer checks forever', async t => {
  const timers = schedule(t), f = await fixture(t), first = f.create()
  await fs.writeFile(path.join(f.root, 'sample.txt'), 'clock')
  await first.configure({ drive: 'C:', enabled: true, minimumMb: 0 }); await first.check('C:')
  const savedAt = (await first.report({ drive: 'C:' })).at; first.dispose()
  const second = f.create({ clock: () => savedAt - 60000 }), before = startedChecks(f.events).length
  second.start(); await timers.warmup()
  assert.equal(startedChecks(f.events).length, before + 1)
  await timers.tick(); assert.equal(startedChecks(f.events).length, before + 1)
})

test('An unreadable saved timestamp is shown as an error, never erased or treated as a missing baseline', async t => {
  const timers = schedule(t), f = await fixture(t), first = f.create()
  await fs.writeFile(path.join(f.root, 'sample.txt'), 'preserve')
  await first.configure({ drive: 'C:', enabled: true, minimumMb: 0 }); await first.check('C:'); first.dispose()
  const database = path.join(f.profile, 'disk-monitor', 'C.sqlite'), broken = '{broken saved state'
  let db = openMonitorDatabase(database)
  try { db.prepare("UPDATE meta SET value=? WHERE key='state'").run(broken) } finally { db.close() }
  const second = f.create(), before = startedChecks(f.events).length
  second.start(); await timers.warmup()
  assert.equal(startedChecks(f.events).length, before)
  assert.equal(f.events.at(-1).phase, 'error')
  db = openMonitorDatabase(database, { readOnly: true })
  try { assert.equal(db.prepare("SELECT value FROM meta WHERE key='state'").get().value, broken) } finally { db.close() }
  assert.equal(await fs.readFile(path.join(f.root, 'sample.txt'), 'utf8'), 'preserve')
})

test('Corrupt settings remain untouched and fail closed; IPC exposes no monitor deletion API', async t => {
  const f = await fixture(t), monitor = f.create()
  await monitor.configure({ drive: 'C:', enabled: false, minimumMb: 100 })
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

test('Global pause persists without disabling disks; manual checks remain available', async t => {
  const f = await fixture(t), monitor = f.create()
  await monitor.configure({ drive: 'C:', enabled: true, minimumMb: 100 }); await monitor.check('C:')
  await monitor.setPaused(true)
  assert.equal((await monitor.status()).paused, true)
  assert.deepEqual((await monitor.status()).enabledDrives, ['C:'])
  assert.equal(await monitor.check('C:', true), undefined)
  await monitor.check('C:')
  assert.equal((await monitor.report({ drive: 'C:' })).paused, true)
  monitor.dispose()
  const restarted = f.create()
  assert.equal((await restarted.status()).paused, true)
  await restarted.setPaused(false)
  await restarted.check('C:')
  assert.equal((await restarted.status()).paused, false)
})

test('Background choice and per-disk interval persist; partial updates and legacy settings preserve defaults', async t => {
  const f = await fixture(t), monitor = f.create()
  const initial = await monitor.report({ drive: 'C:' })
  assert.equal(initial.intervalMinutes, 30); assert.equal(initial.runInBackground, true)
  await monitor.configure({ drive: 'C:', enabled: false, minimumMb: 5, intervalMinutes: 15, runInBackground: false })
  await monitor.configure({ drive: 'D:', enabled: false, minimumMb: 50, intervalMinutes: 120 })
  await monitor.configure({ drive: 'C:', enabled: false, minimumMb: 10 })
  assert.equal((await monitor.status()).runInBackground, false)
  monitor.dispose()
  const restarted = f.create(), restored = await restarted.report({ drive: 'C:' })
  assert.equal(restored.intervalMinutes, 15); assert.equal(restored.minimumMb, 10); assert.equal(restored.runInBackground, false)
  assert.equal((await restarted.report({ drive: 'D:' })).intervalMinutes, 120)
  for (const intervalMinutes of [0, 4, 1441, 10.5, '30', NaN, Infinity]) {
    await assert.rejects(restarted.configure({ drive: 'C:', enabled: false, intervalMinutes }), /检查间隔/)
  }
  await assert.rejects(restarted.configure({ drive: 'C:', enabled: false, runInBackground: 'false' }), /后台设置/)
  const settings = path.join(f.profile, 'disk-monitor/settings.json')
  await fs.writeFile(settings, JSON.stringify({ version: 1, drives: { 'C:': { enabled: false, minimumMb: 300 } } }))
  const legacy = await restarted.report({ drive: 'C:' })
  assert.equal(legacy.intervalMinutes, 30); assert.equal(legacy.runInBackground, true)
  await fs.writeFile(settings, JSON.stringify({ version: 1, runInBackground: 'false', drives: {} }))
  await assert.rejects(restarted.status(), /原文件已保留/)
})

test('Automatic scheduling obeys the configured interval and a later interval change', async t => {
  const f = await fixture(t)
  let now = Date.now(), scheduledTick
  const nativeInterval = global.setInterval
  t.mock.method(global, 'setInterval', (callback, milliseconds, ...args) => {
    if (milliseconds === 60000) scheduledTick = callback
    return nativeInterval(callback, milliseconds, ...args)
  })
  const monitor = f.create({ clock: () => now })
  await monitor.configure({ drive: 'C:', enabled: true, minimumMb: 0, intervalMinutes: 60 })
  await monitor.check('C:')
  const checks = () => startedChecks(f.events).length
  const before = checks()
  assert.equal(typeof scheduledTick, 'function')
  now += 30 * 60000; await scheduledTick()
  assert.equal(checks(), before, 'the old fixed 30-minute interval must not trigger this disk')
  now += 30 * 60000; await scheduledTick()
  assert.equal(checks(), before + 1)
  await monitor.configure({ drive: 'C:', enabled: true, minimumMb: 0, intervalMinutes: 120 })
  now += 60 * 60000; await scheduledTick()
  assert.equal(checks(), before + 1)
  now += 60 * 60000; await scheduledTick()
  assert.equal(checks(), before + 2)
})
