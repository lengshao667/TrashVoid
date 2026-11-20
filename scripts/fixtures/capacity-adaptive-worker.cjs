const { workerData } = require('node:worker_threads')
const fs = require('node:fs')
const Module = require('node:module')
const filename = require.resolve('../../electron/unified-index-store')
const source = fs.readFileSync(filename, 'utf8')
const expression = 'pagination.slowFirstPage = performance.now() - started > 120'
if (!source.includes(expression) || !['sync', 'background', 'oldBackground'].includes(workerData.benchmarkMode)) throw Error('Invalid benchmark variant')
const captured = new Module(filename, module); captured.filename = filename; captured.paths = Module._nodeModulePaths(require('node:path').dirname(filename))
let variant = source.replace(expression, `pagination.slowFirstPage = ${workerData.benchmarkMode !== 'sync'}`)
if (workerData.benchmarkMode === 'oldBackground') {
  const start = variant.indexOf("      const boundary = db.prepare('SELECT name FROM main.files WHERE folder=? AND name>?")
  const end = variant.indexOf('      setImmediate(() => buildCapacityOrderBatch(order))', start)
  if (start < 0 || end < 0) throw Error('Old benchmark variant no longer matches')
  const oldBatch = `      const names = db.prepare('SELECT name FROM main.files WHERE folder=? AND name>? ORDER BY name LIMIT 4000').all(order.folder, order.lastName || '')
      if (!names.length) {
        if (order.inserted !== order.total || dataVersion() !== order.version) throw Error('文件记录已变化。')
        order.indexed = true; order.building = false; return
      }
      const lastName = names.at(-1).name
      const added = db.prepare('INSERT INTO temp.capacity_order SELECT -bytes,name,id FROM main.files WHERE folder=? AND name>? AND name<=?').run(order.folder, order.lastName || '', lastName).changes
      if (added !== names.length) throw Error('文件记录已变化。')
      order.inserted += added; order.lastName = lastName
`
  variant = variant.slice(0, start) + oldBatch + variant.slice(end)
  variant = variant.replace('const cacheKb = clustered && os.freemem() >= 2 * 1024 ** 3 ? 16384 : 4096', 'const cacheKb = 4096')
}
if (workerData.benchmarkReady) {
  const ready = 'order.indexed = true; order.building = false; return'
  if (!variant.includes(ready)) throw Error('Benchmark readiness instrumentation no longer matches')
  variant = variant.replace(ready, "order.indexed = true; order.building = false; require('node:worker_threads').parentPort.postMessage({type:'progress',progress:{benchmarkReady:true,tempBytes:db.prepare('PRAGMA temp.page_count').get().page_count*db.prepare('PRAGMA temp.page_size').get().page_size}}); return")
}
if (workerData.benchmarkTrace) {
  const batch = 'const CAPACITY_ORDER_BATCH = 4000', progress = 'order.inserted += added'
  if (!variant.includes(batch) || !variant.includes(progress)) throw Error('Benchmark instrumentation no longer matches')
  variant = variant.replace(batch, 'const CAPACITY_ORDER_BATCH = 10').replace(progress, progress + "; require('node:worker_threads').parentPort.postMessage({type:'progress',progress:{benchmarkStep:order.inserted}})")
}
captured._compile(variant, filename)
require.cache[filename] = captured
require('../../electron/capacity-worker')
