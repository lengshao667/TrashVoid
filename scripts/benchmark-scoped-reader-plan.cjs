const fs = require('node:fs/promises'), os = require('node:os'), path = require('node:path')
const assert = require('node:assert/strict'), Module = require('node:module'), { createHash } = require('node:crypto')
const { Worker } = require('node:worker_threads')
const { indexWriter, openIndex, stamp } = require('../electron/unified-index-store')

async function main() {
  const count = Number(process.argv[2] || 200000)
  if (!Number.isSafeInteger(count) || count < 1000 || count > 1000000 || count % 1000) throw Error('Invalid sample size')
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'tv-reader-plan-')), root = path.join(base, 'data'), filename = path.join(base, 'index.sqlite')
  let writer
  try {
    await fs.mkdir(root)
    const stat = await fs.lstat(root, { bigint: true }); writer = indexWriter(filename)
    const rootId = writer.directory(root, stat), dirs = []
    for (let group = 0; group < 100; group++) {
      const groupPath = path.join(root, `group-${group}`), groupId = writer.directory(groupPath, { ...stat, ino: BigInt(group + 1) }, rootId)
      for (let j = 0; j < 10; j++) {
        const dir = path.join(groupPath, `folder-${j}`)
        dirs.push({ dir, id: writer.directory(dir, { ...stat, ino: BigInt(group * 10 + j + 101) }, groupId) })
      }
    }
    for (let i = 0; i < count; i++) {
      const target = dirs[i % dirs.length]
      writer.file(path.join(target.dir, `file-${i}.tmp`), { ...stat, ino: BigInt(i + 2000), nlink: 1n, size: BigInt(i % 10000) }, target.id)
    }
    writer.finish({ root, rootIdentity: stamp(stat), files: count, partial: false }); writer = null
    if (process.argv[3] === 'duplicates-only') {
      const workerPath = path.resolve(__dirname, '../electron/indexed-duplicates-worker.js')
      const loader = `const { workerData } = require('node:worker_threads'), fs = require('node:fs'), path = require('node:path'), Module = require('node:module')
        const file = workerData.benchmarkWorker, original = fs.readFileSync(file, 'utf8')
        const before = 'FROM scan_source.files f\\n                JOIN scan_source.folders d ON d.id=f.folder'
        if (!original.includes(before)) throw Error('Worker source changed; benchmark needs review')
        const after = workerData.benchmarkMode === 'fileOrder' ? 'FROM scan_source.files f NOT INDEXED CROSS JOIN scan_source.folders d ON d.id=f.folder' : before
        let selected = original.replace(before, after)
        const m = new Module(file); m.filename = file; m.paths = Module._nodeModulePaths(path.dirname(file))
        if (workerData.benchmarkMode === 'current') {
          const open = \"openAnalysis(workerData.filename, { create: true, kind: 'duplicates', deferResultSizeIndex: true })\"
          if (!selected.includes(open)) throw Error('Worker creation changed; benchmark needs review')
          selected = selected.replace(open, \"openAnalysis(workerData.filename, { create: true, kind: 'duplicates' })\")
            .replace(\"      db.exec('CREATE INDEX result_size ON refs(bytes,id)')\\n      return { checked }\", '      return { checked }')
        }
        m._compile(selected, file)`
      let expected; const runs = []
      for (const mode of ['current', 'deferred-index', 'deferred-index', 'current']) {
        const output = path.join(base, `duplicate-${runs.length}.sqlite`), started = performance.now()
        const result = await new Promise((resolve, reject) => {
          const worker = new Worker(loader, { eval: true, workerData: { stage: 'collect', filename: output, scopes: [{ target: root, snapshot: { root, filename } }], benchmarkWorker: workerPath, benchmarkMode: mode } })
          let message; worker.on('message', value => { message = value }); worker.on('error', reject)
          worker.on('exit', code => code || message?.error || !message?.result ? reject(Error(message?.error || `worker exit ${code}`)) : resolve(message.result))
        })
        const ms = Math.round(performance.now() - started); assert.equal(result.checked, count)
        const analysis = require('../electron/indexed-analysis-store').openAnalysis(output), hash = createHash('sha256'); let n = 0
        try {
          assert.ok(analysis.prepare("PRAGMA index_list('refs')").all().some(row => row.name === 'result_size'), 'size index must exist before filtering')
          for (const row of analysis.prepare('SELECT scope,file,bytes,type,payload,grouping FROM refs ORDER BY id').iterate()) { hash.update(JSON.stringify(row)); n++ }
        }
        finally { analysis.close() }
        const digest = hash.digest('hex'); expected ||= digest; assert.equal(digest, expected); assert.equal(n, count)
        runs.push({ mode, ms, rows: n })
      }
      console.log(JSON.stringify({ syntheticOnly: true, records: count, duplicateCollectionEquivalent: true, runs }))
      return
    }
    const db = openIndex(filename)
    try {
      const cols = 'f.id,f.name,f.bytes,CAST(f.mtime AS TEXT) AS mtime,CAST(f.ctime AS TEXT) AS ctime,CAST(f.birth AS TEXT) AS birth,f.dev,f.ino,f.links,d.path AS directory'
      const where = '(d.path=? OR (d.path>=? AND d.path<?)) AND f.bytes>=? AND f.bytes<=?'
      const queries = {
        current: `SELECT ${cols} FROM files f JOIN folders d ON d.id=f.folder WHERE ${where} ORDER BY f.id`,
        folderFirst: `SELECT ${cols} FROM folders d CROSS JOIN files f ON f.folder=d.id WHERE ${where} ORDER BY f.id`,
        fileOrder: `SELECT ${cols} FROM files f NOT INDEXED CROSS JOIN folders d ON d.id=f.folder WHERE ${where} ORDER BY f.id`
      }
      const tests = ['cleanup-only', 'cleanup-index'].includes(process.argv[3]) ? [] : [{ name: 'one-folder', target: dirs[23].dir, expected: count / 1000 },
        { name: 'ten-folders', target: path.dirname(dirs[23].dir), expected: count / 100 },
        { name: 'whole-root', target: root, expected: count }]
      const runs = []
      for (const test of tests) {
        const value = test.target.replace(/[\\/]$/, ''), args = [test.target, value + path.sep, value + String.fromCharCode(path.sep.charCodeAt(0) + 1), 0, Number.MAX_SAFE_INTEGER]
        let digest
        for (const mode of ['current', 'folderFirst', 'fileOrder', 'fileOrder', 'folderFirst', 'current']) {
          const statement = db.prepare(queries[mode]), plan = db.prepare('EXPLAIN QUERY PLAN ' + queries[mode]).all(...args).map(row => row.detail)
          const hash = createHash('sha256'), start = performance.now(); let rows = 0
          for (const row of statement.iterate(...args)) { hash.update(JSON.stringify({ ...row, ino: Buffer.from(row.ino).toString('hex') })); rows++ }
          const ms = Math.round(performance.now() - start), current = hash.digest('hex'); digest ||= current
          assert.equal(current, digest); assert.equal(rows, test.expected)
          runs.push({ scope: test.name, mode, ms, rows, plan })
        }
      }
      const cleanupPath = path.resolve(__dirname, '../electron/indexed-cleanup.js'), cleanupSource = (await fs.readFile(cleanupPath, 'utf8')).replace(/\r\n/g, '\n')
      const optimized = 'reader.files(rule.root, { folderFirst: key(rule.root) !== key(snapshot.root) })'
      assert.ok(cleanupSource.includes(optimized))
      const oldModule = new Module(cleanupPath, module); oldModule.filename = cleanupPath; oldModule.paths = Module._nodeModulePaths(path.dirname(cleanupPath))
      oldModule._compile(cleanupSource.replace(optimized, 'reader.files(rule.root)'), cleanupPath)
      // The public wrapper now dispatches to a worker that reloads production
      // code; compare the two core implementations directly instead.
      const core = implementation => async (rules, indexed) => implementation.buildIndexedCleanupCore(await require('../electron/unified-runtime').unifiedRuntime().analysisFile(), rules, indexed.snapshot)
      let engines = { current: core(oldModule.exports), folderFirst: core(require(cleanupPath)) }
      if (process.argv[3] === 'cleanup-index') {
        const implementation = require(cleanupPath)
        engines = { current: async (rules, indexed) => implementation.buildIndexedCleanupCore(await require('../electron/unified-runtime').unifiedRuntime().analysisFile(), rules, indexed.snapshot),
          folderFirst: implementation.buildIndexedCleanup }
      }
      const runtime = require('../electron/unified-runtime'), rules = dirs.slice(0, 40).map(({ dir }, i) => ({ id: String(i), root: dir, name: `rule-${i}`,
        ruleLabel: `rule-${i}`, type: 'cache', cleanupCandidate: true, risk: 'safe', ruleRisk: 'safe', ruleId: `test-${i}` }))
      let sequence = 0, expectedPlan; const cleanupRuns = []
      runtime.configureUnifiedRuntime({ analysisFile: async () => path.join(base, `analysis-${sequence++}.sqlite`), removeAnalysis: async () => {} })
      try {
        for (const mode of ['current', 'folderFirst', 'folderFirst', 'current']) {
          let previousTick = performance.now(), maxGap = 0
          const timer = setInterval(() => { const now = performance.now(); maxGap = Math.max(maxGap, now - previousTick); previousTick = now }, 10)
          const start = performance.now(); let plan, ms
          try { plan = await engines[mode](rules, { snapshot: { filename, root } }); ms = Math.round(performance.now() - start); await new Promise(resolve => setTimeout(resolve, 15)) }
          finally { clearInterval(timer) }
          const analysis = require('../electron/indexed-analysis-store').openAnalysis(plan.filename)
          let rows
          try {
            assert.ok(analysis.prepare("PRAGMA index_list('refs')").all().some(row => row.name === 'result_size'))
            rows = analysis.prepare('SELECT scope,file,bytes,type,payload,grouping FROM refs ORDER BY id').all()
          } finally { analysis.close() }
          const digest = createHash('sha256').update(JSON.stringify([plan.statistics, plan.summary, rows])).digest('hex'); expectedPlan ||= digest
          assert.equal(digest, expectedPlan); assert.equal(plan.statistics.reduce((n, item) => n + item.scannedFiles, 0), count / 1000 * rules.length)
          cleanupRuns.push({ mode: process.argv[3] === 'cleanup-index' ? mode === 'folderFirst' ? 'background-analysis' : 'main-analysis' : mode, ms, maxEventLoopGapMs: Math.round(maxGap), scannedFiles: count / 1000 * rules.length, eligibleFiles: rows.length })
        }
      } finally { runtime.configureUnifiedRuntime(null) }
      console.log(JSON.stringify({ syntheticOnly: true, records: count, equivalentRowsAndOrdering: true, cleanupResultsEquivalent: true, runs, cleanupRuns }))
    } finally { db.close() }
  } finally {
    try { writer?.close() } catch {}
    assert.equal(path.dirname(base), os.tmpdir()); assert.ok(path.basename(base).startsWith('tv-reader-plan-'))
    await fs.rm(base, { recursive: true, force: true })
  }
}
main().catch(error => { console.error(error); process.exitCode = 1 })
