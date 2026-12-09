const fs = require('node:fs')
const path = require('node:path')
const { DatabaseSync } = require('node:sqlite')

const MB = 1024 ** 2
const DAY = 86400000
const SNAPSHOT_BATCH_SIZE = 200
const SNAPSHOT_FLUSH_KEY = Symbol.for('trashvoid.diskMonitorSnapshotFlush')
const normalized = value => process.platform === 'win32' ? path.resolve(value).toLowerCase() : path.resolve(value)
const inside = (target, root) => normalized(target) === normalized(root) || normalized(target).startsWith(normalized(root).replace(/[\\/]$/, '') + path.sep)
function insideMatcher(roots) {
  const exact = new Set(roots.map(normalized)), prefixes = new Set([...exact].map(value => value.replace(/[\\/]$/, '')))
  return target => {
    const value = normalized(target)
    if (exact.has(value)) return true
    for (let position = value.indexOf(path.sep); position !== -1; position = value.indexOf(path.sep, position + 1)) {
      if (prefixes.has(value.slice(0, position))) return true
    }
    return false
  }
}
function coverageChecker(prefixes) {
  const blocked = new Set(prefixes.map(normalized))
  return target => {
    let cursor = normalized(target)
    while (cursor) {
      if (blocked.has(cursor)) return true
      const parent = path.dirname(cursor)
      if (parent === cursor) break
      cursor = parent
    }
    return false
  }
}

function openMonitorDatabase(filename, { readOnly = false } = {}) {
  const existed = fs.existsSync(filename)
  if (!existed && readOnly) return null
  for (const target of [filename, filename + '-wal', filename + '-shm']) {
    if (fs.existsSync(target) && fs.lstatSync(target).isSymbolicLink()) throw Error('磁盘记录路径包含链接，已停止读取。')
  }
  const db = new DatabaseSync(filename, { readOnly, timeout: 3000 })
  try {
    if (!existed) {
      db.exec(`PRAGMA journal_mode=WAL;
        CREATE TABLE meta(key TEXT PRIMARY KEY,value TEXT NOT NULL);
        CREATE TABLE folders(id INTEGER PRIMARY KEY,path TEXT NOT NULL UNIQUE);
        CREATE TABLE files(key TEXT PRIMARY KEY,folder INTEGER NOT NULL,name TEXT NOT NULL,bytes INTEGER NOT NULL) WITHOUT ROWID;
        CREATE INDEX file_path ON files(folder,name);
        CREATE TABLE checks(id INTEGER PRIMARY KEY,from_at INTEGER,at INTEGER NOT NULL,used_before INTEGER,used_after INTEGER,unreadable INTEGER NOT NULL);
        CREATE TABLE events(id INTEGER PRIMARY KEY,check_id INTEGER NOT NULL,at INTEGER NOT NULL,group_path TEXT NOT NULL,is_file INTEGER NOT NULL,path TEXT NOT NULL,before_bytes INTEGER NOT NULL,after_bytes INTEGER NOT NULL,added INTEGER NOT NULL,removed INTEGER NOT NULL,present_after INTEGER NOT NULL,file_key TEXT);
        CREATE INDEX event_time ON events(at);
        CREATE INDEX event_check ON events(check_id);
        PRAGMA user_version=2;`)
    } else if (db.prepare('PRAGMA user_version').get().user_version !== 2) throw Error('磁盘记录版本无法识别，原记录已保留。')
    // Additive and nullable so the previous version can still open these records.
    // Never guess an old event's identity from a newer same-name file.
    if (!readOnly && !hasEventIdentity(db)) db.exec('ALTER TABLE events ADD COLUMN file_key TEXT;')
    if (!readOnly) db.exec('PRAGMA synchronous=NORMAL; PRAGMA temp_store=FILE; PRAGMA cache_size=-32768;')
    db.function('full_path', (folder, name) => path.join(folder, name))
    return db
  } catch (error) { db.close(); throw error }
}
function hasEventIdentity(db) { return db.prepare('PRAGMA table_info(events)').all().some(row => row.name === 'file_key') }

function validateState(value, message = '磁盘监管记录格式异常，原记录已保留。') {
  if (!value || typeof value.root !== 'string' || !path.isAbsolute(value.root) || typeof value.rootIdentity !== 'string' ||
      !Number.isFinite(value.at) || !Array.isArray(value.uncertain) || value.uncertain.length > 2000 ||
      !value.uncertain.every(target => typeof target === 'string' && path.isAbsolute(target) && inside(target, value.root))) throw Error(message)
  return value
}
function stateOf(db) {
  const row = db?.prepare("SELECT value FROM meta WHERE key='state'").get()
  if (!row) return null
  let value
  try { value = JSON.parse(row.value) } catch { throw Error('磁盘监管记录格式异常，原记录已保留。') }
  return validateState(value)
}

function beginSnapshot(db) {
  db.exec(`CREATE TEMP TABLE next_files(key TEXT PRIMARY KEY,folder INTEGER NOT NULL,name TEXT NOT NULL,bytes INTEGER NOT NULL) WITHOUT ROWID;
    BEGIN IMMEDIATE;`)
  const folderIds = new Map()
  for (const row of db.prepare('SELECT id,path FROM folders').all()) folderIds.set(row.path, row.id)
  const addFolder = db.prepare('INSERT OR IGNORE INTO folders(path) VALUES(?)')
  const getFolder = db.prepare('SELECT id FROM folders WHERE path=?')
  const batchInsert = db.prepare('INSERT OR IGNORE INTO next_files VALUES ' + Array(SNAPSHOT_BATCH_SIZE).fill('(?,?,?,?)').join(','))
  const singleInsert = db.prepare('INSERT OR IGNORE INTO next_files VALUES(?,?,?,?)')
  const pending = []
  let lastFolder = '', lastFolderId = null
  const flush = () => {
    if (!pending.length) return
    if (pending.length === SNAPSHOT_BATCH_SIZE * 4) batchInsert.run(...pending)
    else for (let offset = 0; offset < pending.length; offset += 4) singleInsert.run(pending[offset], pending[offset + 1], pending[offset + 2], pending[offset + 3])
    pending.length = 0
  }
  db[SNAPSHOT_FLUSH_KEY] = flush
  const resolveFolder = folder => {
    let id = folder === lastFolder ? lastFolderId : folderIds.get(folder)
    if (id == null) { addFolder.run(folder); id = getFolder.get(folder).id; folderIds.set(folder, id) }
    lastFolder = folder; lastFolderId = id
    return id
  }
  const entryById = (id, name, bytes, identity) => {
    pending.push(identity, id, name, bytes)
    if (pending.length === SNAPSHOT_BATCH_SIZE * 4) flush()
  }
  const entry = (folder, name, bytes, identity) => entryById(resolveFolder(folder), name, bytes, identity)
  const record = (target, bytes, identity) => entry(path.dirname(target), path.basename(target), bytes, identity)
  record.resolveFolder = resolveFolder
  record.entryById = entryById
  record.entry = entry
  record.flush = flush
  return record
}

function selectSparseMatches(db, signal, isCancelled) {
  const oldCount = db.prepare('SELECT count(*) AS n FROM files').get().n
  const take = Math.min(64, oldCount)
  if (!take) return false
  const query = db.prepare('SELECT count(*) AS n FROM (SELECT key FROM files ORDER BY key LIMIT ? OFFSET ?) sample JOIN next_files n ON n.key=sample.key')
  let matched = 0, tested = 0
  for (let i = 0; i < 4; i++) {
    if (signal?.aborted || isCancelled()) throw Error('磁盘检查已停止，原记录未改变。')
    matched += query.get(take, Math.floor((oldCount - take) * i / 3)).n
    tested += take
  }
  // Sampling selects an equivalent query plan; it never filters comparison results.
  return matched * 3 >= tested
}

function finishSnapshot(db, { root, rootIdentity, at = Date.now(), usedBytes = null, uncertain = [], signal, isCancelled = () => false }) {
  validateState({ root, rootIdentity, at, uncertain }, '本次磁盘检查记录不完整，未保存，原记录已保留。')
  db[SNAPSHOT_FLUSH_KEY]?.()
  delete db[SNAPSHOT_FLUSH_KEY]
  const previous = stateOf(db)
  const baseline = !previous || previous.rootIdentity !== rootIdentity
  const sparse = selectSparseMatches(db, signal, isCancelled)
  // Build next_path only when needed (uncertain preservation or non-sparse full path matching).
  if (!baseline && (!sparse || uncertain.length)) db.exec('CREATE INDEX IF NOT EXISTS next_path ON next_files(folder,name);')
  const currentUnknown = coverageChecker(uncertain)
  const unknown = coverageChecker([...uncertain, ...(previous?.uncertain || [])])
  // Build stored paths in SQLite so a large comparison does not allocate a JS
  // string through full_path for every unchanged file.
  const oldPath = `rtrim(f.path,'\\/')||'${path.sep}'||old.name`
  const nextPath = `rtrim(f.path,'\\/')||'${path.sep}'||n.name`
  db.function('currently_unknown', target => currentUnknown(target) ? 1 : 0)
  db.function('known_change', target => unknown(target) ? 0 : 1)
  // An unreadable subtree is not an empty subtree. Preserve its previous observations.
  if (!baseline && uncertain.length) db.exec(`INSERT OR IGNORE INTO next_files
    SELECT old.* FROM files old JOIN folders f ON f.id=old.folder WHERE currently_unknown(${oldPath})=1
      AND NOT EXISTS(SELECT 1 FROM next_files present WHERE present.folder=old.folder AND present.name=old.name);`)
  const hasUncertainty = Boolean(uncertain.length || previous?.uncertain?.length)
  if (!baseline && hasUncertainty) {
    const duplicates = db.prepare(`SELECT f.path,old.name FROM files old JOIN folders f ON f.id=old.folder
      GROUP BY old.folder,old.name HAVING count(*)>1`).iterate()
    for (const duplicate of duplicates) {
      if (!unknown(path.join(duplicate.path, duplicate.name))) throw Error('磁盘记录中有无法确认的重复位置，原记录已保留。')
      if (signal?.aborted || isCancelled()) throw Error('磁盘检查已停止，原记录未改变。')
    }
  }
  if (baseline) db.exec('DELETE FROM events; DELETE FROM checks;')
  const check = db.prepare('INSERT INTO checks(from_at,at,used_before,used_after,unreadable) VALUES(?,?,?,?,?)')
    .run(baseline ? null : previous.at, at, baseline ? null : previous.usedBytes, usedBytes, uncertain.length)
  if (!baseline) {
    // Match stable identities first, then replacement files at the same path. Renaming
    // a file cannot manufacture an equally large "download" and "deletion".
    const insertPaths = hasUncertainty ? 'INSERT OR IGNORE' : 'INSERT'
    db.exec(`CREATE TEMP TABLE matches(old_key TEXT PRIMARY KEY,new_key TEXT NOT NULL UNIQUE);
      ${sparse ? `WITH old_u AS MATERIALIZED (
        SELECT old.key,old.folder,old.name FROM files old WHERE NOT EXISTS(SELECT 1 FROM next_files same WHERE same.key=old.key)
      ), new_u AS MATERIALIZED (
        SELECT n.key,n.folder,n.name FROM next_files n WHERE NOT EXISTS(SELECT 1 FROM files same WHERE same.key=n.key)
      ) ${insertPaths} INTO matches SELECT old_u.key,new_u.key FROM old_u JOIN new_u ON new_u.folder=old_u.folder AND new_u.name=old_u.name;` : `INSERT INTO matches SELECT old.key,n.key FROM files old JOIN next_files n ON n.key=old.key;
      ${insertPaths} INTO matches SELECT old.key,n.key FROM files old JOIN next_files n ON n.folder=old.folder AND n.name=old.name
        WHERE NOT EXISTS(SELECT 1 FROM matches m WHERE m.old_key=old.key)
          AND NOT EXISTS(SELECT 1 FROM matches m WHERE m.new_key=n.key);`}`)
    const changed = 'n.bytes!=COALESCE(old.bytes,0)'
    const known = (uncertain.length || previous.uncertain?.length) ? `CASE WHEN ${changed} THEN known_change(${nextPath}) ELSE 0 END=1` : changed
    db.prepare(`WITH diff AS MATERIALIZED (
      SELECT n.folder,n.name,n.bytes,n.key,COALESCE(old.bytes,0) AS old_bytes
      FROM next_files n LEFT JOIN matches m ON m.new_key=n.key LEFT JOIN files old ON old.key=${sparse ? 'COALESCE(m.old_key,n.key)' : 'm.old_key'}
      WHERE n.bytes!=COALESCE(old.bytes,0)
    ) INSERT INTO events(check_id,at,group_path,is_file,path,before_bytes,after_bytes,added,removed,present_after,file_key)
      SELECT ?,?,CASE WHEN f.path=? THEN rtrim(f.path,'\\/')||'${path.sep}'||d.name ELSE f.path END,f.path=?,rtrim(f.path,'\\/')||'${path.sep}'||d.name,
        d.old_bytes,d.bytes,MAX(0,d.bytes-d.old_bytes),MAX(0,d.old_bytes-d.bytes),1,d.key
      FROM diff d JOIN folders f ON f.id=d.folder
      WHERE ${(uncertain.length || previous.uncertain?.length) ? `known_change(rtrim(f.path,'\\/')||'${path.sep}'||d.name)=1` : '1'}`)
      .run(check.lastInsertRowid, at, root, root)
    const deleted = sparse ? 'm.old_key IS NULL AND n.key IS NULL AND old.bytes>0' : 'm.old_key IS NULL AND old.bytes>0'
    db.prepare(`WITH gone AS MATERIALIZED (
      SELECT old.folder,old.name,old.bytes,old.key
      FROM files old LEFT JOIN matches m ON m.old_key=old.key ${sparse ? 'LEFT JOIN next_files n ON n.key=old.key' : ''}
      WHERE ${deleted}
    ) INSERT INTO events(check_id,at,group_path,is_file,path,before_bytes,after_bytes,added,removed,present_after,file_key)
      SELECT ?,?,CASE WHEN f.path=? THEN rtrim(f.path,'\\/')||'${path.sep}'||g.name ELSE f.path END,f.path=?,rtrim(f.path,'\\/')||'${path.sep}'||g.name,g.bytes,0,0,g.bytes,0,g.key
      FROM gone g JOIN folders f ON f.id=g.folder
      WHERE ${(uncertain.length || previous.uncertain?.length) ? `known_change(rtrim(f.path,'\\/')||'${path.sep}'||g.name)=1` : '1'}`)
      .run(check.lastInsertRowid, at, root, root)
  }
  if (signal?.aborted || isCancelled()) throw Error('磁盘检查已停止，原记录未改变。')
  if (baseline) db.exec('DELETE FROM files; INSERT INTO files SELECT * FROM next_files;')
  else db.exec(`DELETE FROM files WHERE NOT EXISTS(SELECT 1 FROM next_files n WHERE n.key=files.key AND n.folder=files.folder AND n.name=files.name AND n.bytes=files.bytes);
    INSERT OR REPLACE INTO files SELECT n.* FROM next_files n WHERE NOT EXISTS(SELECT 1 FROM files f WHERE f.key=n.key AND f.folder=n.folder AND f.name=n.name AND f.bytes=n.bytes);`)
  db.prepare('DELETE FROM events WHERE at<?').run(at - 30 * DAY)
  const limited = db.prepare('SELECT COUNT(*) count FROM events').get().count > 200000
  db.prepare('DELETE FROM events WHERE id IN(SELECT id FROM events ORDER BY id DESC LIMIT -1 OFFSET 200000)').run()
  db.prepare('DELETE FROM checks WHERE at<? AND id!=(SELECT MAX(id) FROM checks)').run(at - 30 * DAY)
  db.prepare("INSERT OR REPLACE INTO meta VALUES('state',?)").run(JSON.stringify({ root, rootIdentity, at, usedBytes, uncertain,
    limitedUntil: limited ? at + 30 * DAY : baseline ? 0 : previous.limitedUntil || 0 }))
  if (signal?.aborted || isCancelled()) throw Error('磁盘检查已停止，原记录未改变。')
  db.exec('COMMIT;')
  return { baseline, at, unreadable: uncertain.length }
}

function rangeStart(period, now) {
  return period === 1 ? new Date(new Date(now).setHours(0, 0, 0, 0)).getTime() : now - period * DAY
}
function selection(db, period, now) {
  const latest = db.prepare('SELECT * FROM checks ORDER BY id DESC LIMIT 1').get()
  if (!latest) return null
  const since = rangeStart(period, now)
  return { latest, where: period === 0 ? 'check_id=?' : 'events.at>=? AND events.at<=?', args: period === 0 ? [latest.id] : [since, now], since }
}
function queryOptions(input = {}) {
  const period = Number(input.period ?? 0), minimumMb = Number(input.minimumMb ?? 200), offset = Number(input.offset ?? 0), dateCategory = input.dateCategory
  if (![0, 1, 7, 30].includes(period) || !Number.isFinite(minimumMb) || minimumMb < 0 || minimumMb > 1048576 ||
      !Number.isSafeInteger(offset) || offset < 0 || offset > 1000000 || (dateCategory != null && !['known', 'uncertain'].includes(dateCategory))) throw Error('磁盘查看条件无效。')
  return { period, threshold: minimumMb * MB, offset, dateCategory }
}
function fileTotals(db, where, since, groupFilter = false) {
  const state = stateOf(db), blocked = coverageChecker(state.uncertain), dates = new Map()
  db.function('monitor_root', () => state.root)
  db.function('current_known', target => blocked(target) ? 0 : 1)
  db.function('date_unknown', (from, to) => {
    const key = `${from}:${to}`
    if (!dates.has(key)) dates.set(key, from == null || !Number.isFinite(from) || from > to || (since != null && from < since) ||
      new Date(from).setHours(0, 0, 0, 0) !== new Date(to).setHours(0, 0, 0, 0) ? 1 : 0)
    return dates.get(key)
  })
  const separator = path.sep
  const currentPath = `rtrim(location.path,'\\/')||'${separator}'||current.name`
  return `WITH observations AS(SELECT ${currentPath} path,
    CASE WHEN location.path=monitor_root() THEN ${currentPath} ELSE location.path END group_path,
    location.path=monitor_root() is_file,events.file_key fileKey,MAX(current.bytes) currentBytes,
    SUM(removed) removed,MIN(events.id) first_id,MAX(events.id) last_id,
    MIN(checks.from_at) fromAt,MAX(events.at) toAt,
    CASE WHEN MAX(date_unknown(checks.from_at,events.at))=1 THEN 'uncertain' ELSE 'known' END dateCategory
    FROM events JOIN checks ON checks.id=events.check_id JOIN files current ON current.key=events.file_key
    JOIN folders location ON location.id=current.folder
    WHERE ${where} AND current.bytes>0 AND events.file_key NOT LIKE 'path:%'
    ${groupFilter ? `AND (CASE WHEN location.path=monitor_root() THEN ${currentPath} ELSE location.path END)=?` : ''}
    ${state.uncertain.length ? `AND current_known(${currentPath})=1` : ''}
    GROUP BY events.file_key,location.path,current.name),
    changes AS(SELECT c.*,MIN(c.currentBytes,last.after_bytes) afterBytes,
      MAX(0,MIN(c.currentBytes,last.after_bytes)-first.before_bytes) added
      FROM observations c JOIN events first ON first.id=c.first_id JOIN events last ON last.id=c.last_id)`
}
function monitorReport(db, input = {}, now = Date.now(), { includeEvidence = false } = {}) {
  const { period, threshold, offset } = queryOptions(input)
  const state = stateOf(db), choice = db && selection(db, period, now)
  if (!choice) return { recorded: false, groups: [], totalGroups: 0, added: 0, removed: 0, period,
    filterFromAt: period === 0 ? null : rangeStart(period, now), filterToAt: now }
  const { latest, where, args } = choice
  const first = period === 0 ? latest : db.prepare('SELECT * FROM checks WHERE at>=? AND at<=? ORDER BY id LIMIT 1').get(choice.since, now) || latest
  // The growth filter applies to file changes; the chart keeps the scope's check history.
  const history = db.prepare(`SELECT at,used_after AS usedBytes FROM
    (SELECT id,at,used_after FROM checks WHERE at<=? ORDER BY at DESC,id DESC LIMIT 513)
    ORDER BY at,id`).all(now)
  const historyTruncated = history.length > 512
  if (historyTruncated) history.shift()
  const latestInRange = period === 0 ? latest : db.prepare('SELECT * FROM checks WHERE at>=? AND at<=? ORDER BY at DESC,id DESC LIMIT 1').get(choice.since, now)
  const usageStart = first.used_before ?? (first.id !== latestInRange?.id ? first.used_after : null)
  const usedDelta = Number.isFinite(usageStart) && Number.isFinite(latestInRange?.used_after)
    ? latestInRange.used_after - usageStart : null
  const usageFromAt = usedDelta === null ? null : first.used_before == null ? first.at : first.from_at
  const metadata = { usedDelta, usageFromAt, recorded: true, at: state.at, fromAt: first.from_at ?? (period > 0 ? first.at : null), baseline: latest.from_at == null,
    history, historyTruncated,
    unreadable: latest.unreadable, limitedHistory: now < (state.limitedUntil || 0), period, minimumMb: threshold / MB, offset,
    filterFromAt: period === 0 ? first.from_at ?? first.at : choice.since, filterToAt: period === 0 ? latest.at : now }
  if (!hasEventIdentity(db)) return { ...metadata, groups: [], totalGroups: 0, added: 0, removed: 0, knownAdded: 0, uncertainAdded: 0, legacyUnverified: true, nextOffset: offset }
  const aggregate = fileTotals(db, where, period === 0 ? null : choice.since)
  const grouped = `SELECT c.group_path path,c.is_file,c.dateCategory,SUM(c.added) added,SUM(c.removed) removed,COUNT(*) count,1 present,
    MIN(c.fromAt) fromAt,MAX(c.toAt) toAt,
    SUM(CASE WHEN c.added<? THEN c.added ELSE 0 END) smallAdded,
    SUM(CASE WHEN c.added<? THEN c.removed ELSE 0 END) smallRemoved,
    SUM(CASE WHEN c.added<? THEN 1 ELSE 0 END) smallCount,
    MIN(CASE WHEN c.added<? THEN c.fromAt END) smallFromAt,MAX(CASE WHEN c.added<? THEN c.toAt END) smallToAt
    FROM changes c JOIN events last ON last.id=c.last_id WHERE c.added>0
    GROUP BY c.group_path,c.is_file,c.dateCategory HAVING SUM(c.added)>=?`
  const binds = [...args, threshold, threshold, threshold, threshold, threshold, threshold]
  // One report shares the same file changes for totals, group count and the page.
  // Materialize the grouped rows so an out-of-range page does not rerun the scan.
  const evidenceCte = includeEvidence ? `, ranked AS (
    SELECT c.path,c.fileKey,c.group_path groupPath,c.dateCategory,ROW_NUMBER() OVER(PARTITION BY c.group_path,c.dateCategory ORDER BY c.added DESC,c.path) rank
    FROM changes c WHERE c.added>0 AND EXISTS(SELECT 1 FROM page p WHERE p.path=c.group_path AND p.dateCategory=c.dateCategory))` : ''
  const evidenceColumn = includeEvidence ? `,CASE WHEN ROW_NUMBER() OVER(ORDER BY p.added DESC,p.path)=1 THEN
    (SELECT json_group_array(json_object('path',path,'fileKey',fileKey,'groupPath',groupPath,'dateCategory',dateCategory,'rank',rank)) FROM ranked WHERE rank<=8) END evidenceJSON` : ''
  const combined = `${aggregate}, grouped AS MATERIALIZED (${grouped}), totals AS (
    SELECT COALESCE(SUM(added),0) totalAdded,
      COALESCE(SUM(CASE WHEN dateCategory='known' THEN added ELSE 0 END),0) totalKnownAdded,
      COALESCE(SUM(CASE WHEN dateCategory='uncertain' THEN added ELSE 0 END),0) totalUncertainAdded FROM changes),
    page AS MATERIALIZED (SELECT * FROM grouped ORDER BY added DESC,path LIMIT 50 OFFSET ?)${evidenceCte}
    SELECT t.*, (SELECT COUNT(*) FROM grouped) totalGroups,p.*${evidenceColumn} FROM totals t
    LEFT JOIN page p ON 1=1 ORDER BY p.added DESC,p.path`
  const rows = db.prepare(combined).all(...binds, offset), firstRow = rows[0]
  const totals = { added: firstRow.totalAdded, knownAdded: firstRow.totalKnownAdded, uncertainAdded: firstRow.totalUncertainAdded }
  const totalGroups = firstRow.totalGroups
  const page = rows.filter(row => row.path != null)
  const groups = page.map(({ totalAdded, totalKnownAdded, totalUncertainAdded, totalGroups, evidenceJSON, ...row }) => ({
    ...row, kind: row.is_file ? 'file' : 'folder', name: path.basename(row.path) || row.path,
    locationPath: row.present ? row.path : path.dirname(row.path)
  }))
  const diagnostic = db.prepare(`SELECT COALESCE(SUM(removed),0) removed,COALESCE(SUM(CASE WHEN (file_key IS NULL OR file_key LIKE 'path:%') AND added>0 THEN 1 ELSE 0 END),0) legacy FROM events WHERE ${where}`).get(...args)
  const usedBefore = first.used_before ?? (period > 0 ? first.used_after : null)
  const result = { ...metadata, ...totals, removed: diagnostic.removed, legacyUnverified: diagnostic.legacy > 0,
    usedDelta: usedBefore == null || latest.used_after == null ? null : latest.used_after - usedBefore,
    groups, totalGroups, nextOffset: offset + page.length }
  if (includeEvidence) {
    const evidenceRow = rows.find(row => typeof row.evidenceJSON === 'string')
    if (!evidenceRow) throw Error('磁盘记录核对信息不完整。')
    Object.defineProperty(result, 'verificationEvidence', { value: JSON.parse(evidenceRow.evidenceJSON) })
  }
  return result
}
function monitorDetails(db, input, now = Date.now()) {
  const { period, threshold, offset, dateCategory } = queryOptions(input)
  if (typeof input.groupPath !== 'string' || input.groupPath.length > 32768) throw Error('文件夹记录无效。')
  const choice = db && selection(db, period, now)
  if (!choice) return { items: [], total: 0 }
  if (!hasEventIdentity(db)) return { at: stateOf(db).at, items: [], total: 0, nextOffset: offset, legacyUnverified: true }
  const sql = `${fileTotals(db, choice.where, period === 0 ? null : choice.since, true)} SELECT c.path,c.fileKey,c.dateCategory,c.currentBytes,c.added,c.removed,first.before_bytes beforeBytes,c.afterBytes,1 present,c.fromAt,c.toAt
    FROM changes c JOIN events first ON first.id=c.first_id
    WHERE c.group_path=? AND c.added>0 AND c.added>=? ${dateCategory ? 'AND c.dateCategory=?' : ''}`
  const args = [...choice.args, input.groupPath, input.groupPath, threshold, ...(dateCategory ? [dateCategory] : [])]
  const page = db.prepare(`SELECT d.*,COUNT(*) OVER() total FROM(${sql}) d ORDER BY added DESC,path LIMIT 30 OFFSET ?`).all(...args, offset)
  const total = page[0]?.total ?? (offset ? db.prepare(`SELECT COUNT(*) total FROM(${sql})`).get(...args).total : 0)
  return { at: stateOf(db).at, items: page.map(({ total, ...row }) => ({ ...row, name: path.basename(row.path) })), total, nextOffset: offset + page.length }
}

function monitorEvidence(db, input, groups, now = Date.now()) {
  if (!groups.length || !hasEventIdentity(db)) return []
  const { period } = queryOptions(input), choice = selection(db, period, now)
  const pairs = groups.flatMap(group => [group.path, group.dateCategory])
  const where = groups.map(() => '(c.group_path=? AND c.dateCategory=?)').join(' OR ')
  return db.prepare(`${fileTotals(db, choice.where, period === 0 ? null : choice.since)}, ranked AS(
    SELECT c.path,c.fileKey,c.group_path groupPath,c.dateCategory,ROW_NUMBER() OVER(PARTITION BY c.group_path,c.dateCategory ORDER BY c.added DESC,c.path) rank
    FROM changes c WHERE c.added>0 AND (${where})) SELECT * FROM ranked WHERE rank<=8`).all(...choice.args, ...pairs)
}

module.exports = { MB, inside, insideMatcher, openMonitorDatabase, beginSnapshot, finishSnapshot, stateOf, monitorReport, monitorDetails, monitorEvidence, queryOptions }
