const assert = require('node:assert/strict')
const path = require('node:path')
const { inside, insideMatcher } = require('../electron/disk-monitor-store')
const root = path.resolve('synthetic-monitor-scope'), roots = [path.join(root, 'records'), path.join(root, '目录-3')]
const targets = Array.from({ length: 100000 }, (_, i) => path.join(root, `目录-${i % 100}`, `文件-${i}.tmp`))
targets.push(roots[0], path.join(roots[0], 'child'), roots[1], roots[1] + '-other', root)
const matcher = insideMatcher(roots), runs = []; let expected
for (const mode of ['original', 'indexed', 'indexed', 'original']) {
  const start = performance.now(), results = Uint8Array.from(targets, target => mode === 'original' ? roots.some(prefix => inside(target, prefix)) : matcher(target))
  const elapsedMs = Math.round(performance.now() - start)
  if (expected) assert.deepEqual(results, expected); else expected = results
  runs.push({ mode, elapsedMs })
}
console.log(JSON.stringify({ syntheticOnly: true, targets: targets.length, roots: roots.length, runs, identical: true }))
