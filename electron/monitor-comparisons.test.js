const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { createMonitorComparisons } = require('./monitor-comparisons')
const { createFileOperationGate } = require('./file-operation-lock')

async function fixture(t) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'trashvoid-comparisons-'))
  t.after(async () => {
    for (const name of await fs.readdir(directory)) await fs.unlink(path.join(directory, name))
    await fs.rmdir(directory)
  })
  let time = Date.UTC(2026, 10, 23, 8)
  const records = new Map(), tasks = []
  const monitor = {
    settings: async () => ({ minimumMb: 200 }),
    report: async ({ comparisonId }) => {
      const history = records.get(comparisonId) || []
      return { recorded: history.length > 0, history, baseline: history.length === 1, groups: [] }
    },
    check: async (_drive, _root, id) => {
      const history = records.get(id) || []
      records.set(id, [...history, { at: time, usedBytes: time }])
      return { phase: 'idle' }
    }
  }
  const service = createMonitorComparisons({ directory: () => directory, monitor: () => monitor, resolveRoot: async root => root,
    now: () => time, canSchedule: () => true, register: async (_drive, plan) => tasks.push(plan),
    gateFor: filename => createFileOperationGate({ directory, filename,
      acquireLease: async () => ({ isHeld: () => true, release: async () => {} }) }) })
  return { service, tasks, records, now: () => time, advance: minutes => { time += minutes * 60000 } }
}

test('a manual pair in the middle of an appointment cannot replace either scheduled endpoint', async t => {
  const f = await fixture(t)
  const root = 'C:\\'
  const end = f.now() + 20 * 60000
  await f.service.book({ drive: 'C:', root, start: null, end })
  const start = f.now()
  f.advance(5)
  await f.service.manual('C:', root)
  f.advance(4)
  await f.service.manual('C:', root)
  const manual = await f.service.report({ drive: 'C:', mode: 'manual' })
  assert.equal(manual.plan.status, 'done')
  assert.deepEqual(manual.history.map(p => p.at), [start + 300000, start + 540000])
  f.advance(25)
  await f.service.runScheduled('C:')
  const auto = await f.service.report({ drive: 'C:', mode: 'auto' })
  assert.equal(auto.plan.status, 'done')
  assert.notEqual(auto.plan.id, manual.plan.id)
  assert.deepEqual(auto.history.map(p => p.at), [start, f.now()])
  assert.equal(f.tasks.at(-1), null)
})

test('a late start can be recovered before the end, and cancellation stops later checks', async t => {
  const f = await fixture(t)
  const start = f.now() + 5 * 60000
  await f.service.book({ drive: 'C:', root: 'C:\\', start, end: start + 900000 })
  f.advance(10)
  await f.service.runScheduled('C:')
  assert.equal((await f.service.report({ drive: 'C:', mode: 'auto' })).history[0].at, f.now())
  await f.service.cancel('C:')
  f.advance(40)
  await f.service.runScheduled('C:')
  assert.equal((await f.service.report({ drive: 'C:', mode: 'auto' })).plan.status, 'cancelled')
  assert.deepEqual([...f.records.values()].map(r => r.length), [1])
})

test('missing both endpoints does not fabricate a past comparison', async t => {
  const f = await fixture(t)
  const start = f.now() + 600000
  await f.service.book({ drive: 'C:', root: 'C:\\', start, end: start + 600000 })
  f.advance(25)
  await f.service.runScheduled('C:')
  assert.equal((await f.service.report({ drive: 'C:', mode: 'auto' })).plan.status, 'missed')
  assert.equal(f.records.size, 0)
})
