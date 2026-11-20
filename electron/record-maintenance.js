const fs = require('node:fs/promises')
const path = require('node:path')
const { createHash, randomUUID } = require('node:crypto')
const { DatabaseSync } = require('node:sqlite')
const { identity } = require('./scan-record-ownership')
const DAY = 86400000
const RETENTION_DAYS = 30
const normalized = value => path.resolve(value).toLowerCase()

async function plainPath(target) {
  for (let cursor = path.resolve(target); ; cursor = path.dirname(cursor)) {
    const stat = await fs.lstat(cursor)
    if (stat.isSymbolicLink()) throw Error('记录路径包含链接，已保留。')
    if (path.dirname(cursor) === cursor) return
  }
}
async function touchRecord(filename) {
  await plainPath(path.dirname(filename))
  const existing = await fs.lstat(filename).catch(error => { if (error.code !== 'ENOENT') throw error })
  if (existing && (!existing.isFile() || existing.isSymbolicLink())) throw Error('记录使用标记无效。')
  const temporary = filename + '.' + randomUUID() + '.tmp'
  try {
    await fs.writeFile(temporary, JSON.stringify({ kind: 'TV-record-usage-v1', at: Date.now() }), { flag: 'wx', mode: 0o600 })
    await fs.rename(temporary, filename)
  } finally { await fs.unlink(temporary).catch(error => { if (error.code !== 'ENOENT') throw error }) }
}
async function usedAt(filename, fallback) {
  try {
    const value = JSON.parse(await fs.readFile(filename, 'utf8'))
    if (value.kind !== 'TV-record-usage-v1' || !Number.isFinite(value.at)) throw Error('记录使用标记无法确认。')
    return Math.max(fallback, value.at)
  } catch (error) { if (error.code === 'ENOENT') return fallback; throw error }
}
async function inventory(target) {
  await plainPath(target)
  const stat = await fs.lstat(target, { bigint: true })
  const files = []
  if (stat.isDirectory()) {
    for (const entry of await fs.readdir(target)) {
      const child = await fs.lstat(path.join(target, entry), { bigint: true })
      if (!child.isFile() || child.isSymbolicLink()) throw Error('含有未知目录或链接，已保留。')
      files.push({ name: entry, stamp: identity(child), bytes: Number(child.size), mtime: Number(child.mtimeMs) })
    }
  } else if (stat.isFile()) files.push({ name: path.basename(target), stamp: identity(stat), bytes: Number(stat.size), mtime: Number(stat.mtimeMs) })
  else throw Error('不是普通记录，已保留。')
  return { stamp: identity(stat), files: files.sort((a, b) => a.name.localeCompare(b.name)), bytes: files.reduce((n, file) => n + file.bytes, 0) }
}
function indexDatabaseOwned(filename) {
  let db
  try {
    db = new DatabaseSync(filename, { readOnly: true, timeout: 500 })
    return ['TV-unified-index-v1', 'TV-unified-analysis-v1'].includes(db.prepare("SELECT value FROM meta WHERE key='kind'").get()?.value)
  } finally { db?.close() }
}
async function indexRecord(target, legacy, now) {
  const snapshot = await inventory(target)
  const owner = JSON.parse(await fs.readFile(path.join(target, 'owner.json'), 'utf8'))
  if (owner.kind !== 'TV-unified-index-directory-v1') throw Error('无法确认扫描记录归属。')
  const known = /^(?:owner\.json|usage\.json|volume-[a-f0-9]{24}\.json|(?:snapshot|analysis)-[a-f0-9-]{36}\.sqlite(?:\.pending\.json|-journal|-wal|-shm)?)$/
  if (snapshot.files.some(file => !known.test(file.name))) throw Error('目录中含有未知文件，已保留。')
  for (const file of snapshot.files.filter(file => file.name.endsWith('.sqlite'))) {
    if (!indexDatabaseOwned(path.join(target, file.name))) throw Error('数据库归属无法确认。')
    if (require('./scan-record-ownership').recordOwnership(path.join(target, file.name)) === false) throw Error('扫描记录身份已变化，已保留。')
  }
  for (const file of snapshot.files.filter(file => /^volume-.*\.json$/.test(file.name))) {
    const reference = JSON.parse(await fs.readFile(path.join(target, file.name), 'utf8'))
    if (reference.kind !== 'TV-unified-index-reference-v1') throw Error('扫描引用记录无法确认。')
  }
  const at = await usedAt(path.join(target, 'usage.json'), Math.max(0, ...snapshot.files.map(file => file.mtime)))
  return { target, category: legacy ? '旧全盘索引' : '范围扫描缓存', snapshot, bytes: snapshot.bytes,
    expired: legacy || now - at >= RETENTION_DAYS * DAY }
}
async function monitorRecord(target, now) {
  const snapshot = await inventory(target)
  let db
  try {
    db = require('./disk-monitor-store').openMonitorDatabase(target, { readOnly: true })
    const state = require('./disk-monitor-store').stateOf(db)
    if (!state) throw Error('磁盘监管记录不完整。')
    const drive = path.parse(state.root).root.slice(0, 2).toUpperCase()
    const scope = createHash('sha256').update(path.resolve(state.root).toLowerCase()).digest('hex').slice(0, 24)
    const names = [drive[0] + '.sqlite', drive[0] + '-scope-' + scope + '.sqlite']
    if (!names.includes(path.basename(target))) throw Error('磁盘监管记录与路径不匹配。')
    db.close(); db = null
    const siblings = []
    for (const suffix of ['-wal', '-shm', '.usage.json']) {
      const file = target + suffix
      try { siblings.push({ target: file, snapshot: await inventory(file) }) }
      catch (error) { if (error.code !== 'ENOENT') throw error }
    }
    const at = await usedAt(target + '.usage.json', Math.max(Number(state.at) || 0, ...snapshot.files.map(file => file.mtime)))
    return { target, category: '闲置磁盘监管范围', drive, at, snapshot, siblings,
      bytes: snapshot.bytes + siblings.reduce((sum, file) => sum + file.snapshot.bytes, 0), expired: now - at >= RETENTION_DAYS * DAY }
  } finally { db?.close() }
}

async function inspectRecords(directory, { protectedPaths = [], now = Date.now() } = {}) {
  const records = [], warnings = []
  const protectedSet = new Set(protectedPaths.map(normalized))
  const add = async task => { try { records.push(await task()) } catch (error) { if (error.code !== 'ENOENT') warnings.push(error.message) } }
  await add(() => indexRecord(path.join(directory, 'scan-records'), true, now))
  const scoped = path.join(directory, 'scoped-records')
  try {
    await plainPath(scoped)
    for (const name of await fs.readdir(scoped)) if (/^task-[a-f0-9]{24}$/.test(name)) await add(() => indexRecord(path.join(scoped, name), false, now))
  } catch (error) { if (error.code !== 'ENOENT') warnings.push(error.message) }
  const monitor = path.join(directory, 'disk-monitor')
  try {
    await plainPath(monitor)
    for (const name of await fs.readdir(monitor)) if (/^[A-Z](?:-scope-[a-f0-9]{24})?\.sqlite$/.test(name)) await add(() => monitorRecord(path.join(monitor, name), now))
  } catch (error) { if (error.code !== 'ENOENT') warnings.push(error.message) }
  // Keep the most recently used baseline per drive, even after a long absence.
  const latest = new Map()
  for (const record of records.filter(record => record.drive)) if (!latest.has(record.drive) || latest.get(record.drive).at < record.at) latest.set(record.drive, record)
  for (const record of records) record.eligible = record.expired && !protectedSet.has(normalized(record.target)) && latest.get(record.drive) !== record
  for (const [name, category] of [['quick-audit.json', '日常审查清单'], ['schedule-history.json', '审查与清理历史'],
    ['uninstall-history', '卸载与恢复记录'], ['uninstall-recovery', '卸载与恢复记录'], ['explanation-feedback.json', '识别反馈'],
    ['cleanup-exclusions.json', '忽略项与个人设置'], ['ai-settings.json', '忽略项与个人设置'], ['scan-settings.json', '忽略项与个人设置'],
    ['schedule.json', '忽略项与个人设置'], ['space-alert.json', '忽略项与个人设置']]) {
    await add(async () => { const target = path.join(directory, name), snapshot = await inventory(target); return { target, category, snapshot, bytes: snapshot.bytes, eligible: false, expired: false } })
  }
  return { records, warnings, retentionDays: RETENTION_DAYS }
}
async function maintainRecords(directory, { protectedPaths, recycle, busy = () => false, now = Date.now() } = {}) {
  if (busy()) throw Error('请先等待当前检查结束，再整理记录。')
  const plan = await inspectRecords(directory, { protectedPaths, now })
  const result = { recycledBytes: 0, recycledCount: 0, warnings: [...plan.warnings] }
  for (const record of plan.records.filter(record => record.eligible)) {
    if (busy()) break
    try {
      if (JSON.stringify(await inventory(record.target)) !== JSON.stringify(record.snapshot)) throw Error('记录已变化，已保留。')
      for (const sibling of record.siblings || []) if (JSON.stringify(await inventory(sibling.target)) !== JSON.stringify(sibling.snapshot)) throw Error('记录附件已变化，已保留。')
      await recycle(record.target)
      result.recycledBytes += record.snapshot.bytes; result.recycledCount++
      for (const sibling of record.siblings || []) { await recycle(sibling.target); result.recycledBytes += sibling.snapshot.bytes }
    } catch (error) { result.warnings.push(`${record.category}：${error.message}`) }
  }
  return result
}
module.exports = { inspectRecords, maintainRecords, touchRecord, RETENTION_DAYS }
