const { parentPort, workerData } = require('node:worker_threads')
const { pathToFileURL } = require('node:url')
const { openAnalysis } = require('./indexed-analysis-store')
const { indexReader } = require('./unified-index-store')

const WHOLE_DRIVE_MIN_BYTES = 64 * 1024

function wholeDriveFilter(target) {
  if (typeof target !== 'string' || !/^[a-z]:\\$/i.test(target.trim())) return { sql: '', args: [] }
  const drive = target.trim().slice(0, 2).toLowerCase()
  const skipped = [
    `${drive}\\windows`,
    `${drive}\\program files`,
    `${drive}\\program files (x86)`,
    `${drive}\\$recycle.bin`,
    `${drive}\\system volume information`
  ]
  const clauses = skipped.map(() => '(d.k<>? AND d.k NOT LIKE ?)').join(' AND ')
  const args = skipped.flatMap(dir => [dir, dir + '\\%'])
  return { sql: ` AND f.bytes>=? AND ${clauses}`, args: [WHOLE_DRIVE_MIN_BYTES, ...args] }
}

function run() {
  if (workerData.stage === 'collect' || workerData.stage === 'collect-prepare') {
    const db = openAnalysis(workerData.filename, { create: true, kind: 'duplicates', deferResultSizeIndex: true })
    let checked = 0
    try {
      for (const [index, { target, snapshot }] of workerData.scopes.entries()) {
        const reader = indexReader(snapshot.filename)
        try {
          const where = reader.referenceSelection(target)
          const fastFilter = wholeDriveFilter(target)
          const uri = pathToFileURL(snapshot.filename); uri.searchParams.set('mode', 'ro')
          db.prepare('ATTACH DATABASE ? AS scan_source').run(uri.href)
          try {
            const kind = db.prepare("SELECT value FROM scan_source.meta WHERE key='kind'").get()?.value
            const state = JSON.parse(db.prepare("SELECT value FROM scan_source.meta WHERE key='state'").get()?.value || 'null')
            if (kind !== 'TV-unified-index-v1' || db.prepare('PRAGMA scan_source.user_version').get().user_version !== 1 || state?.root !== reader.state.root) throw Error('扫描记录格式无法识别，原文件已保留。')
            db.exec('BEGIN')
            try {
              db.prepare('INSERT INTO scopes VALUES(?,?,?)').run(index + 1, snapshot.filename, snapshot.root)
              checked += db.prepare(`INSERT INTO refs(scope,file,bytes,type,payload,grouping)
                SELECT ?,f.id,f.bytes,'candidate',NULL,NULL FROM scan_source.files f
                JOIN scan_source.folders d ON d.id=f.folder WHERE ${where.sql}${fastFilter.sql} ORDER BY f.id`).run(index + 1, ...where.args, ...fastFilter.args).changes
              db.exec('COMMIT')
            } catch (error) { try { db.exec('ROLLBACK') } catch {}; throw error }
          } finally { db.exec('DETACH DATABASE scan_source') }
        } finally { reader.close() }
      }
      // Bulk-build once after collection; the preparation step needs this index.
      db.exec('CREATE INDEX result_size ON refs(bytes,id)')
      if (workerData.stage === 'collect-prepare') {
        db.exec('PRAGMA temp_store=FILE; PRAGMA cache_size=-4096;')
        db.exec('DELETE FROM refs WHERE bytes=0 OR bytes IN(SELECT bytes FROM refs GROUP BY bytes HAVING count(*)<2); CREATE INDEX ref_hash ON refs(grouping,id);')
        const candidates = db.prepare('SELECT count(*) AS n FROM refs').get().n
        db.prepare("UPDATE refs SET grouping='size:'||bytes WHERE bytes<?").run(workerData.sampleMinBytes)
        return { checked, candidates }
      }
      return { checked }
    } finally { db.close() }
  }
  const db = openAnalysis(workerData.filename, { readOnly: workerData.stage === 'groups' })
  try {
    if (workerData.stage === 'groups') {
      require('./installed-software-index').setInstalledSoftwareLocations(workerData.installedSoftware)
      require('./cloud-storage').setStorageRoots(workerData.storageRoots)
      db.exec('BEGIN')
      let success = false, source
      try {
        const cached = db.prepare("SELECT value FROM meta WHERE key='duplicate_groups_valid'").get()?.value === '1'
        const cacheColumns = cached ? db.prepare("PRAGMA table_info('duplicate_group_cache')").all().map(col => col.name) : []
        const hasDeletableCount = cached && cacheColumns.includes('deletableCount')
        const summary = db.prepare(cached
          ? 'SELECT count(*) AS total, coalesce(sum(n), 0) AS totalCopies, coalesce(sum(bytes * n), 0) AS totalBytes, coalesce(sum(reclaimable), 0) AS reclaimableBytes FROM duplicate_group_cache'
          : 'SELECT count(*) AS total, coalesce(sum(n), 0) AS totalCopies, coalesce(sum(bytes * n), 0) AS totalBytes, coalesce(sum((n - 1) * bytes), 0) AS reclaimableBytes FROM (SELECT count(*) AS n, max(bytes) AS bytes FROM refs GROUP BY grouping)').get()
        const rows = db.prepare(hasDeletableCount
          ? 'SELECT hash,n,bytes,deletable,deletableCount FROM duplicate_group_cache ORDER BY reclaimable DESC,hash LIMIT 50 OFFSET ?'
          : cached
            ? 'SELECT hash,n,bytes,deletable,(SELECT coalesce(sum(CAST(payload AS INTEGER)),0) FROM refs WHERE grouping=duplicate_group_cache.hash) AS deletableCount FROM duplicate_group_cache ORDER BY reclaimable DESC,hash LIMIT 50 OFFSET ?'
            : 'SELECT grouping AS hash,count(*) AS n,max(bytes) AS bytes,min(CAST(payload AS INTEGER)) AS deletable,coalesce(sum(CAST(payload AS INTEGER)),0) AS deletableCount FROM refs GROUP BY grouping ORDER BY (count(*)-1)*max(bytes) DESC,grouping LIMIT 50 OFFSET ?').all(workerData.offset)
        const { sources, copyRows } = require('./indexed-duplicates')
        source = sources(db, workerData.filename)
        const findProtectedRow = db.prepare("SELECT * FROM refs WHERE grouping=? AND (payload IS NULL OR payload<>'1') ORDER BY id LIMIT 1")
        const groups = rows.map(row => {
          const id = 'duplicate-' + row.hash
          const deletableCount = Number(row.deletableCount) || 0
          const protectedCount = Math.max(0, row.n - deletableCount)
          let copies = copyRows(db, source, id, 0, 1)
          let protectedKeepPath = null
          if (protectedCount === 1) {
            const protectedRow = findProtectedRow.get(row.hash)
            if (protectedRow) {
              const raw = source.rawFiles([protectedRow])[0]
              if (raw?.path) {
                protectedKeepPath = raw.path
                const { explainAdvancedFile } = require('./advanced-tools')
                copies = [{ ...raw, ...explainAdvancedFile(raw.path), id: 'copy-' + protectedRow.id, canDelete: false }]
              }
            }
          }
          return { id, hash: row.hash, name: copies[0]?.name || '重复文件', bytes: row.bytes, count: row.n, reclaimableBytes: row.bytes * (row.n - 1),
            sizeGb: row.bytes / 1024 ** 3, reclaimableGb: row.bytes * (row.n - 1) / 1024 ** 3,
            copies, files: copies.map(copy => copy.path), copiesTotal: row.n, copiesPreview: true,
            globalCanDelete: row.deletable === 1, deletableCount, protectedCount, protectedKeepPath,
            plainSummary: '这些文件内容完全相同。先选择保留的一份，确认后其余副本移入回收站。' }
        })
        success = true
        return { groups, total: summary.total, totalCopies: summary.totalCopies, totalBytes: summary.totalBytes, reclaimableBytes: summary.reclaimableBytes, offset: workerData.offset }
      } finally { try { source?.close() } finally { db.exec(success ? 'COMMIT' : 'ROLLBACK') } }
    }
    db.exec('PRAGMA temp_store=FILE; PRAGMA cache_size=-4096;')
    if (workerData.stage === 'prepare') {
      db.exec('DELETE FROM refs WHERE bytes=0 OR bytes IN(SELECT bytes FROM refs GROUP BY bytes HAVING count(*)<2); CREATE INDEX ref_hash ON refs(grouping,id);')
      const candidates = db.prepare('SELECT count(*) AS n FROM refs').get().n
      db.prepare("UPDATE refs SET grouping='size:'||bytes WHERE bytes<?").run(workerData.sampleMinBytes)
      return { candidates }
    }
    if (workerData.stage === 'prefilter') {
      const before = db.prepare('SELECT count(*) AS n FROM refs').get().n
      db.exec('DELETE FROM refs WHERE grouping IN(SELECT grouping FROM refs GROUP BY grouping HAVING count(*)<2);')
      return { removed: before - db.prepare('SELECT count(*) AS n FROM refs').get().n }
    }
    if (workerData.stage === 'finish') {
      db.exec('BEGIN')
      try {
        db.exec(`DROP TRIGGER IF EXISTS duplicate_groups_insert;
          DROP TRIGGER IF EXISTS duplicate_groups_update;
          DROP TRIGGER IF EXISTS duplicate_groups_delete;
          DROP TABLE IF EXISTS duplicate_group_cache;
          DELETE FROM meta WHERE key='duplicate_groups_valid';
          DELETE FROM refs WHERE type<>'duplicate' OR grouping IS NULL OR grouping IN(SELECT grouping FROM refs GROUP BY grouping HAVING count(*)<2);`)
        if (db.prepare('SELECT count(*) AS n FROM refs').get().n >= 10000) {
          db.exec('SAVEPOINT duplicate_cache')
          try {
            db.exec(`CREATE TABLE duplicate_group_cache AS SELECT grouping AS hash,count(*) AS n,max(bytes) AS bytes,
              min(CAST(payload AS INTEGER)) AS deletable,coalesce(sum(CAST(payload AS INTEGER)),0) AS deletableCount,(count(*)-1)*max(bytes) AS reclaimable FROM refs GROUP BY grouping;
            CREATE INDEX duplicate_group_order ON duplicate_group_cache(reclaimable DESC,hash);
            INSERT INTO meta VALUES('duplicate_groups_valid','1');
            CREATE TRIGGER duplicate_groups_insert AFTER INSERT ON refs BEGIN UPDATE meta SET value='0' WHERE key='duplicate_groups_valid' AND value<>'0'; END;
            CREATE TRIGGER duplicate_groups_update AFTER UPDATE ON refs BEGIN UPDATE meta SET value='0' WHERE key='duplicate_groups_valid' AND value<>'0'; END;
            CREATE TRIGGER duplicate_groups_delete AFTER DELETE ON refs BEGIN UPDATE meta SET value='0' WHERE key='duplicate_groups_valid' AND value<>'0'; END;`)
            db.exec('RELEASE duplicate_cache')
          } catch { db.exec('ROLLBACK TO duplicate_cache; RELEASE duplicate_cache') }
        }
        db.exec('COMMIT')
      } catch (error) { try { db.exec('ROLLBACK') } catch {}; throw error }
      return {}
    }
    throw Error('重复文件整理阶段无效。')
  } finally { db.close() }
}
try { parentPort.postMessage({ result: run() }) } catch (error) { parentPort.postMessage({ error: error.message }) }
