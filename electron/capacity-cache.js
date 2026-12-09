'use strict'

const fs = require('node:fs')
const path = require('node:path')
const { createHash } = require('node:crypto')
const { DatabaseSync } = require('node:sqlite')

const CACHE_KIND = 'TV-capacity-cache-v1'
const MAX_CACHED_FILES = 4

function normalizeKey(value) {
  return process.platform === 'win32' ? path.resolve(value).toLowerCase() : path.resolve(value)
}

function cachePathForSnapshot(cacheDir, indexFilename, root) {
  if (!cacheDir || !indexFilename || !root) return ''
  const digest = createHash('sha256')
    .update(normalizeKey(indexFilename) + '\0' + normalizeKey(root))
    .digest('hex')
    .slice(0, 24)
  return path.join(cacheDir, `capacity-${digest}.sqlite`)
}

function buildSnapshotStamp(initialStat, dataVersion, rootKey) {
  return [
    CACHE_KIND,
    String(initialStat.dev),
    String(initialStat.ino),
    String(initialStat.birthtimeNs),
    String(initialStat.mtimeNs),
    String(initialStat.size),
    String(dataVersion),
    rootKey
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

function openCapacityCache(cacheFilename, expectedStamp, rootKey) {
  if (!cacheFilename || !isPlainFile(cacheFilename)) return null
  let db
  try {
    db = new DatabaseSync(cacheFilename, { readOnly: true })
    db.exec('PRAGMA cache_size=-16384;')
    const kind = db.prepare("SELECT value FROM meta WHERE key='kind'").get()?.value
    const stamp = db.prepare("SELECT value FROM meta WHERE key='stamp'").get()?.value
    const savedRoot = db.prepare("SELECT value FROM meta WHERE key='rootKey'").get()?.value
    if (kind !== CACHE_KIND || stamp !== expectedStamp || savedRoot !== rootKey) {
      db.close()
      return null
    }
    const summaryRaw = db.prepare("SELECT value FROM meta WHERE key='summary'").get()?.value
    if (!summaryRaw) { db.close(); return null }
    const summary = JSON.parse(summaryRaw)
    const stmtNode = db.prepare('SELECT node_key,name,path,kind,bytes,files,directories,unreadable,duplicate_links,direct_files,mtime_ms,has_children FROM nodes WHERE node_key=? LIMIT 1')
    const stmtCount = db.prepare('SELECT count(*) AS n FROM nodes WHERE parent_key=?')
    const stmtChildren = db.prepare('SELECT name,path,kind,bytes,files,directories,unreadable,duplicate_links,direct_files,mtime_ms,has_children FROM nodes WHERE parent_key=? ORDER BY ord LIMIT ? OFFSET ?')
    const toRow = row => ({
      name: row.name,
      path: row.path,
      kind: row.kind,
      bytes: row.bytes,
      files: row.files,
      directories: row.directories,
      unreadable: row.unreadable,
      linksSkipped: 0,
      duplicateLinks: row.duplicate_links,
      directFiles: row.direct_files,
      mtimeMs: row.mtime_ms,
      children: [],
      hasChildren: row.has_children === 1
    })
    return {
      summary,
      nodeByKey(targetKey) {
        const row = stmtNode.get(targetKey)
        return row ? toRow(row) : null
      },
      childCount(parentKey) {
        return Number(stmtCount.get(parentKey)?.n || 0)
      },
      childrenPage(parentKey, offset = 0, limit = 30) {
        return stmtChildren.all(parentKey, limit, offset).map(toRow)
      },
      close() { try { db.close() } catch {} }
    }
  } catch {
    try { db?.close() } catch {}
    return null
  }
}

function pruneCapacityCaches(cacheDir, keepFilename) {
  try {
    const entries = fs.readdirSync(cacheDir, { withFileTypes: true })
      .filter(e => e.isFile() && /^capacity-[a-f0-9]{24}\.sqlite$/.test(e.name))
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
      if (++kept <= MAX_CACHED_FILES) continue
      try { fs.unlinkSync(entry.full) } catch {}
    }
  } catch {}
}

function writeCapacityCache(cacheFilename, stamp, rootKey, result, isAborted = () => false) {
  if (!cacheFilename || !result || result.cancelled || isAborted()) return false
  const cacheDir = path.dirname(cacheFilename)
  try { fs.mkdirSync(cacheDir, { recursive: true }) } catch { return false }
  const tmpFile = `${cacheFilename}.tmp-${process.pid}-${Date.now()}`
  let db
  try {
    db = new DatabaseSync(tmpFile)
    db.exec(`PRAGMA journal_mode=OFF; PRAGMA synchronous=OFF; PRAGMA temp_store=MEMORY; PRAGMA cache_size=-65536;
      CREATE TABLE meta(key TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE nodes(
        parent_key TEXT NOT NULL,
        ord INTEGER NOT NULL,
        node_key TEXT NOT NULL,
        name TEXT NOT NULL,
        path TEXT NOT NULL,
        kind TEXT NOT NULL,
        bytes INTEGER NOT NULL,
        files INTEGER NOT NULL,
        directories INTEGER NOT NULL,
        unreadable INTEGER NOT NULL,
        duplicate_links INTEGER NOT NULL,
        direct_files INTEGER NOT NULL,
        mtime_ms REAL NOT NULL,
        has_children INTEGER NOT NULL
      );`)
    const { roots, ...summaryRest } = result
    const summary = { ...summaryRest, rootCount: Array.isArray(roots) ? roots.length : 0 }
    const insMeta = db.prepare('INSERT INTO meta VALUES(?,?)')
    insMeta.run('kind', CACHE_KIND)
    insMeta.run('stamp', stamp)
    insMeta.run('rootKey', rootKey)
    insMeta.run('summary', JSON.stringify(summary))
    const insNode = db.prepare('INSERT INTO nodes VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)')
    const win32 = process.platform === 'win32'
    const fastKey = target => win32 ? target.toLowerCase() : target
    db.exec('BEGIN')
    const stack = [{ parentKey: rootKey, children: roots || [] }]
    let count = 0
    while (stack.length) {
      if (isAborted()) {
        db.exec('ROLLBACK')
        db.close()
        try { fs.unlinkSync(tmpFile) } catch {}
        return false
      }
      const { parentKey, children } = stack.pop()
      for (let ord = 0; ord < children.length; ord++) {
        const ch = children[ord]
        const nodeKey = fastKey(ch.path)
        const hasKids = ch.hasChildren || (ch.children && ch.children.length > 0) || (ch.directFiles || 0) > 0
        insNode.run(
          parentKey, ord, nodeKey, ch.name, ch.path, ch.kind,
          ch.bytes || 0, ch.files || 0, ch.directories || 0,
          ch.unreadable || 0, ch.duplicateLinks || 0, ch.directFiles || 0,
          ch.mtimeMs || 0, hasKids ? 1 : 0
        )
        if (ch.kind === 'folder' && ch.children && ch.children.length) {
          stack.push({ parentKey: nodeKey, children: ch.children })
        }
        count++
      }
    }
    db.exec('COMMIT')
    if (isAborted()) {
      db.close()
      try { fs.unlinkSync(tmpFile) } catch {}
      return false
    }
    db.exec('CREATE INDEX nodes_parent_ord ON nodes(parent_key, ord); CREATE INDEX nodes_key ON nodes(node_key);')
    db.close()
    db = null
    try { fs.unlinkSync(cacheFilename) } catch {}
    fs.renameSync(tmpFile, cacheFilename)
    pruneCapacityCaches(cacheDir, cacheFilename)
    return count > 0
  } catch {
    try { db?.close() } catch {}
    try { fs.unlinkSync(tmpFile) } catch {}
    return false
  }
}

module.exports = {
  CACHE_KIND,
  cachePathForSnapshot,
  buildSnapshotStamp,
  openCapacityCache,
  writeCapacityCache
}
