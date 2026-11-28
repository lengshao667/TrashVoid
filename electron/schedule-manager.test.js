const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const path = require('node:path')
const os = require('node:os')
const { readConfig, getScheduleStatus, saveSchedule, migrateAuditSchedule, recordScheduleRun, getScheduleHistory, buildScheduledCommand } = require('./schedule-manager')
const { runScheduledCleanup, runScheduledAudit } = require('./scheduled-cleanup')
const { trashSafeItems } = require('./cleanup-engine')

async function fixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'tv-schedule-regression-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  return root
}
test('Task removal failure closes the execution gate without claiming the task disappeared', async t => {
  const root = await fixture(t)
  await fs.writeFile(path.join(root, 'schedule.json'), JSON.stringify({ enabled: true, drive: 'C:' }))
  const inspect = async () => ({ registered: true, taskEnabled: true })
  await assert.rejects(saveSchedule({ userDataPath: root, config: { enabled: false } }, { inspect, exec: async () => {
    assert.equal((await readConfig(root)).enabled, false)
    throw new Error('Access denied')
  } }), /已停止自动审查.*Access denied/)
  const status = await getScheduleStatus(root, { inspect })
  assert.equal(status.enabled, false)
  assert.equal(status.registered, true)
})

test('The thirty-minute task starts a windowless audit command and never a cleanup command', async t => {
  const root = await fixture(t)
  const saved = await saveSchedule({ userDataPath: root, appPath: 'C:/Apps/TV', isPackaged: true,
    config: { enabled: true, drive: 'C:', frequency: '每30分钟' } }, {
    inspect: async () => ({ registered: true, taskEnabled: true }),
    exec: async (file, args, options) => {
      // The task is created with schtasks and then switched to "run on battery"
      // through PowerShell; only the schtasks call is asserted here.
      if (args[0] !== '/Create') return
      assert.equal(path.isAbsolute(file), true, 'schtasks must be invoked with an absolute System32 path')
      assert.match(file, /\\System32\\schtasks\.exe$/i)
      assert.deepEqual(args.slice(args.indexOf('/SC'), args.indexOf('/SC') + 4), ['/SC', 'MINUTE', '/MO', '30'])
      assert.match(args[args.indexOf('/TR') + 1], /--scheduled-audit C:$/)
      assert.doesNotMatch(args[args.indexOf('/TR') + 1], /--scheduled-clean/)
      assert.equal(options.windowsHide, true)
    }
  })
  assert.equal(saved.mode, 'audit')
  assert.equal((await readConfig(root)).mode, 'audit')
})

test('Enabled legacy schedules migrate once; disabled or already migrated schedules retain their choices', async t => {
  const root = await fixture(t), filename = path.join(root, 'schedule.json')
  const options = { userDataPath: root, isPackaged: true }
  let calls = 0
  const deps = { inspect: async () => ({ registered: true, taskEnabled: true }), exec: async (_file, args) => { if (args[0] === '/Create' || args[0] === '/Delete') calls++ } }
  await fs.writeFile(filename, JSON.stringify({ enabled: true, frequency: '每天', drive: 'D:' }))
  const migrated = await migrateAuditSchedule(options, deps)
  assert.equal(migrated.mode, 'audit')
  assert.equal(migrated.frequency, '每30分钟')
  assert.equal(migrated.drive, 'D:')
  assert.equal(calls, 1)
  await migrateAuditSchedule(options, deps)
  assert.equal(calls, 1)
  await fs.writeFile(filename, JSON.stringify({ enabled: false, frequency: '每周', drive: 'C:' }))
  assert.equal((await migrateAuditSchedule(options, deps)).enabled, false)
  assert.equal(calls, 1)
})

test('Scheduled audits prepare a snapshot without calling a deletion function or counting bytes as freed', async () => {
  const config = { enabled: true, drive: 'C:', revision: 'one' }
  let recorded, gateCalls = 0
  const result = await runScheduledAudit('C:', { readConfig: async () => config,
    withOperation: async task => { gateCalls++; return task() },
    audit: async (_drive, { shouldContinue }) => {
      assert.equal(await shouldContinue(), true)
      return { items: [{ id: 'a' }], summary: { safeBytes: 20, cautionBytes: 30 } }
    }, clean: () => assert.fail('a read-only task cannot clean'), record: async row => { recorded = row } })
  assert.equal(gateCalls, 1)
  assert.equal(result.status, 'audited')
  assert.equal(recorded.count, 0)
  assert.equal(recorded.bytes, 0)
  assert.equal(recorded.reviewedBytes, 50)
})

test('Disabled, superseded or busy scheduled audits cannot publish a completed review', async () => {
  for (const config of [{ enabled: false, drive: 'C:' }, { enabled: true, drive: 'D:' }]) {
    const result = await runScheduledAudit('C:', { readConfig: async () => config,
      audit: () => assert.fail('disabled'), record: () => assert.fail('disabled') })
    assert.equal(result.status, 'skipped')
  }
  let config = { enabled: true, drive: 'C:', revision: 'old' }
  const changed = await runScheduledAudit('C:', { readConfig: async () => config,
    audit: async (_drive, { shouldContinue }) => { config = { ...config, revision: 'new' }; assert.equal(await shouldContinue(), false); return null },
    record: async () => {} })
  assert.equal(changed.status, 'cancelled')
  const busy = await runScheduledAudit('C:', { readConfig: async () => config,
    withOperation: async () => { throw Object.assign(Error('busy'), { code: 'TV_OPERATION_BUSY' }) },
    audit: () => assert.fail('busy'), record: async () => {} })
  assert.equal(busy.status, 'skipped')
})
test('Task query failure is unknown, never absence; failed creation cannot enable cleanup', async t => {
  const root = await fixture(t), inspect = async () => { throw new Error('service unavailable') }
  const status = await getScheduleStatus(root, { inspect })
  assert.equal(status.registered, null)
  assert.match(status.statusError, /service unavailable/)
  await assert.rejects(saveSchedule({ userDataPath: root, config: { enabled: true } }, { inspect, exec: async () => {} }), /service unavailable/)
  assert.equal((await readConfig(root)).enabled, false)
})
test('Successful task creation is verified before enabling; absent-task disable is idempotent', async t => {
  const root = await fixture(t)
  await saveSchedule({ userDataPath: root, config: { enabled: true, drive: 'd:', frequency: '每天' } }, {
    inspect: async () => ({ registered: true, taskEnabled: true }),
    exec: async (_file, args) => {
      if (args[0] !== '/Create') return
      assert.equal((await readConfig(root)).enabled, false)
    }
  })
  assert.equal((await readConfig(root)).drive, 'D:')
  assert.equal((await readConfig(root)).enabled, true)
  const state = await saveSchedule({ userDataPath: root, config: { enabled: false } }, {
    inspect: async () => ({ registered: false, taskEnabled: false }), exec: () => assert.fail('no task to remove')
  })
  assert.equal(state.registered, false)
})
test('An audited schedule that points at another binary is registered again', async t => {
  const root = await fixture(t), filename = path.join(root, 'schedule.json')
  await fs.writeFile(filename, JSON.stringify({ enabled: true, mode: 'audit', frequency: '每天', drive: 'C:', command: 'old-build --scheduled-audit C:' }))
  let created = 0
  const migrated = await migrateAuditSchedule({ userDataPath: root, appPath: 'C:/Apps/TV', isPackaged: true }, {
    inspect: async () => ({ registered: true, taskEnabled: true }),
    exec: async (_file, args) => { if (args[0] === '/Create') created++ }
  })
  assert.equal(created, 1)
  assert.equal(migrated.frequency, '每天')
  assert.match(migrated.command, /--scheduled-audit C:$/)
  const again = await migrateAuditSchedule({ userDataPath: root, appPath: 'C:/Apps/TV', isPackaged: true }, {
    inspect: async () => ({ registered: true, taskEnabled: true }),
    exec: async (_file, args) => { if (args[0] === '/Create') created++ }
  })
  assert.equal(created, 1)
  assert.equal(again.command, migrated.command)
})

test('A task left pointing at a development binary is replaced by the installed one', async t => {
  const root = await fixture(t)
  // The JSON already names the installed binary; Windows keeps its own copy, which is
  // what actually runs, and that copy can still point at node_modules after a build.
  await fs.writeFile(path.join(root, 'schedule.json'), JSON.stringify({
    enabled: true, mode: 'audit', frequency: '每30分钟', drive: 'C:',
    command: buildScheduledCommand({ appPath: 'C:/Apps/TV', isPackaged: true, drive: 'C:' })
  }))
  let created = 0
  const migrated = await migrateAuditSchedule({ userDataPath: root, appPath: 'C:/Apps/TV', isPackaged: true }, {
    inspect: async () => ({ registered: true, taskEnabled: true, action: 'C:/dev/node_modules/electron/dist/electron.exe --scheduled-audit C:' }),
    exec: async (_file, args) => { if (args[0] === '/Create') created++ }
  })
  assert.equal(created, 1)
  assert.match(migrated.command, /--scheduled-audit C:$/)
  const again = await migrateAuditSchedule({ userDataPath: root, appPath: 'C:/Apps/TV', isPackaged: true }, {
    inspect: async () => ({ registered: true, taskEnabled: true, action: migrated.command }),
    exec: async (_file, args) => { if (args[0] === '/Create') created++ }
  })
  assert.equal(created, 1)
  assert.equal(again.command, migrated.command)
})

test('History totals survive the 100-row cap, concurrent records, and module reload', async t => {
  const root = await fixture(t)
  await Promise.all(Array.from({ length: 105 }, () => recordScheduleRun(root, { count: 1, bytes: 10 })))
  delete require.cache[require.resolve('./schedule-manager')]
  const history = await require('./schedule-manager').getScheduleHistory(root)
  assert.equal(history.runs.length, 100)
  assert.equal(history.totalCount, 105)
  assert.equal(history.totalBytes, 1050)
  assert.equal(history.historyComplete, true)
})
test('Legacy totals migrate honestly and malformed history is preserved', async t => {
  const root = await fixture(t), filename = path.join(root, 'schedule-history.json')
  await fs.writeFile(filename, JSON.stringify(Array.from({ length: 100 }, () => ({ count: 2, bytes: 20 }))))
  await recordScheduleRun(root, { count: 3, bytes: 30 })
  const history = await getScheduleHistory(root)
  assert.equal(history.totalCount, 203)
  assert.equal(history.historyComplete, false)
  await fs.writeFile(filename, '{damaged')
  await assert.rejects(recordScheduleRun(root, { count: 1 }))
  assert.equal(await fs.readFile(filename, 'utf8'), '{damaged')
})
test('Scheduled cleanup does not scan when disabled or triggered for the wrong drive', async () => {
  for (const config of [{ enabled: false, drive: 'C:' }, { enabled: true, drive: 'D:' }]) {
    assert.equal((await runScheduledCleanup('C:', { readConfig: async () => config,
      scan: () => assert.fail('no scan'), clean: () => assert.fail('no clean'), record: () => assert.fail('no record') })).status, 'skipped')
  }
})
test('Schedule revisions stop old runs even if re-enabled while scanning', async () => {
  let config = { enabled: true, drive: 'C:', revision: 'old' }, saved
  const result = await runScheduledCleanup('C:', { readConfig: async () => config,
    scan: async () => { config = { ...config, revision: 'new' }; return [] },
    clean: () => assert.fail('no clean'), record: async row => { saved = row } })
  assert.equal(result.status, 'cancelled')
  assert.equal(saved.count, 0)
})
test('Turning off a running cleanup stops between individual files and container children', async t => {
  const root = await fixture(t)
  for (const name of ['one.tmp', 'two.tmp']) await fs.writeFile(path.join(root, name), name)
  for (const container of [false, true]) {
    let enabled = true, moves = 0
    const base = { id: 'cache', risk: 'safe', type: 'cache', ruleRoot: root, ruleId: 'test.cache' }
    const items = container ? [{ ...base, path: root }] : ['one.tmp', 'two.tmp'].map(name => ({ ...base, path: path.join(root, name), itemKind: 'file' }))
    const result = await trashSafeItems(items, async () => { moves++; enabled = false }, null, { shouldContinue: async () => enabled })
    assert.equal(moves, 1)
    assert.equal(result.count, 1)
    assert.equal(result.cancelled, true)
  }
})

test('Only an installed build may rewrite the Windows task', () => {
  const { trustedInstallation } = require('./schedule-manager')
  assert.equal(trustedInstallation(String.raw`D:\Download\TrashVoid\TrashVoid.exe`), true)
  assert.equal(trustedInstallation(String.raw`C:\Users\a\AppData\Local\Temp\x\win-unpacked\TrashVoid.exe`), false)
  assert.equal(trustedInstallation('/repo/node_modules/electron/dist/electron.exe'), false)
  assert.equal(trustedInstallation(''), false)
})
