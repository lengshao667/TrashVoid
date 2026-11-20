const test = require('node:test')
const assert = require('node:assert/strict')

const load = () => import('../src/utils/scan-percent.mjs')

test('an explicit percentage from the producer wins over the queue ratio', async () => {
  const { scanPercent } = await load()
  // The disk monitor walks a known file total: 40,000 of 200,000 done.
  assert.equal(scanPercent({ percent: 20, files: 40000, directories: 307662, pendingDirectories: 12 }), 20)
  assert.equal(scanPercent({ percent: 99 }), 99)
  assert.equal(scanPercent({ percent: 250 }), 99)
})

test('a reused index never turns its whole snapshot into "almost finished"', async () => {
  const { scanPercent } = await load()
  // Sync of a reused index: the snapshot has 307,662 directories, but this task
  // only finished 5 and has 95 queued.
  assert.equal(scanPercent({ directories: 307662, changedDirectories: 5, pendingDirectories: 95 }), 5)
  // Full scan of an empty index: per-task directories.
  assert.equal(scanPercent({ directories: 25, pendingDirectories: 75 }), 25)
})

test('without a queue ratio the bar stays indeterminate instead of guessing', async () => {
  const { scanPercent, higherPercent } = await load()
  assert.equal(scanPercent({}), null)
  assert.equal(scanPercent({ directories: 3, pendingDirectories: 0 }), null)
  assert.equal(higherPercent(42, { directories: 3, pendingDirectories: 0 }), 42)
})

test('the bar never moves backwards', async () => {
  const { higherPercent } = await load()
  assert.equal(higherPercent(70, { changedDirectories: 1, pendingDirectories: 99 }), 70)
  assert.equal(higherPercent(10, { changedDirectories: 50, pendingDirectories: 50 }), 50)
})

test('other pages only show percentages for an actual fixed stage total', async () => {
  const { measuredPercent } = await load()
  assert.equal(measuredPercent({ directories: 99, pendingDirectories: 1 }), null)
  assert.equal(measuredPercent({ percent: 99 }), null)
  assert.equal(measuredPercent({ workDone: 0, workTotal: 200 }), 0)
  assert.equal(measuredPercent({ workDone: 50, workTotal: 200 }), 25)
  assert.equal(measuredPercent({ workDone: 200, workTotal: 200 }), 100)
  assert.equal(measuredPercent({ workDone: 201, workTotal: 200 }), null)
})
