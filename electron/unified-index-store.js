const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { DatabaseSync } = require('node:sqlite')
const CAPACITY_TEMP_LIMIT = 64 * 1024 * 1024
const CAPACITY_ORDER_BATCH = 4000
function capacityTempFreeBytes() {
  const locations = [os.tmpdir(), ...(process.platform === 'win32' ? [process.env.TMP, process.env.TEMP] : [])].filter(Boolean)
  let lowest
  for (const location of new Set(locations.map(value => path.resolve(value)))) {
    const disk = fs.statfsSync(location, { bigint: true }), free = disk.bavail * disk.bsize
    if (lowest === undefined || free < lowest) lowest = free
  }
  return lowest ?? 0n
}
const key = value => process.platform === 'win32' ? path.resolve(value).toLowerCase() : path.resolve(value)
const inside = (target, root) => key(target) === key(root) || key(target).startsWith(key(root).replace(/[\\/]$/, '') + path.sep)
const ns = (stat, field) => stat[field + 'Ns'] != null ? BigInt(stat[field + 'Ns']) : BigInt(Math.round(Number(stat[field + 'Ms']) * 1e6))
const timeBinding = value => value >= -9223372036854775808n && value <= 9223372036854775807n ? value : String(value)
const identityBinding = value => {
  const number = BigInt(value)
  if (number < 0n || number > 18446744073709551615n) return String(value)
  const buffer = Buffer.alloc(8); buffer.writeBigUInt64LE(number); return buffer
}
const identityText = value => value instanceof Uint8Array && value.length === 8
  ? String(new DataView(value.buffer, value.byteOffset, 8).getBigUint64(0, true))
  : String(value ?? 0)
const milliseconds = value => Number(BigInt(value) / 1000000n) + Number(BigInt(value) % 1000000n) / 1e6
const stamp = stat => [String(stat.dev), String(stat.ino), String(ns(stat, 'birthtime'))].join(':')

function openIndex(filename, { create = false, readOnly = !create } = {}) {
  for (const target of [filename, filename + '-wal', filename + '-shm']) {
    if (fs.existsSync(target) && fs.lstatSync(target).isSymbolicLink()) throw Error('扫描记录包含链接，已停止访问。')
  }
  if (!create && !fs.existsSync(filename)) throw Error('扫描记录不存在，请重新扫描。')
  if (create) require('./scan-record-ownership').createRecordFile(filename)
  const db = new DatabaseSync(filename, { readOnly })
  try {
    db.function('casefold', value => String(value ?? '').toLowerCase())
    if (create) {
      // A snapshot is derived data: if the write is interrupted the file is thrown away
      // and the volume is scanned again, so skip the rollback journal and fsyncs.
      db.exec(`PRAGMA journal_mode=OFF; PRAGMA synchronous=OFF; PRAGMA temp_store=MEMORY; PRAGMA cache_size=-131072;
        CREATE TABLE meta(key TEXT PRIMARY KEY,value TEXT NOT NULL);
        CREATE TABLE folders(id INTEGER PRIMARY KEY AUTOINCREMENT,path TEXT NOT NULL UNIQUE,k TEXT NOT NULL,parent INTEGER,mtime BLOB,ctime BLOB,birth BLOB,dev TEXT,ino TEXT);
        CREATE TABLE files(id INTEGER PRIMARY KEY AUTOINCREMENT,folder INTEGER NOT NULL,name TEXT NOT NULL,bytes INTEGER NOT NULL,mtime BLOB NOT NULL,ctime BLOB NOT NULL,birth BLOB NOT NULL,dev TEXT NOT NULL,ino TEXT NOT NULL,links INTEGER NOT NULL);
        CREATE UNIQUE INDEX file_path ON files(folder,name);
        CREATE TABLE issues(path TEXT PRIMARY KEY,code TEXT NOT NULL);
        PRAGMA user_version=1;`)
      db.prepare('INSERT INTO meta VALUES(?,?)').run('kind', 'TV-unified-index-v1')
    } else {
      if (readOnly) db.exec('PRAGMA cache_size=-65536; PRAGMA mmap_size=268435456;')
      if (db.prepare("SELECT value FROM meta WHERE key='kind'").get()?.value !== 'TV-unified-index-v1' || db.prepare('PRAGMA user_version').get().user_version !== 1) throw Error('扫描记录格式无法识别，原文件已保留。')
    }
    return db
  } catch (error) { db.close(); throw error }
}

function indexWriter(filename, { append = false, incrementalLinks = false } = {}) {
  const db = openIndex(filename, append ? { readOnly: false } : { create: true })
  if (incrementalLinks && !append) { db.close(); throw Error('增量硬链接核对需要现有记录。') }
  if (incrementalLinks) db.exec('CREATE TEMP TABLE changed_link_ids(dev TEXT NOT NULL,ino NOT NULL,PRIMARY KEY(dev,ino)) WITHOUT ROWID')
  const changedLink = incrementalLinks ? db.prepare('INSERT OR IGNORE INTO changed_link_ids VALUES(?,?)') : null
  const addFolder = db.prepare('INSERT OR IGNORE INTO folders(path,k,parent,mtime,ctime,birth,dev,ino) VALUES(?,?,?,?,?,?,?,?)')
  const folderId = db.prepare('SELECT id FROM folders WHERE path=?')
  const updateFolder = db.prepare('UPDATE folders SET mtime=?,ctime=?,birth=?,dev=?,ino=? WHERE id=?')
  const insertFiles = 'INSERT OR REPLACE INTO files(folder,name,bytes,mtime,ctime,birth,dev,ino,links) VALUES'
  const addFile = db.prepare(insertFiles + '(?,?,?,?,?,?,?,?,?)')
  const addIssue = db.prepare('INSERT OR REPLACE INTO issues VALUES(?,?)')
  const batchSize = 200, pendingFiles = []
  const addFileBatch = append ? null : db.prepare(insertFiles + Array(batchSize).fill('(?,?,?,?,?,?,?,?,?)').join(','))
  let operations = 0, transaction = false, repairSeenFolder, repairIssue
  function flushFiles() {
    if (!pendingFiles.length) return
    if (pendingFiles.length === batchSize * 9) addFileBatch.run(...pendingFiles)
    else for (let offset = 0; offset < pendingFiles.length; offset += 9) addFile.run(...pendingFiles.slice(offset, offset + 9))
    pendingFiles.length = 0
  }
  function flush() { flushFiles(); if (transaction) { db.exec('COMMIT'); transaction = false }; operations = 0 }
  // One commit per 50k rows keeps the journal from dominating a whole-volume build;
  // a cancelled or failed scan still rolls back the open transaction.
  function begin() { if (!transaction) { db.exec('BEGIN'); transaction = true }; if (++operations > 50000) { flush(); db.exec('BEGIN'); transaction = true } }
  function directory(target, stat, parent = null) {
    begin()
    const resolved = path.resolve(target), normalized = process.platform === 'win32' ? resolved.toLowerCase() : resolved
    const values = stat ? [timeBinding(ns(stat, 'mtime')), timeBinding(ns(stat, 'ctime')), timeBinding(ns(stat, 'birthtime')), String(stat.dev), identityBinding(stat.ino)] : [null, null, null, null, null]
    const result = addFolder.run(resolved, normalized, parent, ...values)
    const inserted = result.changes
    const id = inserted ? result.lastInsertRowid : folderId.get(resolved).id
    if (!Number.isSafeInteger(id) || id < 1) throw Error('目录编号超出安全范围，原记录保持不变。')
    // A freshly inserted row already holds these values; only an existing row (append
    // or permission repair) needs the refresh, which is the whole of a first scan.
    if (stat && !inserted) updateFolder.run(...values, id)
    if (stat && repairSeenFolder) repairSeenFolder.run(id)
    return id
  }
  return {
    directory,
    beginPermissionRepair(targets) {
      if (!append || repairSeenFolder) throw Error('补扫记录状态无效。')
      begin()
      db.exec(`CREATE TEMP TABLE repair_old_files(id INTEGER PRIMARY KEY);
        CREATE TEMP TABLE repair_old_folders(id INTEGER PRIMARY KEY);
        CREATE TEMP TABLE repair_seen_folders(id INTEGER PRIMARY KEY);
        CREATE TEMP TABLE repair_issues(path TEXT PRIMARY KEY);`)
      repairSeenFolder = db.prepare('INSERT OR IGNORE INTO repair_seen_folders VALUES(?)')
      repairIssue = db.prepare('INSERT OR IGNORE INTO repair_issues VALUES(?)')
      for (const value of targets) {
        const target = path.resolve(value), prefix = target.replace(/[\\/]$/, '') + path.sep
        const end = target.replace(/[\\/]$/, '') + String.fromCharCode(path.sep.charCodeAt(0) + 1)
        db.prepare('INSERT OR IGNORE INTO repair_old_files SELECT f.id FROM files f JOIN folders d ON d.id=f.folder WHERE d.path=? AND f.name=?').run(path.dirname(target), path.basename(target))
        db.prepare('INSERT OR IGNORE INTO repair_old_files SELECT f.id FROM files f JOIN folders d ON d.id=f.folder WHERE d.path=? OR (d.path>=? AND d.path<?)').run(target, prefix, end)
        db.prepare('INSERT OR IGNORE INTO repair_old_folders SELECT id FROM folders WHERE path=? OR (path>=? AND path<?)').run(target, prefix, end)
      }
    },
    finishPermissionRepair() {
      if (!repairSeenFolder) throw Error('补扫记录尚未初始化。')
      begin()
      // Refreshed files receive new ids via INSERT OR REPLACE. Old ids not seen
      // again are gone, unless a fresh issue prevents checking their subtree.
      const separator = "'" + path.sep + "'", full = '(d.path || ' + separator + ' || f.name)'
      db.exec(`DELETE FROM files AS f WHERE id IN(SELECT id FROM repair_old_files)
        AND NOT EXISTS(SELECT 1 FROM folders d JOIN repair_issues i ON
          ${full}=i.path OR substr(${full},1,length(i.path)+1)=i.path || ${separator}
          WHERE d.id=f.folder);
        DELETE FROM folders AS d WHERE id IN(SELECT id FROM repair_old_folders)
          AND id NOT IN(SELECT id FROM repair_seen_folders)
          AND NOT EXISTS(SELECT 1 FROM repair_issues i WHERE d.path=i.path OR substr(d.path,1,length(i.path)+1)=i.path || ${separator});`)
      repairSeenFolder = null; repairIssue = null
    },
    file(target, stat, folder) {
      begin()
      const values = [folder, path.basename(target), BigInt(stat.size), timeBinding(ns(stat, 'mtime')), timeBinding(ns(stat, 'ctime')), timeBinding(ns(stat, 'birthtime')), String(stat.dev), identityBinding(stat.ino), Number(stat.nlink)]
      // Append and permission repair must remain immediately visible to ordered mutations.
      if (append) addFile.run(...values)
      else { pendingFiles.push(...values); if (pendingFiles.length === batchSize * 9) flushFiles() }
      if (changedLink && String(stat.ino) !== '0') changedLink.run(values[6], values[7])
    },
    issue(target, code) { begin(); const resolved = path.resolve(target); addIssue.run(resolved, String(code)); if (repairIssue) repairIssue.run(resolved) },
    clearIssues(target, recursive = true) { begin(); const prefix = path.resolve(target).replace(/[\\/]$/, '') + path.sep; if (recursive) db.prepare('DELETE FROM issues WHERE path=? OR substr(path,1,?)=?').run(path.resolve(target), prefix.length, prefix); else db.prepare('DELETE FROM issues WHERE path=?').run(path.resolve(target)) },
    removeFile(target) { begin(); flushFiles(); const parent = folderId.get(path.dirname(path.resolve(target))); if (parent) db.prepare('DELETE FROM files WHERE folder=? AND name=?').run(parent.id, path.basename(target)) },
    remove(target) {
      begin()
      flushFiles()
      target = path.resolve(target)
      const parent = folderId.get(path.dirname(target))
      if (parent) db.prepare('DELETE FROM files WHERE folder=? AND name=?').run(parent.id, path.basename(target))
      const value = target.replace(/[\\/]$/, ''), prefix = value + path.sep, end = value + String.fromCharCode(path.sep.charCodeAt(0) + 1)
      const where = 'path=? OR (path>=? AND path<?)', args = [target, prefix, end]
      db.prepare(`DELETE FROM files WHERE folder IN(SELECT id FROM folders WHERE ${where})`).run(...args)
      db.prepare(`DELETE FROM folders WHERE ${where}`).run(...args)
      const issuePrefix = target.replace(/[\\/]$/, '') + path.sep
      db.prepare('DELETE FROM issues WHERE path=? OR substr(path,1,?)=?').run(target, issuePrefix.length, issuePrefix)
    },
    counts() { flush(); return { files: db.prepare('SELECT count(*) AS n FROM files').get().n, directories: db.prepare('SELECT count(*) AS n FROM folders').get().n, unreadable: db.prepare('SELECT count(*) AS n FROM issues').get().n, permissions: db.prepare("SELECT count(*) AS n FROM issues WHERE code IN ('EACCES','EPERM')").get().n } },
    finish(state) {
      flush()
      // These indexes serve readers only. Build once after bulk insertion rather
      // than maintaining three extra trees for every scanned metadata row.
      db.exec('CREATE INDEX IF NOT EXISTS folder_lookup ON folders(k); CREATE INDEX IF NOT EXISTS folder_parent ON folders(parent); CREATE INDEX IF NOT EXISTS folder_identity ON folders(ino); CREATE INDEX IF NOT EXISTS file_identity ON files(ino,dev); CREATE INDEX IF NOT EXISTS file_size ON files(bytes DESC,id,folder)')
      if (state.linksDerived) {
        // Records built from directory listings hold no link count. Every name in the
        // record was enumerated, so names sharing an identity are one hardlink group
        // and their number is the count readers compare against. Deleting re-reads the
        // live count, so an undercount can only hide a shared file from a list, never
        // let a shared file reach a delete path as if it were exclusive.
        const groups = incrementalLinks
          ? 'SELECT f.dev,f.ino,count(*) AS total FROM changed_link_ids c CROSS JOIN files f INDEXED BY file_identity ON f.ino=c.ino AND f.dev=c.dev GROUP BY f.dev,f.ino HAVING count(*)>1'
          : "SELECT dev,ino,count(*) AS total FROM files WHERE ino<>zeroblob(8) AND ino<>'0' GROUP BY dev,ino HAVING count(*)>1"
        db.exec(`CREATE TEMP TABLE dup_links AS ${groups}; CREATE INDEX dup_links_key ON dup_links(dev,ino);`)
        // One statement for every group: a prepared update per group costs a VM round
        // trip each, and a system volume has tens of thousands of hardlink groups.
        db.exec('BEGIN')
        try {
          // Some scoped entries come from lstat and already have a higher live link
          // count than the number of names inside the selected scopes.
          db.exec('UPDATE files SET links=max(files.links,d.total) FROM dup_links AS d WHERE files.dev=d.dev AND files.ino=d.ino')
          db.exec('COMMIT')
        } catch (error) { db.exec('ROLLBACK'); throw error }
      }
      db.prepare('INSERT OR REPLACE INTO meta VALUES(?,?)').run('state', JSON.stringify(state)); db.close()
    },
    close() { pendingFiles.length = 0; try { if (transaction) db.exec('ROLLBACK') } finally { db.close() } }
  }
}

const columns = 'f.id,f.name,f.bytes,CAST(f.mtime AS TEXT) AS mtime,CAST(f.ctime AS TEXT) AS ctime,CAST(f.birth AS TEXT) AS birth,f.dev,f.ino,f.links,d.path AS directory'
function publicFile(row) {
  return { id: String(row.id), path: path.join(row.directory, row.name), name: row.name, size: Number(row.bytes), bytes: Number(row.bytes),
    modifiedAt: milliseconds(row.mtime), mtimeMs: milliseconds(row.mtime), mtimeNs: row.mtime, ctimeNs: row.ctime, birthtimeNs: row.birth,
    links: row.links, fileIdentity: { dev: row.dev, ino: identityText(row.ino), ctimeMs: milliseconds(row.ctime), exact: true } }
}

function indexReader(filename) {
  const db = openIndex(filename)
  const state = JSON.parse(db.prepare("SELECT value FROM meta WHERE key='state'").get()?.value || 'null')
  if (!state?.root || !path.isAbsolute(state.root)) { db.close(); throw Error('扫描记录损坏，请重新扫描。') }
  const versionStatement = db.prepare('PRAGMA data_version')
  let fileByIdStatement
  let countVersion = null
  let rootCoversAllFolders = null
  const counts = new Map()
  const dataVersion = () => versionStatement.get().data_version
  function coversAllFolders(version = dataVersion()) {
    if (version !== countVersion) { counts.clear(); rootCoversAllFolders = null; countVersion = version }
    if (rootCoversAllFolders === null) {
      const value = state.root.replace(/[\\/]$/, ''), prefix = value + path.sep
      const end = value + String.fromCharCode(path.sep.charCodeAt(0) + 1)
      const outside = db.prepare('SELECT 1 FROM folders WHERE NOT (path=? OR (path>=? AND path<?)) LIMIT 1').get(state.root, prefix, end)
      if (dataVersion() === version) rootCoversAllFolders = !outside
      else return !outside
    }
    return rootCoversAllFolders
  }
  function folder(target) {
    const exact = db.prepare('SELECT id,path,dev,ino FROM folders WHERE path=?').get(path.resolve(target))
    if (exact || process.platform !== 'win32') return exact
    const alternatives = db.prepare('SELECT id,path,dev,ino FROM folders WHERE k=? LIMIT 2').all(key(target))
    return alternatives.length === 1 ? alternatives[0] : null
  }
  function scope(target = state.root) {
    if (!inside(target, state.root)) throw Error('位置超出本次扫描范围。')
    target = folder(target)?.path || path.resolve(target)
    const value = target.replace(/[\\/]$/, ''), prefix = value + path.sep
    // Increment the separator, not an appended Unicode sentinel: every legal name fits.
    const end = value + String.fromCharCode(path.sep.charCodeAt(0) + 1)
    return { sql: '(d.path=? OR (d.path>=? AND d.path<?))', args: [target, prefix, end], target }
  }
  function selection(target, { query = '', minBytes = 0, maxBytes = Number.MAX_SAFE_INTEGER } = {}) {
    const exact = file(target)
    const range = exact ? { sql: 'd.path=? AND f.name=?', args: [path.dirname(exact.path), exact.name] } : scope(target)
    const extra = query ? ' AND instr(casefold(d.path || ? || f.name),?)>0' : ''
    return { sql: range.sql + ' AND f.bytes>=? AND f.bytes<=?' + extra,
      args: [...range.args, Math.max(0, Math.floor(minBytes)), Math.min(Number.MAX_SAFE_INTEGER, Math.floor(maxBytes)), ...(query ? [path.sep, process.platform === 'win32' ? query.toLowerCase() : query] : [])] }
  }
  function *files(target = state.root, options = {}) {
    const where = selection(target, options)
    // Cleanup rules usually address small subtrees of a larger record. Starting
    // from folder paths avoids scanning the whole size index for every rule.
    const from = options.folderFirst === true ? 'folders d CROSS JOIN files f ON f.folder=d.id' : 'files f JOIN folders d ON d.id=f.folder'
    for (const row of db.prepare(`SELECT ${columns} FROM ${from} WHERE ${where.sql} ORDER BY f.id`).iterate(...where.args)) yield publicFile(row)
  }
  function assertTimestampValue(value) {
    if (typeof value === 'bigint') return
    if (typeof value === 'string') { BigInt(value); return }
    throw Error('文件时间格式无效。')
  }
  function monitorIdentity(row, directory) {
    const ino = identityText(row.ino)
    return ino !== '0' ? `${row.dev}:${ino}:${row.birth}` : 'path:' + path.join(directory, row.name).toLowerCase()
  }
  function monitorEntry(folderId, directory, row) {
    assertTimestampValue(row.mtime); assertTimestampValue(row.ctime)
    return { folderId, directory, name: row.name, bytes: Number(row.bytes), identity: monitorIdentity(row, directory) }
  }
  function *monitorFolderEntries(target = state.root) {
    const where = selection(target)
    if (key(target) === key(state.root) && where.sql.startsWith('(d.path=? OR')) {
      const folders = new Map()
      for (const folderRow of db.prepare('SELECT id,path FROM folders').all()) folders.set(Number(folderRow.id), folderRow.path)
      const statement = db.prepare('SELECT folder,name,bytes,mtime,ctime,birth,dev,ino FROM files ORDER BY id')
      statement.setReadBigInts(true)
      for (const row of statement.iterate()) {
        const folderId = Number(row.folder), directory = folders.get(folderId)
        if (directory != null) yield monitorEntry(folderId, directory, row)
      }
      return
    }
    const statement = db.prepare(`SELECT f.folder,d.path AS directory,f.name,f.bytes,f.mtime,f.ctime,f.birth,f.dev,f.ino FROM files f JOIN folders d ON d.id=f.folder WHERE ${where.sql} ORDER BY f.id`)
    statement.setReadBigInts(true)
    for (const row of statement.iterate(...where.args)) yield monitorEntry(Number(row.folder), row.directory, row)
  }
  function *monitorFiles(target = state.root) {
    for (const entry of monitorFolderEntries(target)) {
      yield { path: path.join(entry.directory, entry.name), bytes: entry.bytes, identity: entry.identity }
    }
  }
  function file(target) {
    if (!inside(target, state.root)) return null
    const parent = folder(path.dirname(target))
    if (!parent) return null
    let row = db.prepare(`SELECT ${columns} FROM files f JOIN folders d ON d.id=f.folder WHERE d.id=? AND f.name=?`).get(parent.id, path.basename(target))
    if (!row && process.platform === 'win32') {
      const names = db.prepare(`SELECT ${columns} FROM files f JOIN folders d ON d.id=f.folder WHERE d.id=? AND casefold(f.name)=? LIMIT 2`).all(parent.id, path.basename(target).toLowerCase())
      if (names.length === 1) row = names[0]
    }
    return row ? publicFile(row) : null
  }
  function fileById(id) {
    fileByIdStatement ||= db.prepare(`SELECT ${columns} FROM files f JOIN folders d ON d.id=f.folder WHERE f.id=?`)
    const row = fileByIdStatement.get(id)
    return row ? publicFile(row) : null
  }
  const fileStatements = new Map()
  function filesByIds(ids) {
    if (!Array.isArray(ids) || ids.length > 256 || ids.some(id => !Number.isSafeInteger(id) || id < 1)) throw Error('文件编号无效。')
    if (!ids.length) return new Map()
    let statement = fileStatements.get(ids.length)
    if (!statement) {
      statement = db.prepare(`SELECT ${columns} FROM files f JOIN folders d ON d.id=f.folder WHERE f.id IN (${ids.map(() => '?').join(',')})`)
      fileStatements.set(ids.length, statement)
    }
    return new Map(statement.all(...ids).map(row => [row.id, publicFile(row)]))
  }
  const pathStatements = new Map()
  function pathsByIds(ids) {
    if (!Array.isArray(ids) || ids.length > 256 || ids.some(id => !Number.isSafeInteger(id) || id < 1)) throw Error('文件编号无效。')
    if (!ids.length) return new Map()
    let statement = pathStatements.get(ids.length)
    if (!statement) {
      statement = db.prepare(`SELECT f.id,f.name,d.path AS directory FROM files f JOIN folders d ON d.id=f.folder WHERE f.id IN (${ids.map(() => '?').join(',')})`)
      pathStatements.set(ids.length, statement)
    }
    return new Map(statement.all(...ids).map(row => [row.id, path.join(row.directory, row.name)]))
  }
  function folderByIdentity(id) {
    const rows = db.prepare('SELECT path,dev,ino FROM folders WHERE ino=? LIMIT 2').all(identityBinding(id))
    return rows.length === 1 ? { ...rows[0], ino: identityText(rows[0].ino) } : null
  }
  function filesByIdentity(id) {
    return db.prepare(`SELECT ${columns} FROM files f JOIN folders d ON d.id=f.folder WHERE f.ino=?`).all(identityBinding(id)).map(publicFile)
  }
  const BUILTIN_CAPACITY_FILES = Symbol.for('trashvoid.builtinCapacityFiles')
  function *capacityFolders() { yield *db.prepare('SELECT id,parent,path,CAST(mtime AS TEXT) AS mtime FROM folders ORDER BY id').iterate() }
  function *capacityFiles(rootFolderId) { yield *db.prepare('SELECT id,folder,name,bytes,links,CASE WHEN folder=? THEN CAST(mtime AS TEXT) END AS rootMtime,CASE WHEN links>1 THEN dev END AS dev,CASE WHEN links>1 THEN ino END AS ino FROM files ORDER BY id').iterate(rootFolderId ?? null) }
  capacityFiles[BUILTIN_CAPACITY_FILES] = true
  let capacityStatements
  function capacityOps() {
    if (!capacityStatements) {
      const colon = process.platform === 'win32' ? " OR instr(name,':')>0" : ''
      capacityStatements = {
        bounds: db.prepare('SELECT min(id) AS minId,max(id) AS maxId FROM files'),
        nextBound: db.prepare('SELECT id FROM files WHERE id>? ORDER BY id LIMIT 1 OFFSET ?'),
        invalid: db.prepare(`SELECT folder,name,bytes FROM files WHERE id>? AND id<=? AND (typeof(bytes) NOT IN ('integer','real') OR bytes<0 OR name IN ('','.','..') OR instr(name,'/')>0 OR instr(name,char(92))>0 OR instr(name,char(0))>0${colon}) LIMIT 1`),
        singleLink: db.prepare('SELECT folder,count(*) AS n,sum(bytes) AS b FROM files WHERE id>? AND id<=? AND links<=1 GROUP BY folder'),
        multiLink: db.prepare('SELECT id,folder,name,bytes,links,dev,ino FROM files WHERE id>? AND id<=? AND links>1 ORDER BY id'),
        rootFiles: db.prepare('SELECT id,name,bytes,CAST(mtime AS TEXT) AS mtime FROM files WHERE folder=? AND id>? AND id<=? ORDER BY id'),
        largestAll: db.prepare('SELECT id,folder,name,bytes,links FROM files ORDER BY bytes DESC,id ASC'),
        largestBounded: db.prepare('SELECT id,folder,name,bytes,links FROM files WHERE id<=? ORDER BY bytes DESC,id ASC')
      }
    }
    return capacityStatements
  }
  const capacityBounds = () => capacityOps().bounds.get()
  const capacityNextBound = (afterId, offset) => capacityOps().nextBound.get(afterId, offset)?.id ?? null
  const capacityInvalidRow = (afterId, endId) => capacityOps().invalid.get(afterId, endId)
  const capacitySingleLinkRange = (afterId, endId) => capacityOps().singleLink.all(afterId, endId)
  const capacityMultiLinkRange = (afterId, endId) => capacityOps().multiLink.all(afterId, endId)
  const capacityRootFilesRange = (folderId, afterId, endId) => capacityOps().rootFiles.all(folderId, afterId, endId)
  function *capacityLargestFiles(maxId = null) {
    const ops = capacityOps()
    yield *(maxId == null ? ops.largestAll.iterate() : ops.largestBounded.iterate(maxId))
  }
  let capacityDetails
  function capacityFileDetails(id) {
    capacityDetails ||= db.prepare('SELECT CAST(mtime AS TEXT) AS mtime,CAST(ctime AS TEXT) AS ctime,dev,ino FROM files WHERE id=?')
    const row = capacityDetails.get(id)
    if (!row) throw Error('文件记录缺少详细信息，请重新检查。')
    return row
  }
  function *references(target = state.root, options = {}) {
    const where = selection(target, options)
    for (const row of db.prepare(`SELECT f.id,f.bytes FROM files f JOIN folders d ON d.id=f.folder WHERE ${where.sql} ORDER BY f.id`).iterate(...where.args)) yield row
  }
  // Substring matching cannot use an index, and one synchronous pass over a
  // full disk blocks the main process long enough for Windows to call the
  // window unresponsive. Walk the table in id order in small batches instead,
  // so each statement stays short and the caller can yield between them.
  function *searchFiles(target = state.root, { query = '', batch = 4000, yieldProgress = false } = {}) {
    const needle = String(query).toLowerCase()
    const size = Math.max(200, Math.min(20000, Math.floor(Number(batch)) || 4000))
    const exact = file(target)
    const needsSeparator = needle.includes(path.sep)
    if (!exact && key(target) === key(state.root) && coversAllFolders()) {
      let matchedFolders = null, folderPrefixes = null
      if (needle) {
        matchedFolders = new Set()
        if (needsSeparator) folderPrefixes = new Map()
        for (const row of db.prepare('SELECT id,k FROM folders').iterate()) {
          const prefix = row.k.endsWith(path.sep) ? row.k : row.k + path.sep
          if (prefix.includes(needle)) matchedFolders.add(row.id)
          else if (needsSeparator) folderPrefixes.set(row.id, prefix)
        }
      }
      const statement = db.prepare(`SELECT ${needle ? 'id,bytes,folder,name' : 'id,bytes'} FROM files WHERE id>? ORDER BY id LIMIT ${size}`)
      let cursor = 0, scanned = 0
      for (;;) {
        const rows = statement.all(cursor)
        if (!rows.length) return
        cursor = rows[rows.length - 1].id
        for (const row of rows) {
          if (needle && !matchedFolders.has(row.folder)) {
            const lowerName = row.name.toLowerCase()
            if (needsSeparator) {
              const prefix = folderPrefixes.get(row.folder)
              if (prefix === undefined || !(prefix + lowerName).includes(needle)) continue
            } else if (!lowerName.includes(needle)) continue
          }
          yield { id: row.id, bytes: row.bytes, scanned: cursor }
        }
        scanned += rows.length
        if (yieldProgress) yield { batchComplete: true, scanned }
      }
    }
    const range = exact ? { sql: 'd.path=? AND f.name=?', args: [path.dirname(exact.path), exact.name] } : scope(target)
    const statement = db.prepare(`SELECT ${needle ? 'f.id,f.bytes,f.folder,d.k AS folderKey,f.name' : 'f.id,f.bytes'} FROM files f JOIN folders d ON d.id=f.folder WHERE ${range.sql} AND f.id>? ORDER BY f.id LIMIT ${size}`)
    const folderCache = needle ? new Map() : null
    let cursor = 0, scanned = 0
    for (;;) {
      const rows = statement.all(...range.args, cursor)
      if (!rows.length) return
      cursor = rows[rows.length - 1].id
      for (const row of rows) {
        if (needle) {
          let cached = folderCache.get(row.folder)
          if (cached === undefined) {
            const prefix = row.folderKey.endsWith(path.sep) ? row.folderKey : row.folderKey + path.sep
            cached = { matched: prefix.includes(needle), prefix }
            if (folderCache.size >= 32768) folderCache.clear()
            folderCache.set(row.folder, cached)
          }
          if (!cached.matched) {
            const lowerName = row.name.toLowerCase()
            if (needsSeparator ? !(cached.prefix + lowerName).includes(needle) : !lowerName.includes(needle)) continue
          }
        }
        yield { id: row.id, bytes: row.bytes, scanned: cursor }
      }
      scanned += rows.length
      if (yieldProgress) yield { batchComplete: true, scanned }
    }
  }
  function searchEmptyQueryMinBytes(target = state.root, minBytes = 0) {
    if (!(minBytes > 0) || file(target) || key(target) !== key(state.root) || !coversAllFolders()) return null
    const total = db.prepare('SELECT count(*) AS n FROM files').get().n
    const rows = db.prepare('SELECT id,bytes FROM files WHERE bytes>=?').iterate(minBytes)
    return { total, rows }
  }
  function searchByFtsIds(target = state.root, { fileIds = [], folderIds = [] } = {}) {
    if (file(target)) return null
    const wholeRoot = key(target) === key(state.root) && coversAllFolders()
    let allowedFolders = null
    if (!wholeRoot) {
      const range = scope(target)
      allowedFolders = new Set(db.prepare(`SELECT d.id FROM folders d WHERE ${range.sql}`).all(...range.args).map(r => r.id))
    }
    const seen = new Set()
    const matched = []
    if (folderIds.length) {
      const filteredFolders = allowedFolders ? folderIds.filter(id => allowedFolders.has(id)) : folderIds
      for (let i = 0; i < filteredFolders.length; i += 500) {
        const chunk = filteredFolders.slice(i, i + 500)
        const stmt = db.prepare(`SELECT id, bytes FROM files WHERE folder IN (${chunk.map(() => '?').join(',')})`)
        for (const row of stmt.all(...chunk)) {
          if (!seen.has(row.id)) { seen.add(row.id); matched.push(row) }
        }
      }
    }
    if (fileIds.length) {
      const remaining = seen.size ? fileIds.filter(id => !seen.has(id)) : fileIds
      for (let i = 0; i < remaining.length; i += 500) {
        const chunk = remaining.slice(i, i + 500)
        const stmt = db.prepare(`SELECT id, folder, bytes FROM files WHERE id IN (${chunk.map(() => '?').join(',')})`)
        for (const row of stmt.all(...chunk)) {
          if (allowedFolders && !allowedFolders.has(row.folder)) continue
          if (!seen.has(row.id)) { seen.add(row.id); matched.push({ id: row.id, bytes: row.bytes }) }
        }
      }
    }
    const total = Number(state.files) || db.prepare('SELECT count(*) AS n FROM files').get().n
    return { total, rows: matched }
  }
  function page(target = state.root, options = {}) {
    db.exec('BEGIN')
    let success = false
    try {
    const queryText = String(options.query || '')
    const lo = Math.max(0, Math.floor(options.minBytes ?? 0))
    const hi = Math.min(Number.MAX_SAFE_INTEGER, Math.floor(options.maxBytes ?? Number.MAX_SAFE_INTEGER))
    const offset = Math.max(0, Number.isSafeInteger(options.offset) ? options.offset : 0)
    const limit = Math.max(1, Math.min(200, Number.isSafeInteger(options.limit) ? options.limit : 50))
    const version = dataVersion()
    const wholeRootFast = !queryText && key(target) === key(state.root) && !file(target) && coversAllFolders(version)
    if (wholeRootFast) {
      const unbounded = lo <= 0 && hi >= Number.MAX_SAFE_INTEGER
      const countKey = JSON.stringify(['root-fast', lo, hi])
      let total = counts.get(countKey)
      if (total === undefined) {
        total = unbounded
          ? db.prepare('SELECT count(*) AS n FROM files').get().n
          : db.prepare('SELECT count(*) AS n FROM files WHERE bytes>=? AND bytes<=?').get(lo, hi).n
        if (dataVersion() === version) {
          if (counts.size >= 32) counts.clear()
          counts.set(countKey, total)
        }
      }
      const take = Math.min(limit, Math.max(0, total - offset))
      if (!take) { success = true; return { items: [], total, offset, limit } }
      const reverse = offset > total / 2
      const order = reverse ? 'bytes ASC,id DESC' : 'bytes DESC,id'
      const skip = reverse ? total - offset - take : offset
      const sql = unbounded
        ? `WITH chosen AS MATERIALIZED (SELECT id,bytes FROM files ORDER BY ${order} LIMIT ? OFFSET ?) SELECT ${columns} FROM chosen c JOIN files f ON f.id=c.id JOIN folders d ON d.id=f.folder ORDER BY c.bytes DESC,c.id`
        : `WITH chosen AS MATERIALIZED (SELECT id,bytes FROM files WHERE bytes>=? AND bytes<=? ORDER BY ${order} LIMIT ? OFFSET ?) SELECT ${columns} FROM chosen c JOIN files f ON f.id=c.id JOIN folders d ON d.id=f.folder ORDER BY c.bytes DESC,c.id`
      const items = db.prepare(sql).all(...(unbounded ? [take, skip] : [lo, hi, take, skip])).map(publicFile)
      success = true
      return { items, total, offset, limit }
    }
    const where = selection(target, options)
    const countKey = JSON.stringify([where.sql, where.args])
    if (version !== countVersion) { counts.clear(); rootCoversAllFolders = null; countVersion = version }
    let total = counts.get(countKey)
    if (total === undefined) {
      total = db.prepare(`SELECT count(*) AS n FROM files f JOIN folders d ON d.id=f.folder WHERE ${where.sql}`).get(...where.args).n
      if (dataVersion() === version) {
        if (counts.size >= 32) counts.clear()
        counts.set(countKey, total)
      }
    }
    const take = Math.min(limit, Math.max(0, total - offset))
    if (!take) { success = true; return { items: [], total, offset, limit } }
    const reverse = offset > total / 2
    const order = reverse ? 'f.bytes ASC,f.id DESC' : 'f.bytes DESC,f.id'
    const skip = reverse ? total - offset - take : offset
    const items = db.prepare(`WITH chosen AS MATERIALIZED (SELECT f.id,f.bytes FROM files f JOIN folders d ON d.id=f.folder WHERE ${where.sql} ORDER BY ${order} LIMIT ? OFFSET ?) SELECT ${columns} FROM chosen c JOIN files f ON f.id=c.id JOIN folders d ON d.id=f.folder ORDER BY c.bytes DESC,c.id`).all(...where.args, take, skip).map(publicFile)
    success = true
    return { items, total, offset, limit }
    } finally { db.exec(success ? 'COMMIT' : 'ROLLBACK') }
  }
  function nextPage(target, { offset, limit, afterBytes, afterId, total }) {
    if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(limit) || limit < 1 || limit > 200 ||
      !Number.isSafeInteger(afterBytes) || afterBytes < 0 || !Number.isSafeInteger(afterId) || afterId < 1 || !Number.isSafeInteger(total) || total < 0) throw Error('分页位置无效。')
    if (key(target) === key(state.root) && !file(target) && coversAllFolders()) {
      const items = db.prepare(`WITH chosen AS MATERIALIZED (
        SELECT id,bytes FROM files WHERE bytes=? AND id>?
        UNION ALL
        SELECT id,bytes FROM files WHERE bytes>=0 AND bytes<?
        ORDER BY 2 DESC,1 LIMIT ?
      ) SELECT ${columns} FROM chosen c JOIN files f ON f.id=c.id JOIN folders d ON d.id=f.folder ORDER BY c.bytes DESC,c.id`)
        .all(afterBytes, afterId, afterBytes, limit).map(publicFile)
      return { items, total, offset, limit }
    }
    const range = scope(target)
    const items = db.prepare(`WITH chosen AS MATERIALIZED (
      SELECT f.id,f.bytes FROM files f JOIN folders d ON d.id=f.folder WHERE ${range.sql} AND f.bytes=? AND f.id>?
      UNION ALL
      SELECT f.id,f.bytes FROM files f JOIN folders d ON d.id=f.folder WHERE ${range.sql} AND f.bytes>=0 AND f.bytes<?
      ORDER BY 2 DESC,1 LIMIT ?
    ) SELECT ${columns} FROM chosen c JOIN files f ON f.id=c.id JOIN folders d ON d.id=f.folder ORDER BY c.bytes DESC,c.id`)
      .all(...range.args, afterBytes, afterId, ...range.args, afterBytes, limit).map(publicFile)
    return { items, total, offset, limit }
  }
  function previousPage(target, { offset, limit, beforeBytes, beforeId, total }) {
    if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(limit) || limit < 1 || limit > 200 ||
      !Number.isSafeInteger(beforeBytes) || beforeBytes < 0 || !Number.isSafeInteger(beforeId) || beforeId < 1 || !Number.isSafeInteger(total) || total < 0) throw Error('分页位置无效。')
    if (key(target) === key(state.root) && !file(target) && coversAllFolders()) {
      const items = db.prepare(`WITH chosen AS MATERIALIZED (
        SELECT id,bytes FROM files WHERE bytes=? AND id<?
        UNION ALL
        SELECT id,bytes FROM files WHERE bytes>? AND bytes<=?
        ORDER BY 2 ASC,1 DESC LIMIT ?
      ) SELECT ${columns} FROM chosen c JOIN files f ON f.id=c.id JOIN folders d ON d.id=f.folder ORDER BY c.bytes DESC,c.id`)
        .all(beforeBytes, beforeId, beforeBytes, Number.MAX_SAFE_INTEGER, limit).map(publicFile)
      return { items, total, offset, limit }
    }
    const range = scope(target)
    const items = db.prepare(`WITH chosen AS MATERIALIZED (
      SELECT f.id,f.bytes FROM files f JOIN folders d ON d.id=f.folder WHERE ${range.sql} AND f.bytes=? AND f.id<?
      UNION ALL
      SELECT f.id,f.bytes FROM files f JOIN folders d ON d.id=f.folder WHERE ${range.sql} AND f.bytes>? AND f.bytes<=?
      ORDER BY 2 ASC,1 DESC LIMIT ?
    ) SELECT ${columns} FROM chosen c JOIN files f ON f.id=c.id JOIN folders d ON d.id=f.folder ORDER BY c.bytes DESC,c.id`)
      .all(...range.args, beforeBytes, beforeId, ...range.args, beforeBytes, Number.MAX_SAFE_INTEGER, limit).map(publicFile)
    return { items, total, offset, limit }
  }
  function children(target) {
    scope(target)
    const current = folder(target)
    if (!current) throw Object.assign(Error('扫描中没有找到这个目录。'), { code: 'ENOENT' })
    const directories = db.prepare('SELECT path FROM folders WHERE parent=? ORDER BY id').all(current.id)
    const rows = db.prepare(`SELECT ${columns} FROM files f JOIN folders d ON d.id=f.folder WHERE f.folder=? ORDER BY f.id`).all(current.id).map(publicFile)
    return [...directories.map(row => ({ name: path.basename(row.path), path: row.path, kind: 'directory' })), ...rows.map(row => ({ ...row, kind: 'file' }))]
  }
  let capacityOrder, readerClosed = false
  function clearCapacityOrder(order) {
    order.cancelled = true
    try { if (order.temporary && !readerClosed) db.exec('DROP TABLE IF EXISTS temp.capacity_order; PRAGMA temp_store=DEFAULT') }
    finally { order.temporary = false; order.building = false; order.indexed = false }
  }
  function setupCapacityOrder(order, clustered) {
    const freeBytes = capacityTempFreeBytes(), budget = Math.min(CAPACITY_TEMP_LIMIT, Number(freeBytes / 40n))
    if (budget < 4 * 1024 * 1024) throw Error('临时空间不足。')
    db.exec('PRAGMA temp_store=FILE')
    order.temporary = true
    const pageSize = db.prepare('PRAGMA temp.page_size').get().page_size, maxPages = Math.floor(budget / pageSize)
    const actualLimit = db.prepare(`PRAGMA temp.max_page_count=${maxPages}`).get().max_page_count
    if (actualLimit > maxPages) throw Error('临时数据库不能限制大小。')
    // Avoid a long build when even a very small per-entry estimate exceeds the budget.
    if (clustered && order.total * 12 > budget) throw Error('临时空间不足。')
    const cacheKb = clustered && os.freemem() >= 2 * 1024 ** 3 ? 16384 : 4096
    db.exec(clustered
      ? `PRAGMA temp.cache_size=-${cacheKb}; CREATE TEMP TABLE capacity_order(sortBytes INTEGER NOT NULL,name TEXT NOT NULL,id INTEGER NOT NULL,PRIMARY KEY(sortBytes,name,id)) WITHOUT ROWID`
      : 'PRAGMA temp.cache_size=-4096; CREATE TEMP TABLE capacity_order(id INTEGER PRIMARY KEY,sortBytes INTEGER NOT NULL,name TEXT NOT NULL)')
  }
  function buildCapacityOrderBatch(order) {
    if (readerClosed || capacityOrder !== order || order.cancelled) return
    try {
      if (!order.temporary) setupCapacityOrder(order, true)
      if (dataVersion() !== order.version) throw Error('文件记录已变化。')
      const boundary = db.prepare('SELECT name FROM main.files WHERE folder=? AND name>? ORDER BY name LIMIT 1 OFFSET ?').get(order.folder, order.lastName || '', CAPACITY_ORDER_BATCH - 1)
      const added = boundary
        ? db.prepare('INSERT INTO temp.capacity_order SELECT -bytes,name,id FROM main.files WHERE folder=? AND name>? AND name<=?').run(order.folder, order.lastName || '', boundary.name).changes
        : db.prepare('INSERT INTO temp.capacity_order SELECT -bytes,name,id FROM main.files WHERE folder=? AND name>?').run(order.folder, order.lastName || '').changes
      if (boundary && added !== CAPACITY_ORDER_BATCH) throw Error('文件记录已变化。')
      order.inserted += added
      if (!boundary) {
        if (order.inserted !== order.total || dataVersion() !== order.version) throw Error('文件记录已变化。')
        order.indexed = true; order.building = false; return
      }
      order.lastName = boundary.name
      setImmediate(() => buildCapacityOrderBatch(order))
    } catch {
      try { clearCapacityOrder(order) } catch {}
      order.failed = true
    }
  }
  function capacityDirectoryFiles(target, offset = 0, limit = 30) {
    if (!inside(target, state.root)) throw Error('位置超出本次扫描范围。')
    const current = folder(target)
    if (!current) throw Object.assign(Error('扫描中没有找到这个目录。'), { code: 'ENOENT' })
    const start = Number.isSafeInteger(offset) && offset >= 0 ? offset : 0
    const size = Number.isSafeInteger(limit) ? Math.max(1, Math.min(100, limit)) : 30
    const version = dataVersion()
    if (!capacityOrder || capacityOrder.folder !== current.id || capacityOrder.version !== version) {
      if (capacityOrder?.indexed || capacityOrder?.building) clearCapacityOrder(capacityOrder)
      capacityOrder = { folder: current.id, version, total: db.prepare('SELECT count(*) AS n FROM files WHERE folder=?').get(current.id).n, requests: 0, indexed: false }
    }
    const pagination = capacityOrder, total = pagination.total
    const started = performance.now()
    // Slower or exceptionally large folders build in batches so page requests can continue.
    const requestIndex = !pagination.indexed && !pagination.building && !pagination.failed && pagination.requests && start > 0 && total >= 1000
    if (requestIndex && (pagination.slowFirstPage || total > 1000000)) {
      pagination.building = true; pagination.inserted = 0; pagination.lastName = ''
      setImmediate(() => buildCapacityOrderBatch(pagination))
    } else if (requestIndex) {
      try {
        setupCapacityOrder(pagination, false)
        db.prepare('INSERT INTO temp.capacity_order SELECT id,-bytes,name FROM main.files WHERE folder=?').run(current.id)
        db.exec('CREATE INDEX temp.capacity_order_sort ON capacity_order(sortBytes,name,id)')
        pagination.indexed = true
      } catch {
        clearCapacityOrder(pagination); pagination.failed = true
      }
    }
    let rows
    if (pagination.indexed) {
      const next = pagination.cursor && start === pagination.cursor.offset + pagination.cursor.length
      const boundary = next ? 'WHERE (o.sortBytes,o.name,o.id)>(?,?,?)' : ''
      const take = Math.min(size, Math.max(0, total - start)), reverse = !next && start > total / 2 && take > 0
      const skip = next ? 0 : reverse ? total - start - take : start
      const order = reverse ? 'o.sortBytes DESC,o.name DESC,o.id DESC' : 'o.sortBytes,o.name,o.id'
      rows = take ? db.prepare(`SELECT f.id,f.name,f.bytes,f.links,CAST(f.mtime AS TEXT) AS mtime FROM temp.capacity_order o CROSS JOIN main.files f ON f.id=o.id ${boundary} ORDER BY ${order} LIMIT ? OFFSET ?`)
        .all(...(next ? [-pagination.cursor.bytes, pagination.cursor.name, pagination.cursor.id] : []), take, skip) : []
      if (reverse) rows.reverse()
    } else {
      rows = db.prepare('SELECT id,name,bytes,links,CAST(mtime AS TEXT) AS mtime FROM files WHERE folder=? ORDER BY bytes DESC,name,id LIMIT ? OFFSET ?').all(current.id, size, start)
    }
    if (!pagination.requests) pagination.slowFirstPage = performance.now() - started > 120
    pagination.requests++
    pagination.cursor = rows.length ? { offset: start, length: rows.length, id: rows.at(-1).id, name: rows.at(-1).name, bytes: rows.at(-1).bytes } : null
    return { total, items: rows.map(row => ({ name: row.name, path: path.join(current.path, row.name), kind: 'file', bytes: Number(row.bytes),
      files: 1, directories: 0, unreadable: 0, linksSkipped: 0, duplicateLinks: 0, mtimeMs: milliseconds(row.mtime),
      sharedContent: row.links > 1, children: [], hasChildren: false })) }
  }
  function measure(target = state.root) {
    const exactFile = file(target)
    if (exactFile) return { bytes: exactFile.bytes, fileCount: 1, folderCount: 0, partial: false }
    const range = scope(target)
    const row = db.prepare(`SELECT sum(bytes) AS bytes,sum(files) AS files FROM (SELECT max(f.bytes) AS bytes,count(*) AS files FROM files f JOIN folders d ON d.id=f.folder WHERE ${range.sql} GROUP BY f.dev,f.ino,CASE WHEN f.links>1 AND f.ino!=zeroblob(8) AND f.ino!='0' THEN 0 ELSE f.id END)`).get(...range.args)
    const folders = db.prepare(`SELECT count(*) AS n FROM folders d WHERE ${range.sql}`).get(...range.args).n
    const unreadable = db.prepare('SELECT count(*) AS n FROM issues WHERE path=? OR substr(path,1,?)=?').get(range.target, range.target.replace(/[\\/]$/, '').length + 1, range.target.replace(/[\\/]$/, '') + path.sep).n
    return { bytes: Number(row.bytes || 0), fileCount: Number(row.files || 0), folderCount: Math.max(0, folders - 1), unreadableCount: unreadable, partial: unreadable > 0 }
  }
  function stat(target) {
    const row = file(target)
    const current = row ? null : folder(target)
    if (!row && !current) throw Object.assign(Error('记录中没有这个位置。'), { code: 'ENOENT' })
    const times = row ? null : db.prepare('SELECT CAST(mtime AS TEXT) AS mtime,CAST(ctime AS TEXT) AS ctime,CAST(birth AS TEXT) AS birth FROM folders WHERE id=?').get(current.id)
    const value = row || { mtimeNs: times.mtime, ctimeNs: times.ctime, birthtimeNs: times.birth, bytes: 0, links: 1, fileIdentity: { dev: current.dev, ino: identityText(current.ino) } }
    return { size: BigInt(value.bytes), mtimeNs: BigInt(value.mtimeNs || 0), ctimeNs: BigInt(value.ctimeNs || 0), birthtimeNs: BigInt(value.birthtimeNs || 0),
      mtimeMs: milliseconds(value.mtimeNs || 0), ctimeMs: milliseconds(value.ctimeNs || 0), birthtimeMs: milliseconds(value.birthtimeNs || 0),
      dev: BigInt(value.fileIdentity.dev || 0), ino: BigInt(value.fileIdentity.ino || 0), nlink: BigInt(value.links),
      isFile: () => Boolean(row), isDirectory: () => !row, isSymbolicLink: () => false }
  }
  function directoryFlags(targets) {
    if (!Array.isArray(targets) || targets.length > 256) throw Error('位置数量无效。')
    db.exec('BEGIN')
    try {
      const flags = targets.map(target => {
        try { return stat(target).isDirectory() } catch (error) { if (error.code === 'ENOENT') return false; throw error }
      })
      db.exec('COMMIT')
      return flags
    } catch (error) { db.exec('ROLLBACK'); throw error }
  }
  return { state, files, monitorFiles, monitorFolderEntries, file, fileById, filesByIds, pathsByIds, folderByIdentity, filesByIdentity, capacityFolders, capacityFiles, capacityFileDetails, capacityBounds, capacityNextBound, capacityInvalidRow, capacitySingleLinkRange, capacityMultiLinkRange, capacityRootFilesRange, capacityLargestFiles, references, referenceSelection: selection, referenceScope: scope, searchFiles, searchEmptyQueryMinBytes, searchByFtsIds, page, nextPage, previousPage,
    dataVersion,
    children, capacityDirectoryFiles, measure, stat, directoryFlags, issues: () => db.prepare('SELECT path,code FROM issues ORDER BY path').all(), close: () => { readerClosed = true; if (capacityOrder) capacityOrder.cancelled = true; db.close() } }
}

module.exports = { indexWriter, indexReader, openIndex, inside, key, stamp, milliseconds }
