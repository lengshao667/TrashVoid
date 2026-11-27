const fs = require('node:fs/promises')
const { createReadStream } = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const { createHash, randomUUID } = require('node:crypto')
const { execFile } = require('node:child_process')
const { promisify } = require('node:util')
const { plainPath, writeState, receiptPath } = require('./delivery-state.cjs')
const execute = promisify(execFile)
const KIND = 'TV-temp-artifact-v1'
const registry = root => path.join(root, '.trashvoid-delivery', 'temp-artifacts')
const recordPath = (root, id) => path.join(registry(root), id + '.json')
const identity = stat => `${stat.dev}:${stat.ino}:${stat.birthtimeNs}`
const alive = pid => { try { process.kill(pid, 0); return true } catch (error) { return error.code !== 'ESRCH' } }

async function digest(filename) {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(filename)) hash.update(chunk)
  return hash.digest('hex')
}
async function manifest(directory) {
  const entries = []
  await plainPath(directory)
  async function visit(relative = '') {
    const filename = path.join(directory, relative), before = await fs.lstat(filename, { bigint: true })
    if (before.isSymbolicLink() || (!before.isDirectory() && !before.isFile()) || (before.isFile() && before.nlink !== 1n)) throw Error('临时产物包含链接或未知类型，已保留。')
    const row = { path: relative, identity: identity(before), directory: before.isDirectory() }
    if (row.directory) {
      entries.push(row)
      for (const name of (await fs.readdir(filename)).sort()) await visit(path.join(relative, name))
    } else {
      row.bytes = Number(before.size); row.sha256 = await digest(filename)
      const after = await fs.lstat(filename, { bigint: true })
      if (identity(before) !== identity(after) || before.size !== after.size || before.mtimeNs !== after.mtimeNs) throw Error('临时产物仍在变化，已保留。')
      entries.push(row)
    }
  }
  await visit()
  return entries
}
async function readRecords(root) {
  await plainPath(registry(root))
  let names
  try { names = await fs.readdir(registry(root)) } catch (error) { if (error.code === 'ENOENT') return []; throw error }
  const records = []
  for (const name of names) {
    if (!/^[0-9a-f-]{36}\.json$/.test(name)) continue
    const file = path.join(registry(root), name)
    await plainPath(file)
    const record = JSON.parse(await fs.readFile(file, 'utf8'))
    if (record.kind !== KIND || name !== record.id + '.json' || record.workspace !== path.resolve(root) ||
        !path.isAbsolute(record.parent || '') || record.output !== path.join(record.parent, 'trashvoid-release-check-' + record.id) ||
        !Number.isSafeInteger(record.ownerPid) || record.ownerPid <= 0) throw Error('临时产物归属记录不完整，已停止回收。')
    records.push(record)
  }
  return records
}
async function createArtifact(root) {
  const id = randomUUID(), parent = path.resolve(os.tmpdir()), output = path.join(parent, 'trashvoid-release-check-' + id)
  await plainPath(parent)
  await fs.mkdir(output)
  const record = { kind: KIND, id, workspace: path.resolve(root), parent, output, ownerPid: process.pid,
    createdAt: new Date().toISOString(), identity: identity(await fs.lstat(output, { bigint: true })), status: 'active' }
  await writeState(recordPath(root, id), record, KIND)
  const scratch = path.join(output, 'scratch')
  await fs.mkdir(scratch)
  return { output, env: { ...process.env, TEMP: scratch, TMP: scratch, TMPDIR: scratch },
    async seal(passed) {
      // Never adopt old prefix-matching directories: only this newly created run is registered.
      if (identity(await fs.lstat(output, { bigint: true })) !== record.identity) throw Error('临时目录已被替换，未标记为可回收。')
      const entries = await manifest(output)
      await writeState(recordPath(root, id), { ...record, status: passed ? 'passed' : 'failed', completedAt: new Date().toISOString(), entries }, KIND)
    } }
}
async function protectedReports(root) {
  const reports = new Set()
  try {
    const filename = receiptPath(root)
    await plainPath(filename)
    const value = JSON.parse(await fs.readFile(filename, 'utf8'))
    if (value.kind !== 'TV-verified-delivery-v1' || !path.isAbsolute(value.report || '')) throw Error('当前交付记录未知，已停止回收。')
    reports.add(path.dirname(value.report))
  } catch (error) { if (error.code !== 'ENOENT') throw error }
  const filename = path.join(registry(root), 'retained-reports.json')
  try {
    await plainPath(filename)
    const value = JSON.parse(await fs.readFile(filename, 'utf8'))
    if (value.kind !== 'TV-retained-reports-v1' || !Array.isArray(value.reports) || value.reports.some(p => !path.isAbsolute(p))) throw Error('保留记录未知，已停止回收。')
    for (const report of value.reports) reports.add(path.dirname(report))
  } catch (error) { if (error.code !== 'ENOENT') throw error }
  return reports
}
async function retainReport(root, report) {
  const reports = await protectedReports(root)
  const filename = path.join(registry(root), 'retained-reports.json')
  await writeState(filename, { kind: 'TV-retained-reports-v1', reports: [report, ...[...reports].filter(p => p !== path.dirname(report)).map(p => path.join(p, 'report.json'))].slice(0, 2) }, 'TV-retained-reports-v1')
}
async function planRetirement(root, { select = () => true } = {}) {
  const records = await readRecords(root), protectedPaths = await protectedReports(root)
  const completed = records.filter(r => r.completedAt && r.entries && ['passed', 'failed'].includes(r.status))
    .sort((a, b) => b.completedAt.localeCompare(a.completedAt) || b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id))
  const keep = new Set([...completed.filter(r => r.status === 'passed').slice(0, 2), ...completed.filter(r => r.status === 'failed').slice(0, 1)].map(r => r.id))
  const plan = []
  for (const record of records) {
    let reason = record.status === 'recycled' ? 'recycled' : !record.completedAt || !record.entries ? 'unfinished' : alive(record.ownerPid) ? 'owner-running' :
      protectedPaths.has(record.output) ? 'referenced' : keep.has(record.id) ? 'retained' : ''
    if (!reason && !await select(record)) reason = 'not-selected'
    if (!reason) {
      try {
        if (identity(await fs.lstat(record.output, { bigint: true })) !== record.identity || JSON.stringify(await manifest(record.output)) !== JSON.stringify(record.entries)) reason = 'changed-or-unknown-content'
      } catch (error) { reason = error.code === 'ENOENT' ? 'missing' : 'unreadable-or-linked' }
    }
    plan.push({ id: record.id, output: record.output, eligible: !reason, reason, bytes: (record.entries || []).reduce((sum, row) => sum + (row.bytes || 0), 0) })
  }
  return plan
}
async function recycleArtifact(record) {
  if (process.platform !== 'win32') throw Error('临时产物回收目前只支持 Windows，不执行永久删除。')
  // The helper rechecks every path/hash and obtains exclusive file handles before recycling.
  await execute(path.win32.join(process.env.SystemRoot || 'C:\\Windows', 'System32/WindowsPowerShell/v1.0/powershell.exe'),
    ['-NoLogo', '-NoProfile', '-NonInteractive', '-File', path.join(__dirname, 'recycle-temp-artifact.ps1'), '-Record', record], { windowsHide: true, timeout: 120000 })
}
async function retireArtifacts(root, { assertHeld, recycle = recycleArtifact, select = () => true, onRecycled } = {}) {
  if (typeof assertHeld !== 'function') throw Error('回收临时产物必须持有交付保护。')
  const results = []
  for (const item of await planRetirement(root, { select })) {
    if (!item.eligible) continue
    assertHeld()
    // Re-read references and the sealed manifest immediately before each operation.
    const record = (await readRecords(root)).find(row => row.id === item.id)
    if (!record || alive(record.ownerPid) || (await protectedReports(root)).has(record.output)) continue
    try {
      if (identity(await fs.lstat(record.output, { bigint: true })) !== record.identity || JSON.stringify(await manifest(record.output)) !== JSON.stringify(record.entries)) continue
    } catch { continue }
    assertHeld()
    if (!await select(record)) continue
    try {
      await recycle(recordPath(root, item.id))
    } catch (error) { results.push({ ...item, recycled: false, error: error.message }); continue }
    const result = { ...item, recycled: true }, { entries, ...compact } = record
    try { await writeState(recordPath(root, item.id), { ...compact, status: 'recycled', recycledAt: new Date().toISOString(), bytes: item.bytes }, KIND) }
    catch (error) { result.recordError = error.message }
    onRecycled?.(record)
    results.push(result)
  }
  return results
}
async function directoryBytes(directory) {
  let total = 0
  for (const entry of await fs.readdir(directory, { withFileTypes: true })) {
    if (entry.isSymbolicLink()) continue
    const filename = path.join(directory, entry.name), stat = await fs.lstat(filename, { bigint: true })
    if (stat.isDirectory()) total += await directoryBytes(filename)
    else if (stat.isFile()) total += Number(stat.size)
  }
  return total
}

// A verification copy is 600-800 MB and worthless once the run that made it is gone. Registered
// artifacts are retired through planRetirement; this sweeps only directories the registry never
// learned about, and never touches one that is still fresh.
async function sweepStaleWorkspaces(root, { maxAgeHours = Number(process.env.TV_TEMP_KEEP_HOURS || 12) } = {}) {
  const parent = path.resolve(os.tmpdir())
  let names
  try { names = await fs.readdir(parent) } catch { return { removed: [], bytes: 0 } }
  const registered = new Set((await readRecords(root)).map(record => record.output))
  const cutoff = Date.now() - maxAgeHours * 60 * 60 * 1000, removed = []
  let bytes = 0
  for (const name of names) {
    if (!/^trashvoid-release-check-[0-9a-f-]{36}$/.test(name)) continue
    const output = path.join(parent, name)
    if (registered.has(output)) continue
    let before
    try { before = await fs.lstat(output, { bigint: true }) } catch { continue }
    if (!before.isDirectory() || before.isSymbolicLink() || Number(before.mtimeMs) > cutoff) continue
    let size = 0
    try { size = await directoryBytes(output) } catch { size = 0 }
    try { await fs.rm(output, { recursive: true, force: true }) } catch { continue }
    removed.push(name); bytes += size
  }
  return { removed, bytes }
}

module.exports = { createArtifact, planRetirement, retireArtifacts, retainReport, manifest, sweepStaleWorkspaces }
