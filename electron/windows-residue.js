const fs = require('node:fs/promises')
const path = require('node:path')
const { execFile } = require('node:child_process')
const { promisify } = require('node:util')
const { inside, validRegistrySnapshot, referenceTarget } = require('./uninstall-residue-policy')
const { locationFromRegistryRecord } = require('./advanced-tools')
const runDefault = promisify(execFile)

function createWindowsResidueAdapter({ run = runDefault, environment = process.env } = {}) {
  let script
  async function call(action, data) {
    script ||= await fs.readFile(path.join(__dirname, 'windows-residue.ps1'), 'utf8')
    const executable = path.win32.join(environment.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
    const { stdout } = await run(executable, ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')], {
      windowsHide: true, encoding: 'utf8', timeout: action === 'references' ? 12000 : 10000, maxBuffer: 2 * 1024 * 1024,
      env: { ...environment, PSModulePath: path.win32.join(path.win32.dirname(executable), 'Modules'), TRASHVOID_RESIDUE_PAYLOAD: Buffer.from(JSON.stringify({ action, ...data })).toString('base64') }
    })
    const result = JSON.parse(stdout.trim().replace(/^\uFEFF/, ''))
    if (!result.ok) throw new Error(result.error || '无法处理 Windows 登记。')
    return result.result
  }
  async function capture(record) {
    const executables = [...new Set([record.executablePath, record.iconPath].filter(value => value && inside(value, record.location)).map(value => path.win32.basename(value)))].filter(value => /\.exe$/i.test(value))
    const snapshots = await call('capture', { executables })
    return (Array.isArray(snapshots) ? snapshots : snapshots ? [snapshots] : []).filter(snapshot => {
      const target = referenceTarget(snapshot, environment)
      return target && inside(target, record.location)
    })
  }
  async function operation(action, snapshot) {
    if (!validRegistrySnapshot(snapshot)) throw new Error('该登记项超出可恢复清理的范围。')
    return call(action, { snapshot })
  }
  return {
    capture,
    registeredApps: async () => {
      const records = await call('owners', {})
      if (!Array.isArray(records)) throw new Error('无法完整核对已安装应用，已停止残留处理。')
      return records.map(record => ({ name: record.name, registryKey: record.registryKey, location: locationFromRegistryRecord(record) }))
    },
    references: root => call('references', { root }).catch(() => ({ complete: false, items: [] })),
    read: snapshot => operation('read', snapshot),
    remove: snapshot => operation('remove', snapshot),
    restore: snapshot => operation('restore', snapshot)
  }
}
module.exports = { createWindowsResidueAdapter }
