'use strict'

const fs = require('node:fs')
const path = require('node:path')
const { DatabaseSync } = require('node:sqlite')

const CACHE_KIND = 'TV-dup-hash-cache-v1'
const MAX_ENTRIES = 250000
const PRUNE_TARGET = 200000

function cacheKeyFromStat(exactStat) {
  if (!exactStat) return null
  const dev = String(exactStat.dev ?? '')
  const ino = String(exactStat.ino ?? '')
  const bytes = Number(exactStat.size)
  const mtimeNs = exactStat.mtimeNs != null ? String(exactStat.mtimeNs) : ''
  const ctimeNs = exactStat.ctimeNs != null ? String(exactStat.ctimeNs) : ''
  if (!dev || !ino || ino === '0' || !Number.isFinite(bytes) || bytes <= 0 || !mtimeNs || !ctimeNs) return null
  return { dev, ino, bytes, mtimeNs, ctimeNs }
}

function openDuplicateHashCache(cacheDir) {
  if (!cacheDir) return null
  const filename = path.join(cacheDir, 'duplicate-hash-cache.sqlite')
  let db
  try {
    fs.mkdirSync(cacheDir, { recursive: true })
    if (fs.existsSync(filename) && fs.lstatSync(filename).isSymbolicLink()) return null
    db = new DatabaseSync(filename)
    db.exec(`PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL; PRAGMA temp_store=MEMORY; PRAGMA cache_size=-32768; PRAGMA busy_timeout=2000;
      CREATE TABLE IF NOT EXISTS meta(key TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS hashes(
        dev TEXT NOT NULL,
        ino TEXT NOT NULL,
        bytes INTEGER NOT NULL,
        mtime_ns TEXT NOT NULL,
        ctime_ns TEXT NOT NULL,
        sample_hash TEXT,
        full_hash TEXT,
        used_at INTEGER NOT NULL,
        PRIMARY KEY(dev, ino, bytes, mtime_ns, ctime_ns)
      ) WITHOUT ROWID;`)
    const kind = db.prepare("SELECT value FROM meta WHERE key='kind'").get()?.value
    if (kind && kind !== CACHE_KIND) {
      db.exec('DROP TABLE IF EXISTS hashes; DELETE FROM meta;')
      db.exec(`CREATE TABLE hashes(
        dev TEXT NOT NULL, ino TEXT NOT NULL, bytes INTEGER NOT NULL,
        mtime_ns TEXT NOT NULL, ctime_ns TEXT NOT NULL,
        sample_hash TEXT, full_hash TEXT, used_at INTEGER NOT NULL,
        PRIMARY KEY(dev, ino, bytes, mtime_ns, ctime_ns)
      ) WITHOUT ROWID;`)
    }
    db.prepare('INSERT OR REPLACE INTO meta VALUES(?,?)').run('kind', CACHE_KIND)
    const stmtGet = db.prepare('SELECT sample_hash, full_hash FROM hashes WHERE dev=? AND ino=? AND bytes=? AND mtime_ns=? AND ctime_ns=?')
    const stmtUpsertSample = db.prepare(`INSERT INTO hashes(dev,ino,bytes,mtime_ns,ctime_ns,sample_hash,full_hash,used_at)
      VALUES(?,?,?,?,?,?,NULL,?)
      ON CONFLICT(dev,ino,bytes,mtime_ns,ctime_ns) DO UPDATE SET sample_hash=excluded.sample_hash, used_at=excluded.used_at`)
    const stmtUpsertFull = db.prepare(`INSERT INTO hashes(dev,ino,bytes,mtime_ns,ctime_ns,sample_hash,full_hash,used_at)
      VALUES(?,?,?,?,?,NULL,?,?)
      ON CONFLICT(dev,ino,bytes,mtime_ns,ctime_ns) DO UPDATE SET full_hash=excluded.full_hash, used_at=excluded.used_at`)
    let dirty = 0

    return {
      lookup(exactStat, sample) {
        const k = cacheKeyFromStat(exactStat)
        if (!k) return null
        try {
          const row = stmtGet.get(k.dev, k.ino, k.bytes, k.mtimeNs, k.ctimeNs)
          if (!row) return null
          return sample ? (row.sample_hash || null) : (row.full_hash || null)
        } catch {
          return null
        }
      },
      lookupBoth(exactStat) {
        const k = cacheKeyFromStat(exactStat)
        if (!k) return null
        try {
          const row = stmtGet.get(k.dev, k.ino, k.bytes, k.mtimeNs, k.ctimeNs)
          return row ? { sampleHash: row.sample_hash || null, fullHash: row.full_hash || null } : null
        } catch {
          return null
        }
      },
      recordBatch(entries, sample) {
        if (!entries.length) return
        const now = Date.now()
        try {
          db.exec('BEGIN')
          const stmt = sample ? stmtUpsertSample : stmtUpsertFull
          for (const entry of entries) {
            const k = cacheKeyFromStat(entry.exactStat)
            if (!k || !entry.hash) continue
            stmt.run(k.dev, k.ino, k.bytes, k.mtimeNs, k.ctimeNs, entry.hash, now)
            dirty++
          }
          db.exec('COMMIT')
        } catch {
          try { db.exec('ROLLBACK') } catch {}
        }
      },
      close() {
        try {
          if (dirty > 0) {
            const count = db.prepare('SELECT count(*) AS n FROM hashes').get()?.n || 0
            if (count > MAX_ENTRIES) {
              const drop = count - PRUNE_TARGET
              db.exec('BEGIN')
              db.prepare(`DELETE FROM hashes WHERE (dev,ino,bytes,mtime_ns,ctime_ns) IN (
                SELECT dev,ino,bytes,mtime_ns,ctime_ns FROM hashes ORDER BY used_at ASC LIMIT ?
              )`).run(drop)
              db.exec('COMMIT')
            }
          }
        } catch {
          try { db.exec('ROLLBACK') } catch {}
        } finally {
          try { db.close() } catch {}
        }
      }
    }
  } catch {
    try { db?.close() } catch {}
    return null
  }
}

module.exports = { CACHE_KIND, cacheKeyFromStat, openDuplicateHashCache }
