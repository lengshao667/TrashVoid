const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { createHash } = require('node:crypto')
const { pathToFileURL } = require('node:url')
const Module = require('node:module')
const { indexReader, indexWriter, stamp } = require('../electron/unified-index-store')
const { openMonitorDatabase, beginSnapshot, finishSnapshot, inside } = require('../electron/disk-monitor-store')
const { compareIndexedSnapshot } = require('../electron/indexed-monitor')

// Experimental comparison only: a single SQL operation has no cancellation checkpoints.
async function compareBulkPrototype({ snapshot, root, database, excluded = [] }) {
  const reader = indexReader(snapshot.filename), db = openMonitorDatabase(database)
  try {
    const where = reader.referenceSelection(root), uri = pathToFileURL(snapshot.filename); uri.searchParams.set('mode', 'ro')
    db.prepare('ATTACH DATABASE ? AS scan_source').run(uri.href)
    const internal = path.dirname(snapshot.filename), unknown = reader.issues().map(row => row.path)
    db.function('tv_include', (directory, name, mtime, ctime) => {
      BigInt(mtime); BigInt(ctime)
      const target = path.join(directory, name)
      return inside(target, internal) || excluded.some(prefix => inside(target, prefix)) ? 0 : 1
    })
    db.function('tv_identity', (dev, ino, birth, directory, name) => {
      const id = ino instanceof Uint8Array && ino.length === 8 ? String(Buffer.from(ino).readBigUInt64LE()) : String(ino ?? 0)
      return id !== '0' ? `${dev}:${id}:${birth}` : 'path:' + path.join(directory, name).toLowerCase()
    })
    beginSnapshot(db)
    db.exec('CREATE TEMP TABLE input_rows(id INTEGER PRIMARY KEY,folder TEXT NOT NULL,name TEXT NOT NULL,bytes INTEGER NOT NULL,identity TEXT NOT NULL)')
    db.prepare(`INSERT INTO input_rows SELECT f.id,d.path,f.name,f.bytes,tv_identity(f.dev,f.ino,CAST(f.birth AS TEXT),d.path,f.name)
      FROM scan_source.files f JOIN scan_source.folders d ON d.id=f.folder WHERE ${where.sql}
      AND tv_include(d.path,f.name,CAST(f.mtime AS TEXT),CAST(f.ctime AS TEXT))=1 ORDER BY f.id`).run(...where.args)
    const files = db.prepare('SELECT count(*) AS n FROM input_rows').get().n
    db.exec(`INSERT OR IGNORE INTO folders(path) SELECT folder FROM input_rows GROUP BY folder ORDER BY min(id);
      INSERT OR IGNORE INTO next_files SELECT b.identity,f.id,b.name,b.bytes FROM input_rows b JOIN folders f ON f.path=b.folder ORDER BY b.id;`)
    const result = finishSnapshot(db, { root, rootIdentity: snapshot.state.rootIdentity.split(':').slice(0, 2).join(':'),
      at: Date.parse(snapshot.state.scannedAt), usedBytes: null, uncertain: unknown })
    return { ...result, files, directories: snapshot.state.directories, source: 'prototype' }
  } catch (error) { try { db.exec('ROLLBACK') } catch {}; throw error }
  finally { reader.close(); db.close() }
}

async function run() {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'tv-monitor-e2e-bench-'))
  try {
    const root = path.join(base, 'data'), records = path.join(base, 'records'), count = 50000
    await fs.mkdir(root); await fs.mkdir(records)
    const stat = await fs.lstat(root, { bigint: true }), at = Date.now() - 10000, snapshots = []
    for (let round = 0; round < 2; round++) {
      const filename = path.join(records, `snapshot-${round}.sqlite`), writer = indexWriter(filename), rootId = writer.directory(root, stat)
      const folders = Array.from({ length: 50 }, (_, i) => { const target = path.join(root, `目录-${i}`); return { target, id: writer.directory(target, { ...stat, ino: BigInt(i + 2) }, rootId) } })
      let files = 0
      for (let i = 0; i < count; i++) {
        if (round && i % 7777 === 0) continue
        const folder = folders[i % folders.length], name = round && i % 997 === 0 ? `改名-${i}.tmp` : `样本-${i}.tmp`
        writer.file(path.join(folder.target, name), { ...stat, size: BigInt(i % 4096 + 1 + (round && i % 100 === 0 ? 3 : 0)), ino: i % 12001 === 0 ? 0n : BigInt(i % 49000 + 1000), nlink: 1n }, folder.id)
        files++
      }
      if (round) writer.issue(path.join(root, '目录-7'), 'EACCES')
      const state = { root, rootIdentity: stamp(stat), files, directories: folders.length + 1, scannedAt: new Date(at + round * 1000).toISOString(), partial: Boolean(round) }
      writer.finish(state); snapshots.push({ filename, state })
    }
    const modulePath = path.resolve(__dirname, '../electron/indexed-monitor.js'), source = await fs.readFile(modulePath, 'utf8')
    const marker = 'const excludedPath = insideMatcher([internalRecords, ...excluded])'
    assert.ok(source.includes(marker))
    const legacy = new Module(modulePath, module); legacy.filename = modulePath; legacy.paths = Module._nodeModulePaths(path.dirname(modulePath))
    legacy._compile(source.replace('finishSnapshot, insideMatcher', 'finishSnapshot, inside').replace(marker,
      'const excludedPath = target => inside(target, internalRecords) || excluded.some(prefix => inside(target, prefix))'), modulePath)
    const output = []
    for (const [runNumber, [mode, compare]] of [['previous', legacy.exports.compareIndexedSnapshot], ['indexed', compareIndexedSnapshot], ['sql-prototype', compareBulkPrototype], ['indexed', compareIndexedSnapshot], ['previous', legacy.exports.compareIndexedSnapshot]].entries()) {
      const database = path.join(base, `${mode}-${runNumber}.sqlite`), samples = []
      for (const snapshot of snapshots) {
        const start = performance.now(), result = await compare({ snapshot, root, database, excluded: [path.join(root, '目录-3')] })
        samples.push({ elapsedMs: Math.round(performance.now() - start), files: result.files, baseline: result.baseline })
      }
      const db = openMonitorDatabase(database, { readOnly: true }), hash = createHash('sha256')
      try {
        for (const sql of [
          'SELECT files.key,f.path,files.name,files.bytes FROM files JOIN folders f ON f.id=files.folder ORDER BY files.key',
          'SELECT from_at,at,unreadable FROM checks ORDER BY id',
          'SELECT at,group_path,is_file,path,before_bytes,after_bytes,added,removed,present_after,file_key FROM events ORDER BY id'
        ]) for (const row of db.prepare(sql).iterate()) hash.update(JSON.stringify(row) + '\n')
      } finally { db.close() }
      output.push({ mode, samples, digest: hash.digest('hex') })
    }
    for (const row of output.slice(1)) {
      assert.equal(output[0].digest, row.digest)
      assert.deepEqual(output[0].samples.map(({ files, baseline }) => ({ files, baseline })), row.samples.map(({ files, baseline }) => ({ files, baseline })))
    }
    console.log(JSON.stringify({ syntheticOnly: true, metadataRecords: count, twoChecks: true, excludedFolder: true, pathsSizesIdentitiesAndEventsEqual: true, output }))
  } finally {
    assert.equal(path.dirname(base), os.tmpdir()); assert.ok(path.basename(base).startsWith('tv-monitor-e2e-bench-'))
    await fs.rm(base, { recursive: true, force: true })
  }
}
run().catch(error => { console.error(error); process.exitCode = 1 })
