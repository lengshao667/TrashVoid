const assert = require('node:assert/strict')
const { fileActionPolicy } = require('../electron/file-action-policy')
const { prepareIgnoredExclusions } = require('../electron/file-operation-guard')

const exclusions = Array.from({ length: 1000 }, (_, i) => ({ path: `D:\\Synthetic\\ignored-${i}` }))
const items = Array.from({ length: 300 }, (_, i) => ({ path: `D:\\Synthetic\\files\\image-${i}.jpg`, bytes: 5, mtimeMs: 1, kind: 'file' }))
items.push({ ...items[0], path: 'D:\\Synthetic\\ignored-999\\protected.jpg' })
const samples = [], results = []
for (const [mode, rules] of [['plain', exclusions], ['prepared', prepareIgnoredExclusions(exclusions)]]) {
  const start = performance.now(), rows = items.map(item => fileActionPolicy(item, { apps: [], exclusions: rules }))
  samples.push({ mode, elapsedMs: Math.round(performance.now() - start) }); results.push(rows)
}
assert.deepEqual(results[0], results[1])
assert.equal(results[1].at(-1).canDelete, false); assert.equal(results[1].at(-1).actionLabel, '已忽略')
console.log(JSON.stringify({ syntheticOnly: true, files: items.length, exclusions: exclusions.length, samples, identicalDecisions: true }))
