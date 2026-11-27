const fs = require('node:fs/promises')
const path = require('node:path')

// A reminder only exists to point people at cleanup before the disk is full, so
// it stays quiet unless free space drops below the threshold the user picked.
const DEFAULTS = { enabled: true, thresholdGb: 20, drive: 'C:' }
const FILE = 'space-alert.json'

async function loadAlertSettings(directory) {
  try {
    const raw = JSON.parse(await fs.readFile(path.join(directory, FILE), 'utf8'))
    const thresholdGb = Number(raw?.thresholdGb)
    return {
      enabled: raw?.enabled !== false,
      thresholdGb: Number.isFinite(thresholdGb) && thresholdGb > 0 ? Math.round(thresholdGb) : DEFAULTS.thresholdGb,
      drive: normalizeDrive(raw?.drive)
    }
  } catch {
    return { ...DEFAULTS }
  }
}

function normalizeDrive(value) {
  const match = /^\s*([a-zA-Z]):?\s*$/.exec(String(value || ''))
  return match ? `${match[1].toUpperCase()}:` : DEFAULTS.drive
}

async function saveAlertSettings(directory, value = {}) {
  const thresholdGb = Number(value.thresholdGb)
  const next = {
    enabled: value.enabled !== false,
    thresholdGb: Number.isFinite(thresholdGb) && thresholdGb > 0 ? Math.round(thresholdGb) : DEFAULTS.thresholdGb,
    drive: normalizeDrive(value.drive)
  }
  await fs.mkdir(directory, { recursive: true })
  const target = path.join(directory, FILE)
  await fs.writeFile(`${target}.tmp`, JSON.stringify(next), { mode: 0o600 })
  await fs.rename(`${target}.tmp`, target)
  return next
}

// Returns the free space and whether this check should raise a reminder. The
// caller decides how to show it, which keeps the decision testable in isolation.
async function spaceAlertStatus({ directory, drivePath, statfs = fs.statfs }) {
  const settings = await loadAlertSettings(directory)
  const target = drivePath || settings.drive
  let freeBytes = null
  try {
    const stats = await statfs(target)
    freeBytes = Number(stats.bavail) * Number(stats.bsize)
  } catch {
    return { settings, drive: target, freeBytes: null, triggered: false }
  }
  const thresholdBytes = settings.thresholdGb * 1024 ** 3
  return { settings, drive: target, freeBytes, triggered: settings.enabled && freeBytes < thresholdBytes }
}

// Keep the reminder card inside the work area of whichever screen produced it,
// so the taskbar and a maximised window cannot cover it.
function alertPlacement(workArea, size = { width: 420, height: 214 }, margin = 16) {
  const x = Number(workArea?.x || 0)
  const y = Number(workArea?.y || 0)
  const width = Number(size.width) || 420
  const height = Number(size.height) || 214
  const right = x + Number(workArea?.width || 0)
  const bottom = y + Number(workArea?.height || 0)
  return {
    x: Math.max(x, right - width - margin),
    y: Math.max(y, bottom - height - margin),
    width,
    height
  }
}

function loginStartupSettings(app, { available, executable }, enabled) {
  if (!available) {
    if (arguments.length === 3) throw new Error('请在已安装的 Windows 版中设置开机启动。')
    return { available: false, enabled: false }
  }
  const options = { path: executable, args: [] }
  if (arguments.length === 3) {
    if (typeof enabled !== 'boolean') throw new Error('开机启动设置无效。')
    app.setLoginItemSettings({ ...options, openAtLogin: enabled })
  }
  return { available: true, enabled: app.getLoginItemSettings(options).openAtLogin === true }
}

module.exports = {
  alertPlacement, loadAlertSettings, saveAlertSettings, spaceAlertStatus, normalizeDrive, loginStartupSettings, DEFAULTS }
