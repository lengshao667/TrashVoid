const fs = require('node:fs/promises')
const path = require('node:path')
const { execFile, spawn } = require('node:child_process')
const { promisify } = require('node:util')
const { inside, validRegistrySnapshot, referenceTarget } = require('./uninstall-residue-policy')
const { locationFromRegistryRecord } = require('./advanced-tools')
const runDefault = promisify(execFile)

const OWNERS_SERVER_SCRIPT = String.raw`
$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = [Text.UTF8Encoding]::new($false)
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
$sources = @(
  @{ hive = [Microsoft.Win32.RegistryHive]::CurrentUser; prefix = 'HKEY_CURRENT_USER'; key = 'Software\Microsoft\Windows\CurrentVersion\Uninstall' },
  @{ hive = [Microsoft.Win32.RegistryHive]::CurrentUser; prefix = 'HKEY_CURRENT_USER'; key = 'Software\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall' },
  @{ hive = [Microsoft.Win32.RegistryHive]::LocalMachine; prefix = 'HKEY_LOCAL_MACHINE'; key = 'Software\Microsoft\Windows\CurrentVersion\Uninstall' },
  @{ hive = [Microsoft.Win32.RegistryHive]::LocalMachine; prefix = 'HKEY_LOCAL_MACHINE'; key = 'Software\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall' }
)
$view = if ([Environment]::Is64BitOperatingSystem) { [Microsoft.Win32.RegistryView]::Registry64 } else { [Microsoft.Win32.RegistryView]::Registry32 }
while (($line = [Console]::ReadLine()) -ne $null) {
  try {
    $req = $line | ConvertFrom-Json
    $items = [System.Collections.Generic.List[object]]::new()
    foreach ($source in $sources) {
      $base = [Microsoft.Win32.RegistryKey]::OpenBaseKey($source.hive, $view)
      try {
        $parent = $base.OpenSubKey($source.key, $false)
        if ($null -eq $parent) { continue }
        try {
          foreach ($name in $parent.GetSubKeyNames()) {
            $key = $parent.OpenSubKey($name, $false)
            if ($null -eq $key) { throw 'Installation changed during ownership check' }
            try {
              $items.Add(@{ name = [string]$key.GetValue('DisplayName', $name); registryKey = $source.prefix + '\' + $source.key + '\' + $name; installlocation = [string]$key.GetValue('InstallLocation', ''); displayicon = [string]$key.GetValue('DisplayIcon', '') })
            } finally { $key.Dispose() }
          }
        } finally { $parent.Dispose() }
      } finally { $base.Dispose() }
    }
    [Console]::WriteLine((@{ id = $req.id; ok = $true; result = @($items) } | ConvertTo-Json -Depth 5 -Compress))
  } catch {
    [Console]::WriteLine((@{ id = $req.id; ok = $false; error = $_.Exception.Message } | ConvertTo-Json -Depth 3 -Compress))
  }
}
`

function createWindowsResidueAdapter({ run = runDefault, environment = process.env } = {}) {
  let script, ownersHelper = null, ownersOutput = '', ownersReqId = 0, ownersIdleTimer = null
  const ownersPending = new Map()
  const usePersistentOwners = run === runDefault && process.platform === 'win32'

  function refOwnersHelper(active) {
    for (const stream of [ownersHelper, ownersHelper?.stdin, ownersHelper?.stdout, ownersHelper?.stderr]) stream?.[active ? 'ref' : 'unref']?.()
  }
  function stopOwnersHelper(error) {
    clearTimeout(ownersIdleTimer); ownersIdleTimer = null
    const child = ownersHelper; ownersHelper = null; ownersOutput = ''
    for (const req of ownersPending.values()) { clearTimeout(req.timer); req.reject(error) }
    ownersPending.clear()
    try { child?.stdin.end() } catch {}
    try { child?.kill() } catch {}
  }
  function startOwnersHelper() {
    if (ownersHelper) return
    const executable = path.win32.join(environment.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
    const child = spawn(executable, ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(OWNERS_SERVER_SCRIPT, 'utf16le').toString('base64')], {
      windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'],
      env: { ...environment, PSModulePath: path.win32.join(path.win32.dirname(executable), 'Modules') }
    })
    ownersHelper = child
    child.stdout.setEncoding('utf8')
    child.stderr.resume()
    child.stdout.on('data', chunk => {
      if (ownersHelper !== child) return
      ownersOutput += chunk
      if (ownersOutput.length > 4 * 1024 * 1024) { stopOwnersHelper(new Error('无法完整核对已安装应用，已停止残留处理。')); return }
      let nl
      while ((nl = ownersOutput.indexOf('\n')) >= 0) {
        const line = ownersOutput.slice(0, nl).trim().replace(/^\uFEFF/, ''); ownersOutput = ownersOutput.slice(nl + 1)
        if (!line) continue
        let res
        try { res = JSON.parse(line) } catch { stopOwnersHelper(new Error('无法完整核对已安装应用，已停止残留处理。')); return }
        const req = ownersPending.get(res.id)
        if (!req) continue
        ownersPending.delete(res.id); clearTimeout(req.timer)
        if (!res.ok) req.reject(new Error(res.error || '无法处理 Windows 登记。'))
        else req.resolve(res.result)
      }
      if (!ownersPending.size) {
        refOwnersHelper(false)
        ownersIdleTimer = setTimeout(() => stopOwnersHelper(new Error('应用登记检查已结束。')), 60000)
        ownersIdleTimer.unref()
      }
    })
    const failed = () => { if (ownersHelper === child) stopOwnersHelper(new Error('无法完整核对已安装应用，已停止残留处理。')) }
    child.on('error', failed); child.on('close', failed); child.stdin.on('error', failed)
  }
  function queryOwnersPersistent() {
    clearTimeout(ownersIdleTimer); ownersIdleTimer = null
    startOwnersHelper(); refOwnersHelper(true)
    const id = ++ownersReqId
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => stopOwnersHelper(new Error('检查已安装应用超时。')), 10000)
      ownersPending.set(id, { resolve, reject, timer })
      try { ownersHelper.stdin.write(JSON.stringify({ id }) + '\n') }
      catch (error) { ownersPending.delete(id); clearTimeout(timer); reject(error) }
    })
  }
  function warmupOwners() {
    if (!usePersistentOwners) return
    clearTimeout(ownersIdleTimer); startOwnersHelper()
    if (!ownersPending.size) {
      refOwnersHelper(false)
      ownersIdleTimer = setTimeout(() => stopOwnersHelper(new Error('应用登记检查已结束。')), 60000)
      ownersIdleTimer.unref()
    }
  }

  async function call(action, data, signal) {
    const source = action === 'registry-clues'
      ? await fs.readFile(path.join(__dirname, 'windows-registry-clues.ps1'), 'utf8')
      : (script ||= await fs.readFile(path.join(__dirname, 'windows-residue.ps1'), 'utf8'))
    const executable = path.win32.join(environment.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
    const { stdout } = await run(executable, ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(source, 'utf16le').toString('base64')], {
      windowsHide: true, encoding: 'utf8', timeout: ['references', 'registry-clues'].includes(action) ? 12000 : 10000, signal, maxBuffer: 2 * 1024 * 1024,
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
    warmupOwners,
    registeredApps: async () => {
      const records = await (usePersistentOwners ? queryOwnersPersistent() : call('owners', {}))
      if (!Array.isArray(records)) throw new Error('无法完整核对已安装应用，已停止残留处理。')
      return records.map(record => ({ name: record.name, registryKey: record.registryKey, location: locationFromRegistryRecord(record) }))
    },
    registryClues: signal => call('registry-clues', {}, signal),
    references: root => call('references', { root }).catch(() => ({ complete: false, items: [] })),
    read: snapshot => operation('read', snapshot),
    remove: snapshot => operation('remove', snapshot),
    restore: snapshot => operation('restore', snapshot)
  }
}
module.exports = { createWindowsResidueAdapter }
