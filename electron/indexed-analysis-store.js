const fs = require('node:fs')
const path = require('node:path')
const { DatabaseSync } = require('node:sqlite')
const { indexReader } = require('./unified-index-store')

function openAnalysis(filename, { create = false, kind, readOnly = !create, deferSearchIndexes = false, deferResultSizeIndex = false } = {}) {
  if (fs.existsSync(filename) && fs.lstatSync(filename).isSymbolicLink()) throw Error('分析记录包含链接，已停止。')
  if (create) require('./scan-record-ownership').createRecordFile(filename)
  const db = new DatabaseSync(filename, { readOnly })
  try {
    if (create) {
      db.exec(`PRAGMA journal_mode=MEMORY; PRAGMA synchronous=OFF; PRAGMA temp_store=FILE; PRAGMA cache_size=-32768;
        CREATE TABLE meta(key TEXT PRIMARY KEY,value TEXT NOT NULL);
        CREATE TABLE scopes(id INTEGER PRIMARY KEY,filename TEXT NOT NULL,root TEXT NOT NULL);
        CREATE TABLE refs(id INTEGER PRIMARY KEY,scope INTEGER,file INTEGER,bytes INTEGER,type TEXT NOT NULL,payload TEXT,grouping TEXT);`)
      if (kind !== 'search' && !deferResultSizeIndex) db.exec('CREATE INDEX result_size ON refs(bytes,id)')
      db.prepare('INSERT INTO meta VALUES(?,?)').run('kind', 'TV-unified-analysis-v1')
      db.prepare('INSERT INTO meta VALUES(?,?)').run('analysis', kind)
      if (kind === 'search' && !deferSearchIndexes) db.exec('CREATE INDEX search_order_desc ON refs((bytes IS NULL),bytes DESC,id); CREATE INDEX search_order_asc ON refs((bytes IS NULL),bytes ASC,id);')
    } else {
      if (db.prepare("SELECT value FROM meta WHERE key='kind'").get()?.value !== 'TV-unified-analysis-v1') throw Error('分析记录归属无法确认。')
      if (!readOnly) db.exec('PRAGMA journal_mode=MEMORY; PRAGMA synchronous=OFF; PRAGMA temp_store=FILE; PRAGMA cache_size=-32768;')
    }
    return db
  } catch (error) { db.close(); throw error }
}

function analysisWriter(filename, kind, { deferResultSizeIndex = false } = {}) {
  const db = openAnalysis(filename, { create: true, kind, deferSearchIndexes: kind === 'search', deferResultSizeIndex })
  const scope = db.prepare('INSERT INTO scopes VALUES(?,?,?)')
  const add = db.prepare('INSERT INTO refs(scope,file,bytes,type,payload,grouping) VALUES(?,?,?,?,?,?)')
  const addFiles = kind === 'search' ? db.prepare('INSERT INTO refs(scope,file,bytes,type,payload,grouping) VALUES ' + Array(200).fill("(?,?,?,'file',NULL,NULL)").join(',')) : null
  const addBatch = kind === 'search' ? null : db.prepare('INSERT INTO refs(scope,file,bytes,type,payload,grouping) VALUES ' + Array(200).fill('(?,?,?,?,?,?)').join(','))
  const pending = []
  function flushRows() {
    if (!pending.length) return
    if (addFiles) {
      if (pending.length === 600) addFiles.run(...pending)
      else for (let i = 0; i < pending.length; i += 3) add.run(pending[i], pending[i + 1], pending[i + 2], 'file', null, null)
    } else {
      if (pending.length === 1200) addBatch.run(...pending)
      else for (let i = 0; i < pending.length; i += 6) add.run(pending[i], pending[i + 1], pending[i + 2], pending[i + 3], pending[i + 4], pending[i + 5])
    }
    pending.length = 0
  }
  let count = 0
  db.exec('BEGIN')
  return {
    scope: (id, snapshot) => scope.run(id, snapshot.filename, snapshot.root),
    add(scopeId, file, bytes, type = 'file', payload = null, grouping = null) {
      if (addFiles && type === 'file' && payload == null && grouping == null) {
        pending.push(scopeId, file, bytes)
        if (pending.length === 600) flushRows()
      } else if (addBatch) {
        pending.push(scopeId, file, bytes, type, payload == null ? null : JSON.stringify(payload), grouping)
        if (pending.length === 1200) flushRows()
      } else {
        flushRows()
        add.run(scopeId, file, bytes, type, payload == null ? null : JSON.stringify(payload), grouping)
      }
      if (++count % 20000 === 0) { flushRows(); db.exec('COMMIT; BEGIN') }
    },
    finish() {
      flushRows()
      if (kind === 'search') db.exec('CREATE INDEX search_order_desc ON refs((bytes IS NULL),bytes DESC,id,type); CREATE INDEX search_order_asc ON refs((bytes IS NULL),bytes ASC,id,type)')
      db.exec('COMMIT'); db.close()
    },
    metadata(key, value) { db.prepare('INSERT OR REPLACE INTO meta VALUES(?,?)').run(key, JSON.stringify(value)) },
    close() { try { db.exec('ROLLBACK') } finally { db.close() } }
  }
}

function materialize(db, readers, filename, rows) {
  const scopes = new Map(db.prepare('SELECT * FROM scopes').all().map(row => [row.id, row]))
  const ids = new Map(), files = new Map()
  for (const row of rows) {
    if (row.type === 'software') continue
    const scope = scopes.get(row.scope)
    if (!scope || path.dirname(scope.filename) !== path.dirname(filename) || !/^snapshot-[a-f0-9-]{36}\.sqlite$/.test(path.basename(scope.filename))) throw Error('关联的扫描记录已失效。')
    if (!ids.has(scope.id)) ids.set(scope.id, new Set())
    ids.get(scope.id).add(row.file)
  }
  for (const [scopeId, fileIds] of ids) {
    if (!readers.has(scopeId)) readers.set(scopeId, indexReader(scopes.get(scopeId).filename))
    files.set(scopeId, readers.get(scopeId).filesByIds([...fileIds]))
  }
  return rows.map(row => {
    if (row.type === 'software') return JSON.parse(row.payload)
    const file = files.get(row.scope).get(row.file)
    if (!file) throw Error('文件清单已经变化，请重新查找。')
    return { ...file, id: 'search-' + row.id, kind: 'file' }
  })
}

function analysisPage(filename, { offset = 0, limit = 50, ascending = false, kind = 'all' } = {}) {
  const db = openAnalysis(filename), readers = new Map()
  try {
    const filter = kind === 'all' ? '' : 'WHERE type=?', args = kind === 'all' ? [] : [kind]
    const total = db.prepare('SELECT count(*) AS n FROM refs ' + filter).get(...args).n
    const rows = db.prepare(`SELECT * FROM refs ${filter} ORDER BY bytes IS NULL,bytes ${ascending ? 'ASC' : 'DESC'},id LIMIT ? OFFSET ?`).all(...args, Math.max(1, Math.min(200, limit)), Math.max(0, offset))
    const items = materialize(db, readers, filename, rows)
    return { items, total, offset, limit }
  } finally { for (const reader of readers.values()) reader.close(); db.close() }
}

function createAnalysisPageReader(filename) {
  const db = openAnalysis(filename), counts = new Map()
  let initial
  try { initial = fs.lstatSync(filename, { bigint: true }) } catch (error) { db.close(); throw error }
  const versionQuery = db.prepare('PRAGMA data_version'), anchor = db.prepare("SELECT value FROM meta WHERE key='kind'")
  let version, cursor
  const currentVersion = () => versionQuery.get().data_version
  function sequential(kind, ascending, limit, boundary, backwards) {
    const filter = kind === 'all' ? '' : ' AND type=?', typeArgs = kind === 'all' ? [] : [kind]
    const rows = []
    const add = (where, args, order) => {
      if (rows.length >= limit) return
      rows.push(...db.prepare(`SELECT * FROM refs WHERE ${where}${filter} ORDER BY ${order} LIMIT ?`).all(...args, ...typeArgs, limit - rows.length))
    }
    const idOrder = backwards ? 'DESC' : 'ASC'
    if (boundary.bytes == null) {
      add(`(bytes IS NULL)=1 AND bytes IS NULL AND id${backwards ? '<' : '>'}?`, [boundary.id], `id ${idOrder}`)
      if (backwards) add('(bytes IS NULL)=0', [], `bytes ${ascending ? 'DESC' : 'ASC'},id DESC`)
    } else {
      add(`(bytes IS NULL)=0 AND bytes=? AND id${backwards ? '<' : '>'}?`, [boundary.bytes, boundary.id], `id ${idOrder}`)
      const greater = backwards ? !ascending : ascending
      add(`(bytes IS NULL)=0 AND bytes${greater ? '>' : '<'}?`, [boundary.bytes], `bytes ${greater ? 'ASC' : 'DESC'},id ${idOrder}`)
      if (!backwards) add('(bytes IS NULL)=1 AND bytes IS NULL', [], 'id ASC')
    }
    return backwards ? rows.reverse() : rows
  }
  function page({ offset = 0, limit = 50, ascending = false, kind = 'all' } = {}) {
    const currentFile = fs.lstatSync(filename, { bigint: true })
    if (currentFile.isSymbolicLink() || currentFile.dev !== initial.dev || currentFile.ino !== initial.ino || currentFile.birthtimeNs !== initial.birthtimeNs) throw Error('分析记录已变化，请重新查找。')
    db.exec('BEGIN')
    const readers = new Map(); let success = false
    try {
      const before = currentVersion()
      if (anchor.get()?.value !== 'TV-unified-analysis-v1') throw Error('分析记录归属无法确认。')
      const current = currentVersion()
      if (before !== current || current !== version) { counts.clear(); cursor = null; version = current }
      const filter = kind === 'all' ? '' : 'WHERE type=?', args = kind === 'all' ? [] : [kind]
      let total = counts.get(kind)
      if (total === undefined) { total = db.prepare('SELECT count(*) AS n FROM refs ' + filter).get(...args).n; counts.set(kind, total) }
      const start = Math.max(0, offset), size = Math.max(1, Math.min(200, limit)), direction = Boolean(ascending)
      let rows
      const compatible = cursor && cursor.kind === kind && cursor.ascending === direction && cursor.limit === size && Number.isSafeInteger(start)
      if (compatible && start === cursor.offset + cursor.length) rows = sequential(kind, direction, size, cursor.last, false)
      else if (compatible && start + size === cursor.offset) rows = sequential(kind, direction, size, cursor.first, true)
      else if (Number.isSafeInteger(start) && Number.isSafeInteger(size) && start >= total) rows = []
      else if (Number.isSafeInteger(start) && Number.isSafeInteger(size) && start > total / 2) {
        const take = Math.min(size, total - start), skip = total - start - take
        rows = db.prepare(`SELECT * FROM refs ${filter} ORDER BY (bytes IS NULL) DESC,bytes ${direction ? 'DESC' : 'ASC'},id DESC LIMIT ? OFFSET ?`).all(...args, take, skip).reverse()
      } else rows = db.prepare(`SELECT * FROM refs ${filter} ORDER BY bytes IS NULL,bytes ${direction ? 'ASC' : 'DESC'},id LIMIT ? OFFSET ?`).all(...args, size, start)
      const items = materialize(db, readers, filename, rows)
      cursor = rows.length ? { kind, ascending: direction, limit: size, offset: start, length: rows.length,
        first: { id: rows[0].id, bytes: rows[0].bytes }, last: { id: rows.at(-1).id, bytes: rows.at(-1).bytes } } : null
      success = true
      return { items, total, offset, limit }
    } finally {
      for (const reader of readers.values()) reader.close()
      db.exec(success ? 'COMMIT' : 'ROLLBACK')
      if (!success || currentVersion() !== version) { counts.clear(); cursor = null; version = undefined }
    }
  }
  return { page, close: () => db.close() }
}
module.exports = { openAnalysis, analysisWriter, analysisPage, createAnalysisPageReader }
