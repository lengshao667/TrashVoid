const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { indexWriter } = require('../electron/unified-index-store')
const { analysisWriter, openAnalysis } = require('../electron/indexed-analysis-store')
const { prepareDuplicateRecords } = require('../electron/indexed-duplicates')
const { Worker } = require('node:worker_threads')

async function run() {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'tv-duplicate-groups-bench-'))
  let writer, analysis
  try {
    const root = path.join(base, 'data'), snapshot = path.join(base, 'snapshot-11111111-1111-1111-1111-111111111111.sqlite'), filename = path.join(base, 'analysis.sqlite')
    const groups = 50000, stat = { size: 1n, dev: 2n, ino: 1n, nlink: 1n, mtimeNs: 1n, ctimeNs: 1n, birthtimeNs: 1n }
    writer = indexWriter(snapshot); const folder = writer.directory(root, stat)
    for (let i = 0; i < groups * 2; i++) writer.file(path.join(root, `sample-${i}.tmp`), { ...stat, size: BigInt(Math.floor(i / 2) % 100 + 1), ino: BigInt(i + 2) }, folder)
    writer.finish({ root, files: groups * 2, partial: false }); writer = null
    analysis = analysisWriter(filename, 'duplicates'); analysis.scope(1, { root, filename: snapshot })
    for (let i = 0; i < groups * 2; i++) analysis.add(1, i + 1, Math.floor(i / 2) % 100 + 1, 'duplicate', 1, Math.floor(i / 2).toString(16).padStart(64, '0'))
    analysis.finish(); analysis = null
    const db = openAnalysis(filename, { readOnly: false }); try { db.exec('CREATE INDEX ref_hash ON refs(grouping,id)') } finally { db.close() }
    const expected = Array.from({ length: groups }, (_, i) => ({ hash: i.toString(16).padStart(64, '0'), bytes: i % 100 + 1 })).sort((a, b) => b.bytes - a.bytes || a.hash.localeCompare(b.hash))
    const samples = []
    for (const offset of [0, 25000, groups - 50]) {
      const start = performance.now(), result = await prepareDuplicateRecords(filename, 'groups', null, offset)
      assert.equal(result.total, groups); assert.equal(result.groups.length, 50)
      assert.deepEqual(result.groups.map(group => ({ hash: group.hash, bytes: group.bytes })), expected.slice(offset, offset + 50))
      samples.push({ offset, elapsedMs: Math.round(performance.now() - start) })
    }
    const cached = openAnalysis(filename, { readOnly: false })
    let cacheBuildMs, cacheSamples
    try {
      const start = performance.now()
      cached.exec('CREATE TABLE temp_groups AS SELECT grouping AS hash,count(*) AS n,max(bytes) AS bytes,min(CAST(payload AS INTEGER)) AS deletable,(count(*)-1)*max(bytes) AS reclaimable FROM refs GROUP BY grouping; CREATE INDEX temp_groups_order ON temp_groups(reclaimable DESC,hash)')
      cacheBuildMs = Math.round(performance.now() - start); cacheSamples = []
      const query = cached.prepare('SELECT hash,bytes FROM temp_groups ORDER BY reclaimable DESC,hash LIMIT 50 OFFSET ?')
      for (const offset of [0, 25000, groups - 50]) {
        const started = performance.now(), rows = query.all(offset).map(row => ({ ...row }))
        assert.deepEqual(rows, expected.slice(offset, offset + 50))
        cacheSamples.push({ offset, elapsedMs: Math.round(performance.now() - started) })
      }
    } finally { cached.close() }
    const originalWorker = path.resolve(__dirname, '../electron/indexed-duplicates-worker.js')
    let code = await fs.readFile(originalWorker, 'utf8')
    const oldCount = 'SELECT count(*) AS n FROM (SELECT grouping FROM refs GROUP BY grouping)'
    const oldPage = 'SELECT grouping AS hash,count(*) AS n,max(bytes) AS bytes,min(CAST(payload AS INTEGER)) AS deletable FROM refs GROUP BY grouping ORDER BY (count(*)-1)*max(bytes) DESC,grouping LIMIT 50 OFFSET ?'
    assert.ok(code.includes(oldCount)); assert.ok(code.includes(oldPage))
    code = `const localRequire = require('node:module').createRequire(${JSON.stringify(originalWorker)});\n` + code.replaceAll("require('./", "localRequire('./")
      .replace(oldCount, 'SELECT count(*) AS n FROM temp_groups')
      .replace(oldPage, 'SELECT hash,n,bytes,deletable FROM temp_groups ORDER BY reclaimable DESC,hash LIMIT 50 OFFSET ?')
    const workerFile = path.join(base, 'cached-page-worker.cjs'); await fs.writeFile(workerFile, code)
    const cachedWorkerSamples = []
    for (const offset of [0, 25000, groups - 50]) {
      const start = performance.now()
      const result = await new Promise((resolve, reject) => {
        const worker = new Worker(workerFile, { workerData: { filename, stage: 'groups', offset,
          installedSoftware: require('../electron/installed-software-index').installedSoftwareLocations(), storageRoots: require('../electron/cloud-storage').storageRoots() } })
        let response
        worker.on('message', value => { response = value }); worker.on('error', reject)
        worker.on('exit', code => code || response?.error ? reject(Error(response?.error || `worker exit ${code}`)) : resolve(response.result))
      })
      assert.equal(result.total, groups)
      assert.deepEqual(result.groups.map(group => ({ hash: group.hash, bytes: group.bytes })), expected.slice(offset, offset + 50))
      cachedWorkerSamples.push({ offset, elapsedMs: Math.round(performance.now() - start) })
    }
    console.log(JSON.stringify({ syntheticOnly: true, groups, files: groups * 2, samples, cacheBuildMs, cacheSamples, cachedWorkerSamples, orderAndTotalsChecked: true }))
  } finally {
    try { writer?.close(); analysis?.close() } catch {}
    assert.equal(path.dirname(base), os.tmpdir()); assert.ok(path.basename(base).startsWith('tv-duplicate-groups-bench-'))
    await fs.rm(base, { recursive: true, force: true })
  }
}
run().catch(error => { console.error(error); process.exitCode = 1 })
