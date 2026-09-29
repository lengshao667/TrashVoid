const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const path = require('node:path')
const os = require('node:os')
const { readConfig, getScheduleStatus, saveSchedule, recordScheduleRun, getScheduleHistory } = require('./schedule-manager')
const { runScheduledCleanup } = require('./scheduled-cleanup')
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
  } }), /已停止自动清理.*Access denied/)
  const status = await getScheduleStatus(root, { inspect })
  assert.equal(status.enabled, false)
  assert.equal(status.registered, true)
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
    exec: async (_file, args) => { assert.equal(args[0], '/Create'); assert.equal((await readConfig(root)).enabled, false) }
  })
  assert.equal((await readConfig(root)).drive, 'D:')
  assert.equal((await readConfig(root)).enabled, true)
  const state = await saveSchedule({ userDataPath: root, config: { enabled: false } }, {
    inspect: async () => ({ registered: false, taskEnabled: false }), exec: () => assert.fail('no task to remove')
  })
  assert.equal(state.registered, false)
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
