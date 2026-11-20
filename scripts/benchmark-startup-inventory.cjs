const assert = require('node:assert/strict')
const { createInstalledSoftwareIndex, lookupInstalledSoftwareOwner } = require('../electron/installed-software-index')

const items = Array.from({ length: 2000 }, (_, id) => ({ name: `Fixture App ${id}`, identityVerified: true,
  location: `D:\\FixtureApps\\App${id}`, id: `fixture-${id}`, publisher: 'Fixture publisher' }))
const snapshot = { revision: 0, phase: 'basic', items, warnings: [] }
const index = createInstalledSoftwareIndex({ inventory: { revision: () => 0 } }), timings = []
for (let i = 0; i < 10; i++) {
  const start = performance.now()
  index.apply(snapshot)
  timings.push(performance.now() - start)
}
assert.equal(lookupInstalledSoftwareOwner('D:\\FixtureApps\\App1999\\data.tmp').name, 'Fixture App 1999')
const start = performance.now(), copied = structuredClone(snapshot), cloneMs = performance.now() - start
assert.equal(copied.items.length, items.length)
timings.sort((a, b) => a - b)
console.log(JSON.stringify({ syntheticOnly: true, applications: items.length, repeatedIndexMedianMs: Math.round(timings[5] * 10) / 10,
  rendererCloneMs: Math.round(cloneMs * 10) / 10, encodedBytes: Buffer.byteLength(JSON.stringify(snapshot)), actualIpcMeasured: false }))
index.invalidate()
