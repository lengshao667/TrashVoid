const { parentPort, workerData } = require('node:worker_threads')
const { pathToFileURL } = require('node:url')
const { openAnalysis } = require('./indexed-analysis-store')
const { indexReader } = require('./unified-index-store')

const WHOLE_DRIVE_MIN_BYTES = 512 * 1024

function skippedWholeDriveDirs(target) {
  if (typeof target !== 'string' || !/^[a-z]:\\$/i.test(target.trim())) return null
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
  return { clauses, args }
}

function wholeDriveFilter(target) {
  const skipped = skippedWholeDriveDirs(target)
  if (!skipped) return { sql: '', args: [] }
  return { sql: ` AND f.bytes>=? AND ${skipped.clauses}`, args: [WHOLE_DRIVE_MIN_BYTES, ...skipped.args] }
}

function runStage(payload) {
  const { filename, stage, sampleMinBytes, offset, scopes, installedSoftware, storageRoots } = payload
  if (stage === 'collect' || stage === 'collect-prepare') {
    const db = openAnalysis(filename, { create: true, kind: 'duplicates', deferResultSizeIndex: true })
    let checked = 0, sharedFilesSkipped = 0
    try {
      const scopeList = scopes || []
      const singleScope = stage === 'collect-prepare' && scopeList.length === 1
      for (const [index, { target, snapshot }] of scopeList.entries()) {
        const reader = indexReader(snapshot.filename)
        try {
          const exactFile = singleScope ? reader.file(target) : null
          const where = exactFile ? null : reader.referenceSelection(target)
          const skipped = exactFile ? null : skippedWholeDriveDirs(target)
          const folderScope = !exactFile && singleScope && reader.referenceScope ? reader.referenceScope(target) : null
          const uri = pathToFileURL(snapshot.filename); uri.searchParams.set('mode', 'ro')
          db.prepare('ATTACH DATABASE ? AS scan_source').run(uri.href)
          try {
            const kind = db.prepare("SELECT value FROM scan_source.meta WHERE key='kind'").get()?.value
            const state = JSON.parse(db.prepare("SELECT value FROM scan_source.meta WHERE key='state'").get()?.value || 'null')
            if (kind !== 'TV-unified-index-v1' || db.prepare('PRAGMA scan_source.user_version').get().user_version !== 1 || state?.root !== reader.state.root) throw Error('扫描记录格式无法识别，原文件已保留。')
            db.exec('BEGIN')
            try {
              db.prepare('INSERT INTO scopes VALUES(?,?,?)').run(index + 1, snapshot.filename, snapshot.root)
              if (exactFile) {
                checked += 1
              } else if (singleScope && folderScope) {
                const wholeDrive = Boolean(skipped)
                const minBytes = wholeDrive ? WHOLE_DRIVE_MIN_BYTES : 1
                const folderSql = skipped ? `${folderScope.sql} AND ${skipped.clauses}` : folderScope.sql
                const folderArgs = skipped ? [...folderScope.args, ...skipped.args] : folderScope.args
                db.exec('DROP TABLE IF EXISTS temp.scope_folders; CREATE TEMP TABLE scope_folders(id INTEGER PRIMARY KEY);')
                db.prepare(`INSERT INTO temp.scope_folders SELECT d.id FROM scan_source.folders d WHERE ${folderSql}`).run(...folderArgs)
                const scopeCount = db.prepare('SELECT count(*) AS n FROM temp.scope_folders').get().n
                if (scopeCount > 0) {
                  const totalFolders = db.prepare('SELECT count(*) AS n FROM scan_source.folders').get().n
                  if (scopeCount < totalFolders * 0.1) {
                    checked += wholeDrive
                      ? db.prepare('SELECT count(*) AS n FROM temp.scope_folders sf CROSS JOIN scan_source.files f ON f.folder=sf.id WHERE f.bytes>=?').get(WHOLE_DRIVE_MIN_BYTES).n
                      : db.prepare('SELECT count(*) AS n FROM temp.scope_folders sf CROSS JOIN scan_source.files f ON f.folder=sf.id').get().n
                    db.prepare(`INSERT INTO refs(scope,file,bytes,type,payload,grouping)
                      SELECT ?,f.id,f.bytes,'candidate',NULL,NULL FROM temp.scope_folders sf
                      CROSS JOIN scan_source.files f ON f.folder=sf.id WHERE f.bytes>=? AND f.links<=1 ORDER BY f.id`).run(index + 1, minBytes)
                    sharedFilesSkipped += db.prepare(`SELECT count(*) AS n FROM temp.scope_folders sf
                      CROSS JOIN scan_source.files f ON f.folder=sf.id WHERE f.bytes>=? AND f.links>1`).get(minBytes).n
                  } else {
                    checked += wholeDrive
                      ? db.prepare('SELECT count(*) AS n FROM scan_source.files f INDEXED BY file_size JOIN temp.scope_folders sf ON sf.id=f.folder WHERE f.bytes>=?').get(WHOLE_DRIVE_MIN_BYTES).n
                      : db.prepare('SELECT count(*) AS n FROM scan_source.files f JOIN temp.scope_folders sf ON sf.id=f.folder').get().n
                    db.exec('DROP TABLE IF EXISTS temp.dup_bytes; CREATE TEMP TABLE dup_bytes(bytes INTEGER PRIMARY KEY) WITHOUT ROWID;')
                    db.prepare('INSERT INTO temp.dup_bytes SELECT bytes FROM scan_source.files INDEXED BY file_size WHERE bytes>=? GROUP BY bytes HAVING count(*)>=2').run(minBytes)
                    db.exec('DROP TABLE IF EXISTS temp.raw_cands; CREATE TEMP TABLE raw_cands(file INTEGER PRIMARY KEY, bytes INTEGER NOT NULL) WITHOUT ROWID;')
                    db.prepare(`INSERT INTO temp.raw_cands
                      SELECT f.id,f.bytes FROM temp.dup_bytes b
                      CROSS JOIN scan_source.files f INDEXED BY file_size ON f.bytes=b.bytes
                      JOIN temp.scope_folders sf ON sf.id=f.folder`).run()
                    db.prepare(`INSERT INTO refs(scope,file,bytes,type,payload,grouping)
                      SELECT ?,r.file,r.bytes,'candidate',NULL,NULL FROM temp.raw_cands r
                      JOIN scan_source.files f ON f.id=r.file WHERE f.links<=1 ORDER BY r.file`).run(index + 1)
                    sharedFilesSkipped += db.prepare(`SELECT count(*) AS n FROM temp.raw_cands r
                      JOIN scan_source.files f ON f.id=r.file WHERE f.links>1`).get().n
                    db.exec('DROP TABLE temp.raw_cands; DROP TABLE temp.dup_bytes')
                  }
                }
                db.exec('DROP TABLE IF EXISTS temp.scope_folders')
              } else {
                const fastFilter = wholeDriveFilter(target)
                checked += db.prepare(`INSERT INTO refs(scope,file,bytes,type,payload,grouping)
                  SELECT ?,f.id,f.bytes,'candidate',NULL,NULL FROM scan_source.files f
                  JOIN scan_source.folders d ON d.id=f.folder WHERE ${where.sql}${fastFilter.sql} ORDER BY f.id`).run(index + 1, ...where.args, ...fastFilter.args).changes
              }
              db.exec('COMMIT')
            } catch (error) { try { db.exec('ROLLBACK') } catch {}; throw error }
          } finally { db.exec('DETACH DATABASE scan_source') }
        } finally { reader.close() }
      }
      // Bulk-build once after collection; the preparation step needs this index.
      db.exec('CREATE INDEX result_size ON refs(bytes,id)')
      if (stage === 'collect-prepare') {
        db.exec('PRAGMA temp_store=FILE; PRAGMA cache_size=-32768;')
        db.exec('DELETE FROM refs WHERE bytes=0 OR bytes IN(SELECT bytes FROM refs GROUP BY bytes HAVING count(*)<2); CREATE INDEX ref_hash ON refs(grouping,id);')
        const candidates = db.prepare('SELECT count(*) AS n FROM refs').get().n
        db.prepare("UPDATE refs SET grouping='size:'||bytes WHERE bytes<?").run(sampleMinBytes)
        return { checked, candidates, sharedFilesSkipped }
      }
      return { checked }
    } finally { db.close() }
  }
  const db = openAnalysis(filename, { readOnly: stage === 'groups' })
  try {
    if (stage === 'groups') {
      require('./installed-software-index').setInstalledSoftwareLocations(installedSoftware)
      require('./cloud-storage').setStorageRoots(storageRoots)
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
            : 'SELECT grouping AS hash,count(*) AS n,max(bytes) AS bytes,min(CAST(payload AS INTEGER)) AS deletable,coalesce(sum(CAST(payload AS INTEGER)),0) AS deletableCount FROM refs GROUP BY grouping ORDER BY (count(*)-1)*max(bytes) DESC,grouping LIMIT 50 OFFSET ?').all(offset)
        const { sources, copyRows } = require('./indexed-duplicates')
        source = sources(db, filename)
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
        return { groups, total: summary.total, totalCopies: summary.totalCopies, totalBytes: summary.totalBytes, reclaimableBytes: summary.reclaimableBytes, offset }
      } finally { try { source?.close() } finally { db.exec(success ? 'COMMIT' : 'ROLLBACK') } }
    }
    db.exec('PRAGMA temp_store=FILE; PRAGMA cache_size=-32768;')
    if (stage === 'prepare') {
      db.exec('DELETE FROM refs WHERE bytes=0 OR bytes IN(SELECT bytes FROM refs GROUP BY bytes HAVING count(*)<2); CREATE INDEX ref_hash ON refs(grouping,id);')
      const candidates = db.prepare('SELECT count(*) AS n FROM refs').get().n
      db.prepare("UPDATE refs SET grouping='size:'||bytes WHERE bytes<?").run(sampleMinBytes)
      return { candidates }
    }
    if (stage === 'prefilter') {
      const before = db.prepare('SELECT count(*) AS n FROM refs').get().n
      db.exec('DELETE FROM refs WHERE grouping IN(SELECT grouping FROM refs GROUP BY grouping HAVING count(*)<2);')
      return { removed: before - db.prepare('SELECT count(*) AS n FROM refs').get().n }
    }
    if (stage === 'finish') {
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

if (workerData.session) {
  parentPort.on('message', message => {
    try {
      const result = runStage({ filename: workerData.filename, sampleMinBytes: workerData.sampleMinBytes, ...message })
      parentPort.postMessage({ id: message.id, result })
    } catch (error) {
      parentPort.postMessage({ id: message.id, error: error.message })
    }
  })
} else {
  try { parentPort.postMessage({ result: runStage(workerData) }) } catch (error) { parentPort.postMessage({ error: error.message }) }
}
