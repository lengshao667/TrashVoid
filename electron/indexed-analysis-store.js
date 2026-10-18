const fs = require('node:fs')
const path = require('node:path')
const { DatabaseSync } = require('node:sqlite')
const { indexReader } = require('./unified-index-store')

function openAnalysis(filename, { create = false, kind, readOnly = !create } = {}) {
  if (fs.existsSync(filename) && fs.lstatSync(filename).isSymbolicLink()) throw Error('分析记录包含链接，已停止。')
  if (create) require('./scan-record-ownership').createRecordFile(filename)
  const db = new DatabaseSync(filename, { readOnly })
  try {
    if (create) {
      db.exec(`PRAGMA temp_store=FILE; PRAGMA cache_size=-4096;
        CREATE TABLE meta(key TEXT PRIMARY KEY,value TEXT NOT NULL);
        CREATE TABLE scopes(id INTEGER PRIMARY KEY,filename TEXT NOT NULL,root TEXT NOT NULL);
        CREATE TABLE refs(id INTEGER PRIMARY KEY,scope INTEGER,file INTEGER,bytes INTEGER,type TEXT NOT NULL,payload TEXT,grouping TEXT);
        CREATE INDEX result_size ON refs(bytes,id);`)
      db.prepare('INSERT INTO meta VALUES(?,?)').run('kind', 'TV-unified-analysis-v1')
      db.prepare('INSERT INTO meta VALUES(?,?)').run('analysis', kind)
    } else if (db.prepare("SELECT value FROM meta WHERE key='kind'").get()?.value !== 'TV-unified-analysis-v1') throw Error('分析记录归属无法确认。')
    return db
  } catch (error) { db.close(); throw error }
}

function analysisWriter(filename, kind) {
  const db = openAnalysis(filename, { create: true, kind })
  const scope = db.prepare('INSERT INTO scopes VALUES(?,?,?)')
  const add = db.prepare('INSERT INTO refs(scope,file,bytes,type,payload,grouping) VALUES(?,?,?,?,?,?)')
  let count = 0
  db.exec('BEGIN')
  return {
    scope: (id, snapshot) => scope.run(id, snapshot.filename, snapshot.root),
    add(scopeId, file, bytes, type = 'file', payload = null, grouping = null) {
      add.run(scopeId, file, bytes, type, payload == null ? null : JSON.stringify(payload), grouping)
      if (++count % 2000 === 0) db.exec('COMMIT; BEGIN')
    },
    finish() { db.exec('COMMIT'); db.close() },
    metadata(key, value) { db.prepare('INSERT OR REPLACE INTO meta VALUES(?,?)').run(key, JSON.stringify(value)) },
    close() { try { db.exec('ROLLBACK') } finally { db.close() } }
  }
}

function analysisPage(filename, { offset = 0, limit = 50, ascending = false, kind = 'all' } = {}) {
  const db = openAnalysis(filename), readers = new Map()
  try {
    const filter = kind === 'all' ? '' : 'WHERE type=?', args = kind === 'all' ? [] : [kind]
    const total = db.prepare('SELECT count(*) AS n FROM refs ' + filter).get(...args).n
    const rows = db.prepare(`SELECT * FROM refs ${filter} ORDER BY bytes IS NULL,bytes ${ascending ? 'ASC' : 'DESC'},id LIMIT ? OFFSET ?`).all(...args, Math.max(1, Math.min(200, limit)), Math.max(0, offset))
    const scopes = new Map(db.prepare('SELECT * FROM scopes').all().map(row => [row.id, row]))
    const items = rows.map(row => {
      if (row.type === 'software') return JSON.parse(row.payload)
      const scope = scopes.get(row.scope)
      if (!scope || path.dirname(scope.filename) !== path.dirname(filename) || !/^snapshot-[a-f0-9-]{36}\.sqlite$/.test(path.basename(scope.filename))) throw Error('关联的扫描记录已失效。')
      if (!readers.has(scope.id)) readers.set(scope.id, indexReader(scope.filename))
      const file = readers.get(scope.id).fileById(row.file)
      if (!file) throw Error('文件清单已经变化，请重新查找。')
      return { ...file, id: 'search-' + row.id, kind: 'file' }
    })
    return { items, total, offset, limit }
  } finally { for (const reader of readers.values()) reader.close(); db.close() }
}
module.exports = { openAnalysis, analysisWriter, analysisPage }
