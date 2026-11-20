const { parentPort, workerData } = require('node:worker_threads')
const fs = require('node:fs/promises')
const { lstatSync } = require('node:fs')
const { indexReader, openIndex, stamp } = require('./unified-index-store')

async function update({ root, snapshot, paths }) {
  if (stamp(await fs.lstat(root, { bigint: true })) !== snapshot.state.rootIdentity) return null
  let reader, db
  try {
    reader = indexReader(snapshot.filename)
    db = openIndex(snapshot.filename, { readOnly: false })
    db.exec('PRAGMA temp_store=FILE; CREATE TEMP TABLE missing_ids(id INTEGER PRIMARY KEY);')
    const missing = db.prepare('INSERT OR IGNORE INTO missing_ids VALUES(?)')
    for (const target of paths) {
      const exact = reader.file(target)
      for (const row of exact ? [exact] : reader.files(target, { folderFirst: true })) {
        try { lstatSync(row.path) } catch (error) { if (['ENOENT', 'ENOTDIR'].includes(error.code)) missing.run(Number(row.id)) }
      }
    }
    reader.close(); reader = null
    if (stamp(await fs.lstat(root, { bigint: true })) !== snapshot.state.rootIdentity) return null
    db.exec('BEGIN; DELETE FROM files WHERE id IN(SELECT id FROM missing_ids);')
    const state = { ...snapshot.state, files: db.prepare('SELECT count(*) AS n FROM files').get().n, localUpdateAt: new Date().toISOString() }
    db.prepare('INSERT OR REPLACE INTO meta VALUES(?,?)').run('state', JSON.stringify(state)); db.exec('COMMIT')
    return state
  } catch (error) {
    try { db?.exec('ROLLBACK') } catch {}
    throw error
  } finally { try { reader?.close() } catch {}; try { db?.close() } catch {} }
}
update(workerData).then(state => parentPort.postMessage({ state }), error => parentPort.postMessage({ error: error.message }))
