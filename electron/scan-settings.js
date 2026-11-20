// Preserve the earlier preference while the experimental fast path is unavailable.
const fs = require('node:fs/promises')
const path = require('node:path')
const { randomUUID } = require('node:crypto')

const FILENAME = 'scan-settings.json'
const DEFAULTS = Object.freeze({ elevated: true })

function normalize(value) {
  return { elevated: value?.elevated !== false }
}

async function loadScanSettings(directory) {
  try {
    const raw = await fs.readFile(path.join(directory, FILENAME), 'utf8')
    return normalize(JSON.parse(raw))
  } catch (error) {
    if (error.code === 'ENOENT') return normalize(DEFAULTS)
    if (error instanceof SyntaxError) return normalize(DEFAULTS)
    throw error
  }
}

async function saveScanSettings(directory, value) {
  const previous = await loadScanSettings(directory)
  const settings = normalize({ ...previous, ...value })
  await fs.mkdir(directory, { recursive: true })
  const target = path.join(directory, FILENAME), temporary = target + '.' + randomUUID() + '.new'
  await fs.writeFile(temporary, JSON.stringify(settings), { flag: 'wx', mode: 0o600 })
  await fs.rename(temporary, target)
  return settings
}

module.exports = { loadScanSettings, saveScanSettings, SCAN_SETTINGS_DEFAULTS: normalize(DEFAULTS) }
