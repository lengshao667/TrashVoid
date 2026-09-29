const { execFile } = require('node:child_process')
const { randomUUID } = require('node:crypto')
const fsp = require('node:fs/promises')
const path = require('node:path')

const TASK_NAME = 'TrashVoid Safe Cleanup'
const HISTORY_FILENAME = 'schedule-history.json'
const FREQUENCIES = new Set(['每天', '每周', '每月'])
const execFileAsync = (...args) => new Promise((resolve, reject) => execFile(...args, (error, stdout, stderr) => error ? reject(Object.assign(error, { stdout, stderr })) : resolve(stdout)))
const queues = new Map()
function serial(key, action) {
  const next = (queues.get(key) || Promise.resolve()).catch(() => {}).then(action)
  queues.set(key, next)
  return next.finally(() => { if (queues.get(key) === next) queues.delete(key) })
}
function normalizeConfig(config) {
  return {
    enabled: config?.enabled === true,
    frequency: FREQUENCIES.has(config?.frequency) ? config.frequency : '每周',
    drive: /^([A-Za-z]):?$/.test(String(config?.drive)) ? String(config.drive).slice(0, 1).toUpperCase() + ':' : 'C:'
  }
}
async function readJson(filename, fallback) {
  try { return JSON.parse(await fsp.readFile(filename, 'utf8')) }
  catch (error) { if (error.code === 'ENOENT') return fallback; throw error }
}
async function atomicJson(filename, value) {
  await fsp.mkdir(path.dirname(filename), { recursive: true })
  const temporary = filename + '.' + randomUUID() + '.tmp'
  const handle = await fsp.open(temporary, 'wx')
  try {
    await handle.writeFile(JSON.stringify(value, null, 2) + '\n', 'utf8')
    await handle.sync()
  } finally { await handle.close() }
  try { await fsp.rename(temporary, filename) }
  finally { await fsp.unlink(temporary).catch(() => {}) }
}
async function readConfig(userDataPath) {
  const config = await readJson(path.join(userDataPath, 'schedule.json'), {})
  if (!config || typeof config !== 'object' || Array.isArray(config)) throw new Error('定期清理配置损坏，已停止自动清理。')
  return { ...normalizeConfig(config), revision: config.revision }
}

async function inspectTask() {
  // Only a missing task is absence; access/service failures must remain visible.
  const script = "$ErrorActionPreference='Stop'; try { $s=New-Object -ComObject 'Schedule.Service'; $s.Connect(); $t=$s.GetFolder('\\').GetTask('" + TASK_NAME + "'); @{registered=$true;taskEnabled=[bool]$t.Enabled}|ConvertTo-Json -Compress } catch { $e=$_.Exception; while($e.InnerException){$e=$e.InnerException}; if($e.HResult -in @(-2147024894,-2147024893)){ @{registered=$false;taskEnabled=$false}|ConvertTo-Json -Compress } else { [Console]::Error.WriteLine($e.Message); exit 1 } }"
  const systemRoot = process.env.SystemRoot || 'C:\\Windows'
  const output = await execFileAsync(path.join(systemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe'), ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', script], {
    windowsHide: true, timeout: 15000,
    env: { ...process.env, PSModulePath: path.join(systemRoot, 'System32/WindowsPowerShell/v1.0/Modules') }
  })
  const state = JSON.parse(output.trim())
  if (typeof state.registered !== 'boolean' || typeof state.taskEnabled !== 'boolean') throw new Error('无法核实系统计划任务状态。')
  return state
}
async function getScheduleStatus(userDataPath, { inspect = inspectTask } = {}) {
  const config = await readConfig(userDataPath)
  try { return { ...config, ...await inspect() } }
  catch (error) { return { ...config, registered: null, taskEnabled: null, statusError: '无法核实系统计划任务：' + error.message } }
}
function buildScheduledCommand({ appPath, isPackaged, drive }) {
  return '"' + process.execPath + '"' + (isPackaged ? '' : ' "' + appPath + '"') + ' --scheduled-clean ' + drive
}
function saveSchedule({ userDataPath, appPath, isPackaged = false, config }, { inspect = inspectTask, exec = execFileAsync } = {}) {
  return serial(path.join(userDataPath, 'schedule.json'), async () => {
    const next = { ...normalizeConfig(config), revision: randomUUID() }
    const filename = path.join(userDataPath, 'schedule.json')
    // Close the execution gate before touching Windows. A failed task removal is safe but reported.
    await atomicJson(filename, { ...next, enabled: false })
    if (next.enabled) {
      const frequency = { 每天: 'DAILY', 每周: 'WEEKLY', 每月: 'MONTHLY' }[next.frequency]
      await exec('schtasks.exe', ['/Create', '/TN', TASK_NAME, '/SC', frequency, '/TR', buildScheduledCommand({ appPath, isPackaged, drive: next.drive }), '/F'], { windowsHide: true, timeout: 15000 })
      const state = await inspect()
      if (!state.registered || !state.taskEnabled) throw new Error('系统计划任务未成功启用，自动清理保持关闭。')
      await atomicJson(filename, next)
      return { ...next, ...state }
    }
    try {
      if ((await inspect()).registered) {
        await exec('schtasks.exe', ['/Delete', '/TN', TASK_NAME, '/F'], { windowsHide: true, timeout: 15000 })
      }
      const state = await inspect()
      if (state.registered) throw new Error('系统计划任务仍然存在。')
      return { ...next, ...state }
    } catch (error) {
      throw new Error('已停止自动清理，但系统计划任务未能移除或核实：' + error.message)
    }
  })
}

const nonnegative = value => Number.isFinite(Number(value)) ? Math.max(0, Number(value)) : 0
async function readHistory(userDataPath) {
  const saved = await readJson(path.join(userDataPath, HISTORY_FILENAME), [])
  if (Array.isArray(saved)) return {
    version: 2, runs: saved.slice(0, 100), historyComplete: saved.length < 100,
    totalCount: saved.reduce((sum, run) => sum + nonnegative(run.count), 0),
    totalBytes: saved.reduce((sum, run) => sum + nonnegative(run.bytes), 0)
  }
  if (saved?.version !== 2 || !Array.isArray(saved.runs) || !Number.isFinite(saved.totalCount) || !Number.isFinite(saved.totalBytes) || saved.totalCount < 0 || saved.totalBytes < 0) {
    throw new Error('清理日记损坏，已保留原文件，请勿将当前累计值当作零。')
  }
  return saved
}
function recordScheduleRun(userDataPath, entry) {
  return serial(path.join(userDataPath, HISTORY_FILENAME), async () => {
    const history = await readHistory(userDataPath)
    const run = {
      completedAt: new Date().toISOString(), drive: String(entry?.drive || 'C:'), status: String(entry?.status || 'done'),
      count: nonnegative(entry?.count), bytes: nonnegative(entry?.bytes), failed: nonnegative(entry?.failed),
      error: entry?.error ? String(entry.error).slice(0, 240) : ''
    }
    history.runs = [run, ...history.runs].slice(0, 100)
    history.totalCount += run.count
    history.totalBytes += run.bytes
    await atomicJson(path.join(userDataPath, HISTORY_FILENAME), history)
    return history.runs
  })
}
async function getScheduleHistory(userDataPath) { return readHistory(userDataPath) }

module.exports = { readConfig, getScheduleStatus, saveSchedule, normalizeConfig, buildScheduledCommand, recordScheduleRun, getScheduleHistory, TASK_NAME }
