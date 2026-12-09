'use strict'

const fs = require('node:fs')
const path = require('node:path')
const { createHash } = require('node:crypto')
const { DatabaseSync } = require('node:sqlite')
const { Worker } = require('node:worker_threads')

const FTS_KIND = 'TV-search-fts-v1'
const MAX_FTS_FILES = 2
const activeBuilds = new Map()

function normalizeKey(value) {
  return process.platform === 'win32' ? path.resolve(value).toLowerCase() : path.resolve(value)
}

function ftsPathForSnapshot(cacheDir, indexFilename) {
  if (!cacheDir || !indexFilename) return ''
  const digest = createHash('sha256')
    .update(normalizeKey(indexFilename))
    .digest('hex')
    .slice(0, 24)
  return path.join(cacheDir, `search-fts-${digest}.sqlite`)
}

function snapshotStamp(indexFilename, dataVersion) {
  const stat = fs.lstatSync(indexFilename, { bigint: true })
  if (!stat.isFile() || stat.isSymbolicLink()) return ''
  return [
    FTS_KIND,
    String(stat.dev),
    String(stat.ino),
    String(stat.birthtimeNs),
    String(stat.mtimeNs),
    String(stat.size),
    String(dataVersion)
  ].join(':')
}

function isPlainFile(target) {
  try {
    const stat = fs.lstatSync(target)
    return stat.isFile() && !stat.isSymbolicLink()
  } catch {
    return false
  }
}

function canUseFtsQuery(query) {
  const q = String(query || '').trim()
  if (!q || /[\\/:]/.test(q)) return false
  return [...q].length >= 3
}

function ftsMatchLiteral(needle) {
  return '"' + String(needle).toLowerCase().replace(/"/g, '""') + '"'
}

function pruneFtsCaches(cacheDir, keepFilename) {
  try {
    const entries = fs.readdirSync(cacheDir, { withFileTypes: true })
      .filter(e => e.isFile() && /^search-fts-[a-f0-9]{24}\.sqlite$/.test(e.name))
      .map(e => {
        const full = path.join(cacheDir, e.name)
        let mtimeMs = 0
        try { mtimeMs = fs.lstatSync(full).mtimeMs } catch {}
        return { full, mtimeMs }
      })
      .sort((a, b) => b.mtimeMs - a.mtimeMs)
    const keepKey = keepFilename ? normalizeKey(keepFilename) : ''
    let kept = 0
    for (const entry of entries) {
      if (keepKey && normalizeKey(entry.full) === keepKey) { kept++; continue }
      if (++kept <= MAX_FTS_FILES) continue
      try { fs.unlinkSync(entry.full) } catch {}
    }
  } catch {}
}

function buildFtsCacheSync(indexFilename, cacheFilename, expectedStamp) {
  if (!indexFilename || !cacheFilename || !expectedStamp) return false
  const cacheDir = path.dirname(cacheFilename)
  try { fs.mkdirSync(cacheDir, { recursive: true }) } catch { return false }
  const tmpFile = `${cacheFilename}.tmp-${process.pid}-${Date.now()}`
  let db, src
  try {
    src = new DatabaseSync(indexFilename, { readOnly: true })
    src.exec('PRAGMA cache_size=-65536;')
    db = new DatabaseSync(tmpFile)
    db.exec(`PRAGMA journal_mode=OFF; PRAGMA synchronous=OFF; PRAGMA temp_store=MEMORY; PRAGMA cache_size=-131072;
      CREATE TABLE meta(key TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE folder_edges(id INTEGER PRIMARY KEY, parent INTEGER);
      CREATE VIRTUAL TABLE fts_files USING fts5(name, content='', contentless_delete=0, tokenize='trigram');
      CREATE VIRTUAL TABLE fts_folders USING fts5(name, content='', contentless_delete=0, tokenize='trigram');`)
    const insMeta = db.prepare('INSERT INTO meta VALUES(?,?)')
    insMeta.run('kind', FTS_KIND)
    insMeta.run('stamp', expectedStamp)

    // Populate folder edges and folder basenames (much smaller and faster than full paths).
    const insEdge = db.prepare('INSERT INTO folder_edges VALUES(?,?)')
    const insFolderFts = db.prepare('INSERT INTO fts_folders(rowid, name) VALUES(?,?)')
    const sep = path.sep
    db.exec('BEGIN')
    for (const row of src.prepare('SELECT id, parent, k FROM folders').iterate()) {
      insEdge.run(row.id, row.parent)
      const k = row.k || ''
      const trimmed = k.length > 3 && k.endsWith(sep) ? k.slice(0, -1) : k
      const idx = trimmed.lastIndexOf(sep)
      const base = idx >= 0 && idx < trimmed.length - 1 ? trimmed.slice(idx + 1) : ''
      if (base && base.length >= 3) insFolderFts.run(row.id, base)
    }
    db.exec('COMMIT')
    db.exec('CREATE INDEX folder_edges_parent ON folder_edges(parent)')

    // Populate file basenames in chunks to keep memory bounded.
    const insFileFts = db.prepare('INSERT INTO fts_files(rowid, name) VALUES(?,?)')
    const fileStmt = src.prepare('SELECT id, name FROM files WHERE id>? ORDER BY id LIMIT 50000')
    let cursor = 0
    for (;;) {
      const rows = fileStmt.all(cursor)
      if (!rows.length) break
      cursor = rows[rows.length - 1].id
      db.exec('BEGIN')
      for (const row of rows) {
        if (row.name && row.name.length >= 3) insFileFts.run(row.id, row.name.toLowerCase())
      }
      db.exec('COMMIT')
    }

    src.close(); src = null
    db.close(); db = null
    try { fs.unlinkSync(cacheFilename) } catch {}
    fs.renameSync(tmpFile, cacheFilename)
    pruneFtsCaches(cacheDir, cacheFilename)
    return true
  } catch {
    try { src?.close() } catch {}
    try { db?.close() } catch {}
    try { fs.unlinkSync(tmpFile) } catch {}
    return false
  }
}

function queryFtsCache(cacheFilename, expectedStamp, query) {
  if (!cacheFilename || !expectedStamp || !canUseFtsQuery(query) || !isPlainFile(cacheFilename)) return null
  let db
  try {
    db = new DatabaseSync(cacheFilename, { readOnly: true })
    db.exec('PRAGMA cache_size=-32768;')
    const kind = db.prepare("SELECT value FROM meta WHERE key='kind'").get()?.value
    const stamp = db.prepare("SELECT value FROM meta WHERE key='stamp'").get()?.value
    if (kind !== FTS_KIND || stamp !== expectedStamp) return null
    const literal = ftsMatchLiteral(query.trim())
    const fileIds = db.prepare('SELECT rowid AS id FROM fts_files WHERE fts_files MATCH ?').all(literal).map(r => r.id)
    const folderIds = db.prepare(`WITH RECURSIVE tree(id) AS (
      SELECT rowid FROM fts_folders WHERE fts_folders MATCH ?
      UNION
      SELECT e.id FROM folder_edges e JOIN tree t ON e.parent = t.id
    ) SELECT id FROM tree`).all(literal).map(r => r.id)
    return { fileIds, folderIds }
  } catch {
    return null
  } finally {
    try { db?.close() } catch {}
  }
}

function scheduleFtsBuild(cacheDir, indexFilename, expectedStamp) {
  if (!cacheDir || !indexFilename || !expectedStamp) return
  const cacheFilename = ftsPathForSnapshot(cacheDir, indexFilename)
  if (!cacheFilename) return
  const buildKey = cacheFilename + '|' + expectedStamp
  if (activeBuilds.has(buildKey)) return
  if (isPlainFile(cacheFilename)) {
    try {
      const db = new DatabaseSync(cacheFilename, { readOnly: true })
      const ok = db.prepare("SELECT value FROM meta WHERE key='kind'").get()?.value === FTS_KIND
        && db.prepare("SELECT value FROM meta WHERE key='stamp'").get()?.value === expectedStamp
      db.close()
      if (ok) return
    } catch {}
  }
  const worker = new Worker(path.join(__dirname, 'search-fts-worker.js'), {
    workerData: { indexFilename, cacheFilename, expectedStamp }
  })
  worker.unref()
  activeBuilds.set(buildKey, worker)
  const done = () => { if (activeBuilds.get(buildKey) === worker) activeBuilds.delete(buildKey) }
  worker.on('exit', done)
  worker.on('error', done)
}

function stopAllFtsBuilds() {
  for (const worker of activeBuilds.values()) {
    try { worker.terminate() } catch {}
  }
  activeBuilds.clear()
}

module.exports = {
  FTS_KIND,
  ftsPathForSnapshot,
  snapshotStamp,
  canUseFtsQuery,
  buildFtsCacheSync,
  queryFtsCache,
  scheduleFtsBuild,
  stopAllFtsBuilds
}
