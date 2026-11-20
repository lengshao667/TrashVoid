const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const Module = require('node:module')
const { createHash } = require('node:crypto')
const { indexWriter } = require('../electron/unified-index-store')
const { analysisWriter, openAnalysis } = require('../electron/indexed-analysis-store')
const { canOfferLargeDeletion } = require('../electron/large-file-manager')

async function main() {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'tv-duplicate-pages-')), root = path.join(base, 'fixture')
  try {
    const snapshot = path.join(base, 'snapshot-11111111-1111-1111-1111-111111111111.sqlite'), filename = path.join(base, 'analysis.sqlite')
    const stat = { size: 4096n, dev: 2n, ino: 1n, nlink: 1n, mtimeNs: 1n, ctimeNs: 1n, birthtimeNs: 1n }
    const writer = indexWriter(snapshot), folder = writer.directory(root, stat)
    for (let i = 0; i < 2500; i++) writer.file(path.join(root, `sample-${i}.tmp`), { ...stat, ino: BigInt(i + 2) }, folder)
    writer.finish({ root, files: 2500, partial: false })
    const analysis = analysisWriter(filename, 'duplicates'); analysis.scope(1, { filename: snapshot, root })
    for (let i = 0; i < 2500; i++) analysis.add(1, i + 1, 4096, 'duplicate', 1, createHash('sha256').update(String(Math.floor(i / 50))).digest('hex'))
    analysis.finish()
    const db = openAnalysis(filename, { readOnly: false }); try { db.exec('CREATE INDEX ref_hash ON refs(grouping,id)') } finally { db.close() }
    const modulePath = path.resolve(__dirname, '../electron/indexed-duplicates.js'), source = await fs.readFile(modulePath, 'utf8')
    const instance = new Module(modulePath, module); instance.filename = modulePath; instance.paths = Module._nodeModulePaths(path.dirname(modulePath))
    instance._compile(source + '\nmodule.exports.__benchmarkGroupPage = groupPage; module.exports.__benchmarkReportCopyPage = reportCopyPage; module.exports.__benchmarkOpenReportCopies = openReportCopies\n', modulePath)
    async function observe(work) {
      let last = performance.now(), worst = 0
      const timer = setInterval(() => { const now = performance.now(); worst = Math.max(worst, now - last); last = now }, 10)
      try {
        await new Promise(resolve => setTimeout(resolve, 20))
        const started = performance.now(), result = await work(), elapsedMs = Math.round(performance.now() - started)
        await new Promise(resolve => setTimeout(resolve, 20))
        return { result, elapsedMs, worstTimerGapMs: Math.round(worst) }
      } finally { clearInterval(timer) }
    }
    const baseline = await observe(async () => {
      const db = openAnalysis(filename), groups = []
      try {
        const total = db.prepare('SELECT count(*) AS n FROM (SELECT grouping FROM refs GROUP BY grouping)').get().n
        const rows = db.prepare('SELECT grouping AS hash,count(*) AS n,max(bytes) AS bytes,min(CAST(payload AS INTEGER)) AS deletable FROM refs GROUP BY grouping ORDER BY (count(*)-1)*max(bytes) DESC,grouping LIMIT 50 OFFSET 0').all()
        for (const row of rows) {
          const sourceDb = openAnalysis(filename), source = instance.exports.sources(sourceDb, filename), id = 'duplicate-' + row.hash
          let copies
          try { copies = instance.exports.copyRows(sourceDb, source, id) } finally { source.close(); sourceDb.close() }
          groups.push({ id, hash: row.hash, name: copies[0]?.name || '重复文件', bytes: row.bytes, count: row.n, reclaimableBytes: row.bytes * (row.n - 1),
            sizeGb: row.bytes / 1024 ** 3, reclaimableGb: row.bytes * (row.n - 1) / 1024 ** 3,
            copies, files: copies.map(copy => copy.path), copiesTotal: row.n, globalCanDelete: row.deletable === 1,
            plainSummary: '这些文件内容完全相同。先选择保留的一份，确认后其余副本移入回收站。' })
          await new Promise(resolve => setImmediate(resolve))
        }
        return { groups, total, offset: 0 }
      } finally { db.close() }
    })
    const page = await observe(() => instance.exports.__benchmarkGroupPage(filename, 0))
    for (let i = 0; i < page.result.groups.length; i++) {
      const original = baseline.result.groups[i], preview = page.result.groups[i]
      assert.deepEqual(preview, { ...original, copies: original.copies.slice(0, 1), files: original.files.slice(0, 1), copiesPreview: true })
      const sourceDb = openAnalysis(filename), source = instance.exports.sources(sourceDb, filename)
      try { assert.deepEqual(instance.exports.copyRows(sourceDb, source, preview.id), original.copies) }
      finally { source.close(); sourceDb.close() }
    }
    assert.equal(page.result.total, 50); assert.equal(page.result.groups.length, 50)
    assert.ok(page.result.groups.every(group => group.copies.length === 1 && group.copiesTotal === 50))
    const actions = await observe(() => baseline.result.groups.map(group => group.copies.map(copy => canOfferLargeDeletion(copy, [], []))))
    assert.equal(actions.result.length, 50); assert.ok(actions.result.every(row => row.length === 50))
    const yielded = await observe(async () => {
      const rows = []
      for (const group of baseline.result.groups) { rows.push(group.copies.map(copy => canOfferLargeDeletion(copy, [], []))); await new Promise(resolve => setImmediate(resolve)) }
      return rows
    })
    assert.deepEqual(yielded.result, actions.result)
    const report = await observe(async () => {
      const rows = []
      for (const group of page.result.groups) { rows.push(instance.exports.__benchmarkReportCopyPage(filename, group.id)); await new Promise(resolve => setImmediate(resolve)) }
      return rows
    })
    const reused = await observe(async () => {
      const session = instance.exports.__benchmarkOpenReportCopies(filename), rows = []
      try {
        for (const group of page.result.groups) {
          rows.push(session.page(group.id, 0))
          await new Promise(resolve => setImmediate(resolve))
        }
        return rows
      } finally { session.close() }
    })
    assert.deepEqual(reused.result, report.result)
    for (let i = 0; i < report.result.length; i++) {
      assert.deepEqual(report.result[i].copies, baseline.result.groups[i].copies.map(({ id, path }) => ({ id, path })))
      assert.equal(report.result[i].total, baseline.result.groups[i].copiesTotal)
    }
    console.log(JSON.stringify({ passed: true, syntheticOnly: true, groups: 50, copies: 2500,
      baselinePageMs: baseline.elapsedMs, baselinePageWorstTimerGapMs: baseline.worstTimerGapMs,
      pageMs: page.elapsedMs, pageWorstTimerGapMs: page.worstTimerGapMs,
      actionMs: actions.elapsedMs, actionWorstTimerGapMs: actions.worstTimerGapMs,
      yieldedActionMs: yielded.elapsedMs, yieldedActionWorstTimerGapMs: yielded.worstTimerGapMs,
      reportCopyPagesMs: report.elapsedMs, reportCopyWorstTimerGapMs: report.worstTimerGapMs,
      reusedReportCopyPagesMs: reused.elapsedMs, reusedReportCopyWorstTimerGapMs: reused.worstTimerGapMs }))
  } finally {
    assert.equal(path.dirname(base), os.tmpdir()); assert.ok(path.basename(base).startsWith('tv-duplicate-pages-'))
    await fs.rm(base, { recursive: true, force: true })
  }
}
main().catch(error => { console.error(error); process.exitCode = 1 })
