const { execFile } = require('node:child_process')
const { randomUUID } = require('node:crypto')
const fsp = require('node:fs/promises')
const path = require('node:path')

const TASK_NAME = 'TrashVoid Safe Cleanup'
const HISTORY_FILENAME = 'schedule-history.json'
const FREQUENCIES = new Set(['每30分钟', '每天', '每周', '每月'])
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
    frequency: FREQUENCIES.has(config?.frequency) ? config.frequency : '每30分钟',
    drive: /^([A-Za-z]):?$/.test(String(config?.drive)) ? String(config.drive).slice(0, 1).toUpperCase() + ':' : 'C:',
    // The command that was last registered, so a moved installation (or a task
    // left pointing at a development build) is repaired instead of silently failing.
    command: typeof config?.command === 'string' ? config.command : ''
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
  if (!config || typeof config !== 'object' || Array.isArray(config)) throw new Error('定期审查配置损坏，已停止自动审查。')
  return { ...normalizeConfig(config), mode: config.mode === 'audit' ? 'audit' : 'cleanup', revision: config.revision }
}

async function inspectTask() {
  // Only a missing task is absence; access/service failures must remain visible.
  const script = "$ErrorActionPreference='Stop'; try { $s=New-Object -ComObject 'Schedule.Service'; $s.Connect(); $t=$s.GetFolder('\\').GetTask('" + TASK_NAME + "'); @{registered=$true;taskEnabled=[bool]$t.Enabled;action=((@($t.Definition.Actions)|ForEach-Object{ ($_.Path + ' ' + $_.Arguments) })-join ';')}|ConvertTo-Json -Compress } catch { $e=$_.Exception; while($e.InnerException){$e=$e.InnerException}; if($e.HResult -in @(-2147024894,-2147024893)){ @{registered=$false;taskEnabled=$false}|ConvertTo-Json -Compress } else { [Console]::Error.WriteLine($e.Message); exit 1 } }"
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
// schtasks /Create leaves the default power conditions (no start on battery, stop
// when unplugged). A review that only reads the index should still run, otherwise
// laptops silently skip every scheduled pass.
function powerScript() {
  return "$ErrorActionPreference='Stop'; $s=New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -MultipleInstances IgnoreNew -ExecutionTimeLimit (New-TimeSpan -Minutes 40); Set-ScheduledTask -TaskName '" + TASK_NAME + "' -Settings $s | Out-Null"
}
function runPowerShell(command, exec) {
  const systemRoot = process.env.SystemRoot || 'C:\\Windows'
  return exec(path.join(systemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe'), ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', command], {
    windowsHide: true, timeout: 20000,
    env: { ...process.env, PSModulePath: path.join(systemRoot, 'System32/WindowsPowerShell/v1.0/Modules') }
  })
}
function buildScheduledCommand({ appPath, isPackaged, drive }) {
  return '"' + process.execPath + '"' + (isPackaged ? '' : ' "' + appPath + '"') + ' --scheduled-audit ' + drive
}
function schtasksPath() {
  return path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'schtasks.exe')
}
function saveSchedule({ userDataPath, appPath, isPackaged = false, config }, { inspect = inspectTask, exec = execFileAsync } = {}) {
  return serial(path.join(userDataPath, 'schedule.json'), async () => {
    const next = {
      ...normalizeConfig(config), mode: 'audit', revision: randomUUID(),
      command: buildScheduledCommand({ appPath, isPackaged, drive: normalizeConfig(config).drive })
    }
    const filename = path.join(userDataPath, 'schedule.json')
    // Close the execution gate before touching Windows. A failed task removal is safe but reported.
    await atomicJson(filename, { ...next, enabled: false })
    if (next.enabled) {
      const frequency = { 每天: 'DAILY', 每周: 'WEEKLY', 每月: 'MONTHLY' }[next.frequency]
      const timing = next.frequency === '每30分钟' ? ['/SC', 'MINUTE', '/MO', '30'] : ['/SC', frequency]
      await exec(schtasksPath(), ['/Create', '/TN', TASK_NAME, ...timing, '/TR', buildScheduledCommand({ appPath, isPackaged, drive: next.drive }), '/F'], { windowsHide: true, timeout: 15000 })
      await runPowerShell(powerScript(), exec)
      const state = await inspect()
      if (!state.registered || !state.taskEnabled) throw new Error('系统计划任务未成功启用，自动审查保持关闭。')
      await atomicJson(filename, next)
      return { ...next, ...state }
    }
    try {
      if ((await inspect()).registered) {
        await exec(schtasksPath(), ['/Delete', '/TN', TASK_NAME, '/F'], { windowsHide: true, timeout: 15000 })
      }
      const state = await inspect()
      if (state.registered) throw new Error('系统计划任务仍然存在。')
      return { ...next, ...state }
    } catch (error) {
      throw new Error('已停止自动审查，但系统计划任务未能移除或核实：' + error.message)
    }
  })
}

// A build that runs from node_modules or from an unpacked test copy must never
// rewrite the real Windows task: the delivery checks would otherwise leave the
// task pointing at a temporary executable that disappears seconds later.
function trustedInstallation(executablePath = '') {
  const value = String(executablePath || '').split('\\').join('/').toLowerCase()
  if (!value) return false
  if (value.includes('/node_modules/electron/')) return false
  if (value.includes('/temp/') || value.includes('/tmp/')) return false
  return true
}

async function migrateAuditSchedule(options, dependencies) {
  const config = await readConfig(options.userDataPath)
  if (!config.enabled) return config
  const expected = buildScheduledCommand({ appPath: options.appPath, isPackaged: options.isPackaged === true, drive: config.drive })
  const migrated = config.mode === 'audit'
  // Windows keeps its own copy of the command. A build that registered itself from
  // node_modules leaves the task pointing at a dev binary, which then fails silently
  // (or throws "Unable to find Electron app") every time the task fires.
  const { inspect = inspectTask } = dependencies || {}
  let registered = null
  try { registered = await inspect() } catch { registered = null }
  // Older inspections cannot report the action; only re-register when we know it differs.
  const sameTask = registered?.registered === true &&
    (typeof registered.action !== 'string' || !registered.action || actionMatches(registered.action, expected))
  // Re-register when the task still cleans, points at another binary, or is missing.
  if (migrated && config.command === expected && sameTask) return config
  return saveSchedule({ ...options, config: { ...config, frequency: migrated ? config.frequency : '每30分钟' } }, dependencies)
}

// schtasks stores the command quoted, and PowerShell may add its own quotes, so the
// comparison ignores quotation style and runs of whitespace.
function normalizeAction(value) {
  return String(value || '').split('"').join('').split('\\').join('/').replace(/\s+/g, ' ').trim().toLowerCase()
}
function actionMatches(action, expected) {
  if (!action) return false
  const wanted = normalizeAction(expected)
  return normalizeAction(action).split(';').some(entry => entry === wanted)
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
      error: entry?.error ? String(entry.error).slice(0, 240) : '',
      ...(entry?.status === 'audited' ? { reviewedCount: nonnegative(entry.reviewedCount), reviewedBytes: nonnegative(entry.reviewedBytes) } : {})
    }
    history.runs = [run, ...history.runs].slice(0, 100)
    history.totalCount += run.count
    history.totalBytes += run.bytes
    await atomicJson(path.join(userDataPath, HISTORY_FILENAME), history)
    return history.runs
  })
}
async function getScheduleHistory(userDataPath) { return readHistory(userDataPath) }

module.exports = { readConfig, getScheduleStatus, saveSchedule, migrateAuditSchedule, trustedInstallation, normalizeConfig, buildScheduledCommand, recordScheduleRun, getScheduleHistory, TASK_NAME }
