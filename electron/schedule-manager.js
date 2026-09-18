const { execFile } = require('node:child_process')
const fsp = require('node:fs/promises')
const path = require('node:path')

const TASK_NAME = 'TrashVoid Safe Cleanup'
const HISTORY_FILENAME = 'schedule-history.json'
const FREQUENCIES = new Set(['每天', '每周', '每月'])
const execFileAsync = (...args) => new Promise((resolve, reject) => execFile(...args, (error, stdout, stderr) => error ? reject(Object.assign(error, { stdout, stderr })) : resolve(stdout)))

function defaultConfig() {
  return { enabled: false, frequency: '每周', drive: 'C:' }
}

async function readConfig(userDataPath) {
  try {
    return { ...defaultConfig(), ...JSON.parse(await fsp.readFile(path.join(userDataPath, 'schedule.json'), 'utf8')) }
  } catch {
    return defaultConfig()
  }
}

async function taskExists() {
  try {
    await execFileAsync('schtasks.exe', ['/Query', '/TN', TASK_NAME])
    return true
  } catch {
    return false
  }
}

async function getScheduleStatus(userDataPath) {
  const config = await readConfig(userDataPath)
  return { ...config, registered: config.enabled && await taskExists() }
}

async function writeConfig(userDataPath, config) {
  await fsp.mkdir(userDataPath, { recursive: true })
  await fsp.writeFile(path.join(userDataPath, 'schedule.json'), `${JSON.stringify(config, null, 2)}\n`, 'utf8')
}

async function readScheduleHistory(userDataPath) {
  try {
    const rows = JSON.parse(await fsp.readFile(path.join(userDataPath, HISTORY_FILENAME), 'utf8'))
    return Array.isArray(rows) ? rows : []
  } catch {
    return []
  }
}

async function recordScheduleRun(userDataPath, entry) {
  const rows = await readScheduleHistory(userDataPath)
  rows.unshift({
    completedAt: new Date().toISOString(),
    drive: String(entry?.drive || 'C:'),
    status: String(entry?.status || 'completed'),
    count: Math.max(0, Number(entry?.count) || 0),
    bytes: Math.max(0, Number(entry?.bytes) || 0),
    failed: Math.max(0, Number(entry?.failed) || 0),
    error: entry?.error ? String(entry.error).slice(0, 240) : ''
  })
  await fsp.mkdir(userDataPath, { recursive: true })
  await fsp.writeFile(path.join(userDataPath, HISTORY_FILENAME), `${JSON.stringify(rows.slice(0, 100), null, 2)}\n`, 'utf8')
  return rows.slice(0, 100)
}

async function getScheduleHistory(userDataPath) {
  const runs = await readScheduleHistory(userDataPath)
  return {
    runs,
    totalCount: runs.reduce((sum, item) => sum + (Number(item.count) || 0), 0),
    totalBytes: runs.reduce((sum, item) => sum + (Number(item.bytes) || 0), 0)
  }
}

function normalizeConfig(config) {
  return {
    enabled: Boolean(config?.enabled),
    frequency: FREQUENCIES.has(config?.frequency) ? config.frequency : '每周',
    drive: /^([A-Za-z]):?$/.test(String(config?.drive)) ? `${String(config.drive).slice(0, 1).toUpperCase()}:` : 'C:'
  }
}

function buildScheduledCommand({ appPath, isPackaged, drive }) {
  const appArgument = isPackaged ? '' : ` "${appPath}"`
  return `"${process.execPath}"${appArgument} --scheduled-clean ${drive}`
}

async function saveSchedule({ userDataPath, appPath, isPackaged = false, config }) {
  const next = normalizeConfig(config)

  if (next.enabled) {
    const frequency = { 每天: 'DAILY', 每周: 'WEEKLY', 每月: 'MONTHLY' }[next.frequency]
    const command = buildScheduledCommand({ appPath, isPackaged, drive: next.drive })
    await execFileAsync('schtasks.exe', ['/Create', '/TN', TASK_NAME, '/SC', frequency, '/TR', command, '/F'])
  } else {
    try {
      await execFileAsync('schtasks.exe', ['/Delete', '/TN', TASK_NAME, '/F'])
    } catch {
      // Deleting a task that does not exist is already the desired state.
    }
  }

  await writeConfig(userDataPath, next)
  return { ...next, registered: next.enabled }
}

module.exports = { readConfig, getScheduleStatus, saveSchedule, normalizeConfig, buildScheduledCommand, recordScheduleRun, getScheduleHistory, TASK_NAME }
