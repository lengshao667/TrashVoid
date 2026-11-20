const fs = require('node:fs/promises'), os = require('node:os'), path = require('node:path'), Module = require('node:module'), assert = require('node:assert/strict')
const { openMonitorDatabase } = require('../electron/disk-monitor-store')

function load(filename, source) {
  const m = new Module(filename, module); m.filename = filename; m.paths = Module._nodeModulePaths(path.dirname(filename)); m._compile(source, filename); return m.exports
}
async function main() {
  const count = Number(process.argv[2] || 40000), ties = process.argv[3] === 'ties'
  if (!Number.isSafeInteger(count) || count < 1000 || count > 100000) throw Error('Invalid fixture count')
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'tv-monitor-report-')), root = path.join(base, 'data'), filename = path.join(base, 'monitor.sqlite')
  let db
  try {
    await fs.mkdir(root)
    db = openMonitorDatabase(filename)
    const now = new Date(2026, 9, 14, 12, 0, 0).getTime(), at1 = now - 120000, at2 = now - 60000
    db.exec('BEGIN')
    db.prepare('INSERT INTO checks(id,from_at,at,unreadable) VALUES(?,?,?,0)').run(1, ties ? at1 - 86400000 : at1 - 1000, at1)
    db.prepare('INSERT INTO checks(id,from_at,at,unreadable) VALUES(?,?,?,0)').run(2, at1, at2)
    db.prepare("INSERT INTO meta(key,value) VALUES('state',?)").run(JSON.stringify({ root, rootIdentity: 'fixture', at: at2, uncertain: [], usedBytes: 1 }))
    const folderInsert = db.prepare('INSERT INTO folders(id,path) VALUES(?,?)'), fileInsert = db.prepare('INSERT INTO files(key,folder,name,bytes) VALUES(?,?,?,?)')
    const eventInsert = db.prepare('INSERT INTO events(check_id,at,group_path,is_file,path,before_bytes,after_bytes,added,removed,present_after,file_key) VALUES(?,?,?,?,?,?,?,?,?,?,?)')
    const groups = Array.from({ length: 120 }, (_, i) => path.join(root, `folder-${i}`))
    for (let i = 0; i < groups.length; i++) folderInsert.run(i + 1, groups[i])
    for (let i = 0; i < count; i++) {
      const folder = i % groups.length, name = `file-${i}.tmp`, target = path.join(groups[folder], name), id = `fixture-${i}`, bytes = ties ? 100 : i % 5000 + 100
      fileInsert.run(id, folder + 1, name, bytes)
      if (ties) {
        const check = Math.floor(i / groups.length) % 2 + 1
        eventInsert.run(check, check === 1 ? at1 : at2, groups[folder], 0, target, 0, bytes, bytes, 0, 1, id)
      } else {
        eventInsert.run(1, at1, groups[folder], 0, target, 0, bytes - 50, bytes - 50, 0, 1, id)
        if (i % 3 !== 0) eventInsert.run(2, at2, groups[folder], 0, target, bytes - 50, bytes, 50, 0, 1, id)
      }
    }
    db.exec('COMMIT')
    const modulePath = path.resolve(__dirname, '../electron/disk-monitor-store.js'), source = (await fs.readFile(modulePath, 'utf8')).replace(/\r\n/g, '\n')
    if (process.argv[3] === 'details-early') {
      const call = '${fileTotals(db, choice.where, period === 0 ? null : choice.since, true)} SELECT c.path'
      const args = '  const args = [...choice.args, input.groupPath, input.groupPath, threshold, ...(dateCategory ? [dateCategory] : [])]'
      assert.ok(source.includes(call) && source.includes(args), 'source changed; review experiment')
      const previous = source.replace(call, '${fileTotals(db, choice.where, period === 0 ? null : choice.since)} SELECT c.path')
        .replace(args, '  const args = [...choice.args, input.groupPath, threshold, ...(dateCategory ? [dateCategory] : [])]')
      const engines = { current: load(modulePath, previous), early: load(modulePath, source) }, runs = []
      db.close(); db = openMonitorDatabase(filename, { readOnly: true }); db.exec('BEGIN')
      for (const input of [{ period: 7, minimumMb: 0, groupPath: groups[0], offset: 0 }, { period: 7, minimumMb: 0, groupPath: groups[0], offset: 10000 },
        { period: 1, minimumMb: 0, groupPath: groups[4], dateCategory: 'known' }, { period: 30, minimumMb: 1, groupPath: groups[2] },
        { period: 0, minimumMb: 0, groupPath: path.join(root, 'not-present') }]) {
        let expected
        for (const mode of ['current', 'early', 'early', 'current']) {
          const startTime = performance.now(), result = engines[mode].monitorDetails(db, input, now), ms = Math.round(performance.now() - startTime)
          expected ||= result; assert.deepEqual(result, expected)
          runs.push({ mode, period: input.period, offset: input.offset || 0, ms, total: result.total })
        }
      }
      db.exec('COMMIT')
      console.log(JSON.stringify({ syntheticOnly: true, files: count, readOnlyMain: true, identicalDetails: true, runs }))
      return
    }
    if (process.argv[3] === 'evidence-inline') {
      const engine = load(modulePath, source), runs = []; let expected
      db.close(); db = openMonitorDatabase(filename, { readOnly: true }); db.exec('BEGIN')
      for (const mode of ['current', 'inline', 'inline', 'current']) {
        const startTime = performance.now(), report = engine.monitorReport(db, { period: 7, minimumMb: 0 }, now, { includeEvidence: mode === 'inline' })
        const evidence = mode === 'inline' ? report.verificationEvidence : engine.monitorEvidence(db, { period: 7, minimumMb: 0 }, report.groups, now)
        const ms = Math.round(performance.now() - startTime), value = JSON.stringify([report, evidence]); expected ||= value; assert.equal(value, expected)
        runs.push({ mode, ms, groups: report.groups.length, evidence: evidence.length, tempPages: db.prepare('PRAGMA temp.page_count').get().page_count })
      }
      db.exec('COMMIT')
      console.log(JSON.stringify({ syntheticOnly: true, files: count, readOnlyMain: true, identicalReportAndEvidence: true, runs }))
      return
    }
    if (process.argv[3] === 'evidence') {
      db.close(); db = openMonitorDatabase(filename, { readOnly: true }); db.exec('BEGIN')
      let candidate = source
      function replace(before, after) { assert.ok(candidate.includes(before), 'source changed; review experiment'); candidate = candidate.replace(before, after) }
      replace('function monitorReport(db, input = {}, now = Date.now(), { includeEvidence = false } = {}) {', 'function monitorReport(db, input = {}, now = Date.now(), { includeEvidence = false } = {}, cacheChanges = false) {')
      replace('  const aggregate = fileTotals(db, where, period === 0 ? null : choice.since)', `  let aggregate = fileTotals(db, where, period === 0 ? null : choice.since), aggregateArgs = args
  if (cacheChanges) {
    db.exec('DROP TABLE IF EXISTS temp.tv_monitor_changes')
    db.prepare(\`CREATE TEMP TABLE tv_monitor_changes AS \${aggregate} SELECT * FROM changes\`).run(...args)
    aggregate = 'WITH changes AS (SELECT * FROM temp.tv_monitor_changes)'; aggregateArgs = []
  }`)
      replace('  const binds = [...args, threshold, threshold, threshold, threshold, threshold, threshold]', '  const binds = [...aggregateArgs, threshold, threshold, threshold, threshold, threshold, threshold]')
      replace('function monitorEvidence(db, input, groups, now = Date.now()) {', 'function monitorEvidence(db, input, groups, now = Date.now(), cacheChanges = false) {')
      replace('  return db.prepare(`${fileTotals(db, choice.where, period === 0 ? null : choice.since)}, ranked AS(', "  const aggregate = cacheChanges ? 'WITH changes AS (SELECT * FROM temp.tv_monitor_changes)' : fileTotals(db, choice.where, period === 0 ? null : choice.since)\n  return db.prepare(`${aggregate}, ranked AS(")
      replace('WHERE rank<=8`).all(...choice.args, ...pairs)', 'WHERE rank<=8`).all(...(cacheChanges ? [] : choice.args), ...pairs)')
      const engines = { current: load(modulePath, source), cached: load(modulePath, candidate) }, runs = []; let expected
      for (const mode of ['current', 'cached', 'cached', 'current']) {
        const start = performance.now(), report = engines[mode].monitorReport(db, { period: 7, minimumMb: 0 }, now, undefined, mode === 'cached')
        const evidence = engines[mode].monitorEvidence(db, { period: 7, minimumMb: 0 }, report.groups, now, mode === 'cached')
        const ms = Math.round(performance.now() - start), value = JSON.stringify([report, evidence]); expected ||= value; assert.equal(value, expected)
        runs.push({ mode, ms, groups: report.groups.length, evidence: evidence.length, tempPages: db.prepare('PRAGMA temp.page_count').get().page_count })
      }
      db.exec('COMMIT')
      console.log(JSON.stringify({ syntheticOnly: true, files: count, readOnlyMain: true, identicalReportAndEvidence: true, runs }))
      return
    }
    const start = source.indexOf('  // One report shares the same file changes for totals, group count and the page.')
    const end = source.indexOf('  const diagnostic = db.prepare(', start)
    assert.ok(start >= 0 && end > start)
    const replacement = `  const legacyGrouped = aggregate + ' ' + grouped
  const page = db.prepare(\`SELECT g.*,COUNT(*) OVER() total FROM(\${legacyGrouped}) g ORDER BY added DESC,path LIMIT 50 OFFSET ?\`).all(...binds, offset)
  const totalGroups = page[0]?.total ?? (offset ? db.prepare(\`SELECT COUNT(*) total FROM(\${legacyGrouped})\`).get(...binds).total : 0)
  const groups = page.map(({ total, ...row }) => ({
    ...row, kind: row.is_file ? 'file' : 'folder', name: path.basename(row.path) || row.path,
    locationPath: row.present ? row.path : path.dirname(row.path)
  }))
  const totals = db.prepare(\`\${aggregate} SELECT COALESCE(SUM(added),0) added,
    COALESCE(SUM(CASE WHEN dateCategory='known' THEN added ELSE 0 END),0) knownAdded,
    COALESCE(SUM(CASE WHEN dateCategory='uncertain' THEN added ELSE 0 END),0) uncertainAdded FROM changes\`).get(...args)
`
    const implementations = { current: load(modulePath, source.slice(0, start) + replacement + source.slice(end)).monitorReport, combined: load(modulePath, source).monitorReport }
    const runs = []
    const cases = ties ? [{ period: 0, minimumMb: 0, offset: 0 }, { period: 1, minimumMb: 0, offset: 0 },
      { period: 7, minimumMb: 0, offset: 50 }, { period: 30, minimumMb: 0, offset: 1000 }, { period: 7, minimumMb: 1, offset: 0 }] :
      [{ period: 7, minimumMb: 0, offset: 0 }, { period: 7, minimumMb: 0, offset: 1000 }]
    for (const input of cases) {
      let expected
      for (const mode of ['current', 'combined', 'combined', 'current']) {
        const started = performance.now(), result = implementations[mode](db, input, now), ms = Math.round(performance.now() - started)
        expected ||= result; assert.deepEqual(result, expected)
        if (!ties) assert.equal(result.totalGroups, 120)
        runs.push({ mode, ...input, ms, groups: result.groups.length })
      }
    }
    console.log(JSON.stringify({ syntheticOnly: true, files: count, identicalReports: true, runs }))
  } finally {
    db?.close(); assert.equal(path.dirname(base), os.tmpdir()); assert.ok(path.basename(base).startsWith('tv-monitor-report-')); await fs.rm(base, { recursive: true, force: true })
  }
}
main().catch(error => { console.error(error); process.exitCode = 1 })
