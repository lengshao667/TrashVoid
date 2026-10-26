const fs = require('node:fs')
const path = require('node:path')
const { DatabaseSync } = require('node:sqlite')
const key = value => process.platform === 'win32' ? path.resolve(value).toLowerCase() : path.resolve(value)
const inside = (target, root) => key(target) === key(root) || key(target).startsWith(key(root).replace(/[\\/]$/, '') + path.sep)
const ns = (stat, field) => stat[field + 'Ns'] != null ? BigInt(stat[field + 'Ns']) : BigInt(Math.round(Number(stat[field + 'Ms']) * 1e6))
const timeBinding = value => value >= -9223372036854775808n && value <= 9223372036854775807n ? value : String(value)
const identityBinding = value => {
  const number = BigInt(value)
  if (number < 0n || number > 18446744073709551615n) return String(value)
  const buffer = Buffer.alloc(8); buffer.writeBigUInt64LE(number); return buffer
}
const identityText = value => value instanceof Uint8Array && value.length === 8 ? String(Buffer.from(value).readBigUInt64LE()) : String(value ?? 0)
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
      db.exec(`PRAGMA journal_mode=DELETE; PRAGMA temp_store=FILE; PRAGMA cache_size=-65536;
        CREATE TABLE meta(key TEXT PRIMARY KEY,value TEXT NOT NULL);
        CREATE TABLE folders(id INTEGER PRIMARY KEY AUTOINCREMENT,path TEXT NOT NULL UNIQUE,k TEXT NOT NULL,parent INTEGER,mtime BLOB,ctime BLOB,birth BLOB,dev TEXT,ino TEXT);
        CREATE TABLE files(id INTEGER PRIMARY KEY AUTOINCREMENT,folder INTEGER NOT NULL,name TEXT NOT NULL,bytes INTEGER NOT NULL,mtime BLOB NOT NULL,ctime BLOB NOT NULL,birth BLOB NOT NULL,dev TEXT NOT NULL,ino TEXT NOT NULL,links INTEGER NOT NULL);
        CREATE UNIQUE INDEX file_path ON files(folder,name);
        CREATE TABLE issues(path TEXT PRIMARY KEY,code TEXT NOT NULL);
        PRAGMA user_version=1;`)
      db.prepare('INSERT INTO meta VALUES(?,?)').run('kind', 'TV-unified-index-v1')
    } else if (db.prepare("SELECT value FROM meta WHERE key='kind'").get()?.value !== 'TV-unified-index-v1' || db.prepare('PRAGMA user_version').get().user_version !== 1) throw Error('扫描记录格式无法识别，原文件已保留。')
    return db
  } catch (error) { db.close(); throw error }
}

function indexWriter(filename, { append = false } = {}) {
  const db = openIndex(filename, append ? { readOnly: false } : { create: true })
  const addFolder = db.prepare('INSERT OR IGNORE INTO folders(path,k,parent,mtime,ctime,birth,dev,ino) VALUES(?,?,?,?,?,?,?,?)')
  const folderId = db.prepare('SELECT id FROM folders WHERE path=?')
  const updateFolder = db.prepare('UPDATE folders SET mtime=?,ctime=?,birth=?,dev=?,ino=? WHERE id=?')
  const insertFiles = 'INSERT OR REPLACE INTO files(folder,name,bytes,mtime,ctime,birth,dev,ino,links) VALUES'
  const addFile = db.prepare(insertFiles + '(?,?,?,?,?,?,?,?,?)')
  const batchSize = 50, pendingFiles = []
  const addFileBatch = append ? null : db.prepare(insertFiles + Array(batchSize).fill('(?,?,?,?,?,?,?,?,?)').join(','))
  let operations = 0, transaction = false, repairSeenFolder, repairIssue
  function flushFiles() {
    if (!pendingFiles.length) return
    if (pendingFiles.length === batchSize * 9) addFileBatch.run(...pendingFiles)
    else for (let offset = 0; offset < pendingFiles.length; offset += 9) addFile.run(...pendingFiles.slice(offset, offset + 9))
    pendingFiles.length = 0
  }
  function flush() { flushFiles(); if (transaction) { db.exec('COMMIT'); transaction = false }; operations = 0 }
  function begin() { if (!transaction) { db.exec('BEGIN'); transaction = true }; if (++operations > 10000) { flush(); db.exec('BEGIN'); transaction = true } }
  function directory(target, stat, parent = null) {
    begin()
    const resolved = path.resolve(target), normalized = process.platform === 'win32' ? resolved.toLowerCase() : resolved
    const values = stat ? [timeBinding(ns(stat, 'mtime')), timeBinding(ns(stat, 'ctime')), timeBinding(ns(stat, 'birthtime')), String(stat.dev), identityBinding(stat.ino)] : [null, null, null, null, null]
    const inserted = addFolder.run(resolved, normalized, parent, ...values).changes
    const id = folderId.get(resolved).id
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
    },
    issue(target, code) { begin(); const resolved = path.resolve(target); db.prepare('INSERT OR REPLACE INTO issues VALUES(?,?)').run(resolved, String(code)); if (repairIssue) repairIssue.run(resolved) },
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
      db.exec('CREATE INDEX IF NOT EXISTS folder_lookup ON folders(k); CREATE INDEX IF NOT EXISTS folder_parent ON folders(parent); CREATE INDEX IF NOT EXISTS folder_identity ON folders(ino); CREATE INDEX IF NOT EXISTS file_identity ON files(ino); CREATE INDEX IF NOT EXISTS file_size ON files(bytes DESC,id)')
      if (state.linksDerived) {
        // Records built from directory listings hold no link count. Every name in the
        // record was enumerated, so names sharing an identity are one hardlink group
        // and their number is the count readers compare against. Deleting re-reads the
        // live count, so an undercount can only hide a shared file from a list, never
        // let a shared file reach a delete path as if it were exclusive.
        db.exec(`CREATE TEMP TABLE dup_links AS SELECT dev,ino,count(*) AS total FROM files GROUP BY dev,ino HAVING count(*)>1;
          CREATE INDEX dup_links_key ON dup_links(dev,ino);`)
        // One transaction: a system volume has tens of thousands of hardlink groups and
        // an autocommitted statement each costs a journal flush per group.
        const update = db.prepare('UPDATE files SET links=? WHERE dev=? AND ino=?')
        db.exec('BEGIN')
        try {
          for (const row of db.prepare('SELECT dev,ino,total FROM dup_links').iterate()) update.run(row.total, row.dev, row.ino)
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
    for (const row of db.prepare(`SELECT ${columns} FROM files f JOIN folders d ON d.id=f.folder WHERE ${where.sql} ORDER BY f.id`).iterate(...where.args)) yield publicFile(row)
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
    const row = db.prepare(`SELECT ${columns} FROM files f JOIN folders d ON d.id=f.folder WHERE f.id=?`).get(id)
    return row ? publicFile(row) : null
  }
  function folderByIdentity(id) {
    const rows = db.prepare('SELECT path,dev,ino FROM folders WHERE ino=? LIMIT 2').all(identityBinding(id))
    return rows.length === 1 ? { ...rows[0], ino: identityText(rows[0].ino) } : null
  }
  function filesByIdentity(id) {
    return db.prepare(`SELECT ${columns} FROM files f JOIN folders d ON d.id=f.folder WHERE f.ino=?`).all(identityBinding(id)).map(publicFile)
  }
  function *capacityFolders() { yield *db.prepare('SELECT id,parent,path,CAST(mtime AS TEXT) AS mtime FROM folders ORDER BY id').iterate() }
  function *capacityFiles() { yield *db.prepare('SELECT id,folder,name,bytes,links,CASE WHEN links>1 THEN dev END AS dev,CASE WHEN links>1 THEN ino END AS ino FROM files ORDER BY id').iterate() }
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
  function page(target = state.root, options = {}) {
    const where = selection(target, options)
    const offset = Math.max(0, Number.isSafeInteger(options.offset) ? options.offset : 0)
    const limit = Math.max(1, Math.min(200, Number.isSafeInteger(options.limit) ? options.limit : 50))
    const total = db.prepare(`SELECT count(*) AS n FROM files f JOIN folders d ON d.id=f.folder WHERE ${where.sql}`).get(...where.args).n
    const items = db.prepare(`SELECT ${columns} FROM files f JOIN folders d ON d.id=f.folder WHERE ${where.sql} ORDER BY f.bytes DESC,f.id LIMIT ? OFFSET ?`).all(...where.args, limit, offset).map(publicFile)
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
  function measure(target = state.root) {
    const exactFile = file(target)
    if (exactFile) return { bytes: exactFile.bytes, fileCount: 1, folderCount: 0, partial: false }
    const range = scope(target)
    const row = db.prepare(`SELECT sum(bytes) AS bytes,count(*) AS files FROM (SELECT max(f.bytes) AS bytes FROM files f JOIN folders d ON d.id=f.folder WHERE ${range.sql} GROUP BY CASE WHEN f.links>1 AND f.ino!=zeroblob(8) THEN f.dev||':'||hex(f.ino) ELSE 'path:'||f.id END)`).get(...range.args)
    const folders = db.prepare(`SELECT count(*) AS n FROM folders d WHERE ${range.sql}`).get(...range.args).n
    const unreadable = db.prepare('SELECT count(*) AS n FROM issues WHERE path=? OR substr(path,1,?)=?').get(range.target, range.target.replace(/[\\/]$/, '').length + 1, range.target.replace(/[\\/]$/, '') + path.sep).n
    return { bytes: Number(row.bytes || 0), fileCount: Number(row.files), folderCount: Math.max(0, folders - 1), unreadableCount: unreadable, partial: unreadable > 0 }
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
  return { state, files, file, fileById, folderByIdentity, filesByIdentity, capacityFolders, capacityFiles, capacityFileDetails, references, page, children, measure, stat, issues: () => db.prepare('SELECT path,code FROM issues ORDER BY path').all(), close: () => db.close() }
}

module.exports = { indexWriter, indexReader, openIndex, inside, key, stamp, milliseconds }
