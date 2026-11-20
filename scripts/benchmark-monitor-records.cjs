const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { createHash } = require('node:crypto')
const Module = require('node:module')
const { openMonitorDatabase, beginSnapshot, finishSnapshot } = require('../electron/disk-monitor-store')

async function run() {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'tv-monitor-records-bench-'))
  try {
    const root = path.join(base, 'data'), count = Number(process.env.TV_MONITOR_BENCH_COUNT || 50000), at = Date.now() - 5000
    if (!Number.isSafeInteger(count) || count < 100 || count > 250000) throw Error('测试数量必须为 100 到 250000。')
    await fs.mkdir(root)
    const modulePath = path.resolve(__dirname, '../electron/disk-monitor-store.js'), source = (await fs.readFile(modulePath, 'utf8')).replace(/\r\n/g, '\n')
    const marker = 'const sparse = selectSparseMatches(db, signal, isCancelled)'
    assert.ok(source.includes(marker), 'benchmark must compare the actual query')
    const forced = value => {
      const captured = new Module(modulePath, module); captured.filename = modulePath; captured.paths = Module._nodeModulePaths(path.dirname(modulePath))
      captured._compile(source.replace(marker, `const sparse = ${value}`), modulePath)
      return captured.exports.finishSnapshot
    }
    const implementations = { original: forced(false), 'identity-join': forced(true), adaptive: finishSnapshot, delta: finishSnapshot }
    const output = []
    for (const scenario of ['mostly-unchanged', 'half-replaced', 'all-replaced', 'renamed', 'partial']) for (const mode of ['original', 'identity-join', 'adaptive', 'delta']) {
      const filename = path.join(base, scenario + '-' + mode + '.sqlite'), samples = []
      let db
      try {
        for (let round = 0; round < 2; round++) {
          db = openMonitorDatabase(filename)
          const record = beginSnapshot(db), start = performance.now()
          for (let i = 0; i < count + 3; i++) {
            if (round && i >= count - 5 && i < count) continue
            if (round && scenario === 'partial' && i % 400 === 2) continue
            const id = i >= count ? i - count : i
            const name = round && scenario === 'renamed' && i % 3 === 0 ? `renamed-${i}.tmp` : `sample-${i}.tmp`
            const target = path.join(root, `folder-${i % 200}`, name)
            const replaced = round && (scenario === 'all-replaced' || scenario === 'half-replaced' && i % 2 === 0 || scenario === 'partial' && i % 200 === 2)
            record(target, (i % 500) + 1 + (round && i % 1000 === 0 ? 1 : 0), `identity-${id}${replaced ? '-new' : ''}`)
          }
          record.flush?.()
          const recordMs = Math.round(performance.now() - start), finishStart = performance.now()
          const timings = []
          if (mode === 'delta') {
            const exec = db.exec.bind(db)
            db.exec = sql => exec(sql === 'DELETE FROM files; INSERT INTO files SELECT * FROM next_files;' ? `
              DELETE FROM files WHERE key NOT IN (SELECT key FROM next_files);
              INSERT INTO files SELECT * FROM next_files WHERE true
              ON CONFLICT(key) DO UPDATE SET folder=excluded.folder,name=excluded.name,bytes=excluded.bytes
              WHERE files.folder IS NOT excluded.folder OR files.name IS NOT excluded.name OR files.bytes IS NOT excluded.bytes;` : sql)
          }
          if (scenario === 'mostly-unchanged' && mode === 'original' && round === 1) {
            const exec = db.exec.bind(db), prepare = db.prepare.bind(db)
            db.exec = sql => {
              const statements = sql.includes('CREATE TEMP TABLE matches') ? sql.split(';').filter(part => part.trim()) : [sql]
              for (const part of statements) {
                const started = performance.now()
                try { exec(part) } finally { timings.push({ sql: part.replace(/\s+/g, ' ').trim().slice(0, 120), ms: Math.round(performance.now() - started) }) }
              }
            }
            db.prepare = sql => {
              const statement = prepare(sql)
              return new Proxy(statement, { get(target, key) {
                const value = target[key]
                if (key === 'run') return (...args) => { const started = performance.now(); try { return value.apply(target, args) } finally { timings.push({ sql: sql.replace(/\s+/g, ' ').trim().slice(0, 120), ms: Math.round(performance.now() - started) }) } }
                return typeof value === 'function' ? value.bind(target) : value
              } })
            }
          }
          implementations[mode](db, { root, rootIdentity: 'fixture', at: at + round * 1000, uncertain: round && scenario === 'partial' ? [path.join(root, 'folder-2')] : [] })
          samples.push({ recordMs, finishMs: Math.round(performance.now() - finishStart), ...(timings.length ? { timings: timings.filter(row => row.ms >= 5) } : {}) })
          db.close(); db = null
        }
        db = openMonitorDatabase(filename, { readOnly: true })
        const digest = createHash('sha256')
        for (const sql of [
          'SELECT f.path,files.name,files.key,files.bytes FROM files JOIN folders f ON f.id=files.folder ORDER BY files.key',
          'SELECT from_at,at,used_before,used_after,unreadable FROM checks ORDER BY id',
          'SELECT at,group_path,is_file,path,before_bytes,after_bytes,added,removed,present_after,file_key FROM events ORDER BY id'
        ]) for (const row of db.prepare(sql).iterate()) digest.update(JSON.stringify(row) + '\n')
        output.push({ scenario, mode, samples, digest: digest.digest('hex') })
      } finally { db?.close() }
    }
    for (let i = 0; i < output.length; i += 4) {
      assert.equal(output[i].digest, output[i + 1].digest, output[i].scenario)
      assert.equal(output[i].digest, output[i + 2].digest, output[i].scenario)
      assert.equal(output[i].digest, output[i + 3].digest, output[i].scenario)
    }
    console.log(JSON.stringify({ syntheticOnly: true, recordsPerCheck: count + 3, twoChecks: true, resultsEqual: true, output }))
  } finally {
    assert.equal(path.dirname(base), os.tmpdir()); assert.ok(path.basename(base).startsWith('tv-monitor-records-bench-'))
    await fs.rm(base, { recursive: true, force: true })
  }
}
run().catch(error => { console.error(error); process.exitCode = 1 })
