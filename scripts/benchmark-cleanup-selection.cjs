const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const path = require('node:path')
const os = require('node:os')
const { randomUUID } = require('node:crypto')
const { indexWriter, indexReader, stamp } = require('../electron/unified-index-store')
const { analysisWriter, openAnalysis } = require('../electron/indexed-analysis-store')
const { selectionPaths, cleanupSummary } = require('../electron/indexed-cleanup')

async function run() {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'tv-selection-bench-'))
  let index, analysis
  try {
    const root = path.join(base, 'data'), snapshot = path.join(base, `snapshot-${randomUUID()}.sqlite`), filename = path.join(base, 'analysis.sqlite'), count = 30000
    await fs.mkdir(root)
    const stat = await fs.lstat(root, { bigint: true })
    index = indexWriter(snapshot)
    const folder = index.directory(root, stat)
    for (let i = 0; i < count; i++) index.file(path.join(root, `cache-${i}.tmp`), { ...stat, size: 1n, nlink: 1n, ino: BigInt(i + 1) }, folder)
    index.finish({ root, rootIdentity: stamp(stat), files: count, partial: false }); index = null
    analysis = analysisWriter(filename, 'cleanup'); analysis.scope(1, { filename: snapshot, root })
    for (let i = 1; i <= count; i++) analysis.add(1, i, 1, 'safe', 0, '0:safe')
    analysis.finish(); analysis = null
    let ticks = 0
    const timer = setInterval(() => ticks++, 5)
    const start = performance.now()
    let result
    try { result = await selectionPaths(filename, { groups: ['0:safe'], included: [], excluded: [] }) } finally { clearInterval(timer) }
    assert.equal(result.length, count)
    assert.equal(result[0].path, path.join(root, 'cache-0.tmp'))
    assert.equal(result.at(-1).path, path.join(root, `cache-${count - 1}.tmp`))
    const elapsedMs = Math.round(performance.now() - start)
    const excluded = result.slice(0, count - 1).map(row => row.id), summaryStart = performance.now()
    const summary = cleanupSummary(filename, [{ ruleLabel: 'test' }], { groups: ['0:safe'], included: [], excluded })
    assert.equal(summary.total, 1)
    const summaryMs = Math.round(performance.now() - summaryStart), sourceReader = indexReader(snapshot), analysisReader = openAnalysis(filename)
    let pathsMs, refsMs
    try {
      let time = performance.now()
      for (let i = 1; i <= count; i++) assert.ok(sourceReader.fileById(i))
      pathsMs = Math.round(performance.now() - time)
      time = performance.now(); let n = 0
      for (const row of analysisReader.prepare("SELECT id,file,grouping FROM refs WHERE grouping='0:safe' ORDER BY id").iterate()) n++
      assert.equal(n, count); refsMs = Math.round(performance.now() - time)
    } finally { sourceReader.close(); analysisReader.close() }
    console.log(JSON.stringify({ syntheticOnly: true, count, elapsedMs, timerTicksDuringSelection: ticks, excluded: excluded.length, summaryMs, pathsMs, refsMs }))
  } finally {
    try { index?.close(); analysis?.close() } catch {}
    assert.equal(path.dirname(base), os.tmpdir()); assert.ok(path.basename(base).startsWith('tv-selection-bench-'))
    await fs.rm(base, { recursive: true, force: true })
  }
}
run().catch(error => { console.error(error); process.exitCode = 1 })
