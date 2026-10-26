const fs = require('node:fs/promises')
const path = require('node:path').win32
const { execFile } = require('node:child_process')
const { promisify } = require('node:util')
const { randomUUID, createHash } = require('node:crypto')
const { planError, diagnoseUnavailable } = require('./uninstall-diagnostics')
const { planRegisteredHost } = require('./uninstall-hosts')
const { inspectPlainPath, hashFileSnapshot, fileIdentity } = require('./file-operation-guard')

const execFileAsync = promisify(execFile)
const GUID = /^\{[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}\}$/i
const COMMAND_HOSTS = /^(?:cmd|powershell|pwsh|wscript|cscript|mshta|rundll32|regsvr32)(?:\.exe)?$/i
const localExe = value => /^[a-z]:\\[^<>:"|?*\r\n\0]+\.exe$/i.test(value)
const normalize = value => String(value || '').replace(/\//g, '\\').replace(/\\+$/, '').toLowerCase()

function splitArguments(value) {
  const args = []
  let i = 0
  while (i < value.length) {
    while (/\s/.test(value[i] || '') && i < value.length) i++
    if (i === value.length) break
    let text = '', quoted = false
    while (i < value.length && (quoted || !/\s/.test(value[i]))) {
      let slashes = 0
      while (value[i] === '\\') { slashes++; i++ }
      if (value[i] === '"') {
        text += '\\'.repeat(Math.floor(slashes / 2))
        if (slashes % 2) text += '"'
        else if (quoted && value[i + 1] === '"') { text += '"'; i++ }
        else quoted = !quoted
        i++
      } else {
        text += '\\'.repeat(slashes)
        if (i < value.length && (quoted || !/\s/.test(value[i]))) text += value[i++]
      }
    }
    if (quoted) throw new Error('卸载登记中的引号不完整，无法可靠启动。')
    args.push(text)
  }
  return args
}

function quoteArgument(value) {
  return '"' + String(value).replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/g, '$1$1') + '"'
}

function expandVariables(value, environment = process.env) {
  return String(value || '').replace(/%([^%]+)%/g, (original, key) =>
    Object.entries(environment).find(([name]) => name.toLowerCase() === key.toLowerCase())?.[1] || original)
}

async function fileExists(target) {
  try { return (await fs.stat(target)).isFile() }
  catch (error) {
    if (['ENOENT', 'ENOTDIR'].includes(error.code)) return false
    throw planError('UNINSTALLER_UNREADABLE', '无法读取卸载程序，可能没有访问权限或磁盘暂时不可用。未执行卸载。', target)
  }
}

async function planUninstall(record, { exists = fileExists, systemRoot = process.env.SystemRoot || 'C:\\Windows', hostOptions = {} } = {}) {
  if (!record || record.noRemove || record.systemComponent || record.nonRemovable || record.uninstallAvailable === false) {
    throw new Error('此应用没有可用的标准卸载入口，不能直接卸载。')
  }
  if (record.source === 'appx' || record.packageFullName) {
    if (!/^[\w.\-]+_\d+(?:\.\d+){3}_(?:x86|x64|arm|arm64|neutral)_[\w.\-]*_[\w.\-]+$/i.test(record.packageFullName || '')) {
      throw new Error('Windows 应用包身份无效，请刷新应用列表。')
    }
    return { kind: 'appx', packageFullName: record.packageFullName }
  }
  const raw = expandVariables(record.uninstallCommand).trim()
  if (!raw || raw.length > 32760 || /[\r\n\0]/.test(raw)) throw new Error('没有可用的标准卸载命令，请在应用管理中刷新后重试。')
  if (/^steam:\/\/uninstall\/\d+\/?$/i.test(raw)) return { kind: 'platform', uri: raw }

  let executable, args
  if (/^[a-z]:[\\/]/i.test(raw) && !raw.startsWith('"')) {
    for (const match of raw.matchAll(/\.exe(?=\s|$)/ig)) {
      const candidate = path.normalize(raw.slice(0, match.index + 4))
      if (localExe(candidate) && await exists(candidate)) {
        executable = candidate
        args = splitArguments(raw.slice(match.index + 4))
        break
      }
    }
    if (!executable) throw planError('UNINSTALLER_MISSING', '卸载程序不存在或路径不明确，未执行卸载。')
  } else {
    const parts = splitArguments(raw)
    executable = parts.shift()
    args = parts
  }
  const base = path.basename(executable || '')
  if (/^rundll32(?:\.exe)?$/i.test(base)) {
    const hostPlan = await planRegisteredHost(record, executable, args, { ...hostOptions, exists, systemRoot })
    if (hostPlan) return hostPlan
  }
  if (COMMAND_HOSTS.test(base)) throw planError('UNSUPPORTED_HOST', '此应用使用脚本或特殊系统宿主卸载，TV 暂不支持该卸载方式。')
  if (/^msiexec(?:\.exe)?$/i.test(base)) {
    const systemMsi = path.join(systemRoot, 'System32', 'msiexec.exe')
    if (path.isAbsolute(executable) && ![systemMsi, path.join(systemRoot, 'SysWOW64', 'msiexec.exe')].some(file => normalize(file) === normalize(executable))) {
      throw new Error('Windows Installer 路径不正确，未执行卸载。')
    }
    if (args.some(arg => /MSIPATCHREMOVE|\.msp(?:$|;)|^\/(?:update|package)$/i.test(arg))) throw new Error('此登记属于补丁维护，TV 暂不支持该卸载方式。')
    let productCode = ''
    for (let index = 0; index < args.length; index++) {
      const inline = args[index].match(/^\/[ix](\{[^}]+\})$/i)
      const next = /^\/(?:i|x|uninstall)$/i.test(args[index]) ? args[index + 1] : ''
      if (GUID.test(inline?.[1] || next || '')) productCode = inline?.[1] || next
    }
    if (!productCode && record.windowsInstaller && GUID.test(path.basename(record.registryKey || ''))) productCode = path.basename(record.registryKey)
    const registeredCode = path.basename(record.registryKey || '')
    if (record.windowsInstaller && GUID.test(registeredCode) && productCode.toLowerCase() !== registeredCode.toLowerCase()) {
      throw new Error('卸载命令与登记的 MSI 产品编号不一致，请重新安装或修复该应用的卸载入口。')
    }
    if (!productCode || !(await exists(systemMsi))) throw new Error('未找到可核对的 MSI 产品编号或 Windows Installer。')
    return { kind: 'msi', executable: systemMsi, args: ['/x', productCode, '/norestart'] }
  }
  if (!path.isAbsolute(executable) && /^[^\\/:]+\.exe$/i.test(executable) && /^[a-z]:\\/i.test(record.location || '')) {
    executable = path.join(record.location, executable)
  }
  executable = path.normalize(executable || '')
  if (!localExe(executable)) throw planError('INVALID_COMMAND', '卸载程序路径不明确，未执行卸载。')
  if (!(await exists(executable))) throw planError('UNINSTALLER_MISSING', '找不到本机卸载程序，未执行卸载。', executable)
  return { kind: 'desktop', executable, args }
}

const LAUNCH_SCRIPT = String.raw`
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
$payload = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($env:TRASHVOID_UNINSTALL_PAYLOAD)) | ConvertFrom-Json
function NativeCode($exception) {
  while ($null -ne $exception) {
    if ($exception -is [System.ComponentModel.Win32Exception]) { return $exception.NativeErrorCode }
    $exception = $exception.InnerException
  }
  return 0
}
try {
  if ($payload.kind -eq 'appx') {
    $package = @(Get-AppxPackage -ErrorAction Stop | Where-Object { $_.PackageFullName -eq $payload.packageFullName })
    if ($package.Count -ne 1 -or $package[0].NonRemovable -or $package[0].IsFramework -or $package[0].IsResourcePackage) { throw 'package-changed-or-protected' }
    Remove-AppxPackage -Package $package[0].PackageFullName -ErrorAction Stop
    @{ exitCode = 0 } | ConvertTo-Json -Compress
  } else {
    if ($payload.executableHash -and (Get-FileHash -LiteralPath $payload.executable -Algorithm SHA256 -ErrorAction Stop).Hash -ine $payload.executableHash) { throw 'uninstaller-changed' }
    if ($payload.kind -eq 'registered-host') {
      if ($payload.adapter -ne 'nvidia') { throw 'unsupported-host' }
      $hostSignature = Get-AuthenticodeSignature -LiteralPath $payload.executable -ErrorAction Stop
      $librarySignature = Get-AuthenticodeSignature -LiteralPath $payload.library -ErrorAction Stop
      if ($hostSignature.Status -ne 'Valid' -or $librarySignature.Status -ne 'Valid') { throw 'signature-changed' }
      if ((Get-FileHash -LiteralPath $payload.executable -Algorithm SHA256 -ErrorAction Stop).Hash -ine $payload.executableHash -or (Get-FileHash -LiteralPath $payload.library -Algorithm SHA256 -ErrorAction Stop).Hash -ine $payload.libraryHash) { throw 'uninstaller-changed' }
    }
    $options = @{ FilePath = $payload.executable; WorkingDirectory = [IO.Path]::GetDirectoryName($payload.executable); PassThru = $true; Wait = $true; WindowStyle = 'Normal'; ErrorAction = 'Stop' }
    if ($payload.arguments) { $options.ArgumentList = [string]$payload.arguments }
    try { $process = Start-Process @options }
    catch {
      if ((NativeCode $_.Exception) -ne 740) { throw }
      $options.Verb = 'RunAs'
      $process = Start-Process @options
    }
    @{ exitCode = $process.ExitCode } | ConvertTo-Json -Compress
  }
} catch {
  $code = NativeCode $_.Exception
  @{ launchError = $true; cancelled = ($code -eq 1223); code = $code } | ConvertTo-Json -Compress
}
`

async function executePlan(plan, { openExternal, runPowerShell = execFileAsync } = {}) {
  if (plan.kind === 'platform') {
    if (!openExternal) throw new Error('无法打开游戏平台。')
    await openExternal(plan.uri)
    return { exitCode: null, platform: true }
  }
  const payload = { ...plan, arguments: plan.kind === 'registered-host'
    ? quoteArgument(plan.library) + ',UninstallPackage ' + quoteArgument(plan.packageId)
    : (plan.args || []).map(quoteArgument).join(' ') }
  const powershell = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
  const { stdout } = await runPowerShell(powershell, ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(LAUNCH_SCRIPT, 'utf16le').toString('base64')], {
    windowsHide: true, encoding: 'utf8', maxBuffer: 1024 * 1024,
    env: { ...process.env, PSModulePath: path.join(path.dirname(powershell), 'Modules'), TRASHVOID_UNINSTALL_PAYLOAD: Buffer.from(JSON.stringify(payload)).toString('base64') }
  })
  const result = JSON.parse(stdout.trim().replace(/^\uFEFF/, ''))
  if (!result || (result.launchError !== true && !Number.isInteger(result.exitCode))) throw new Error('卸载程序没有返回可核对的结果。')
  return result
}

async function inspectExecutable(plan) {
  if (!['desktop', 'msi'].includes(plan.kind)) return null
  const { target, stat } = await inspectPlainPath(plan.executable)
  if (!stat.isFile()) throw new Error('卸载程序不是普通文件，未执行卸载。')
  const snapshot = { path: target, bytes: stat.size, mtimeMs: stat.mtimeMs, fileIdentity: fileIdentity(stat) }
  const { hash } = await hashFileSnapshot(snapshot)
  return { ...snapshot, hash }
}

function recordFingerprint(record) {
  return createHash('sha256').update(JSON.stringify([
    record.registryKey, record.packageFullName, record.name, record.version, record.publisher,
    record.uninstallCommand, record.uninstallAvailable, record.noRemove, record.nonRemovable,
    record.location, record.executablePath, record.windowsInstaller, record.systemComponent
  ])).digest('hex')
}

function sameRecord(a, b) {
  if (a.packageFullName) return b.packageFullName === a.packageFullName
  return Boolean(a.registryKey && normalize(a.registryKey) === normalize(b.registryKey))
}

function findSelectedRecord(selected, records) {
  const exact = records.filter(record => (selected.packageFullName && sameRecord(selected, record)) ||
    (!selected.packageFullName && ((selected.registryKey && sameRecord(selected, record)) || record.id === selected.id)))
  if (exact.length === 1) return exact[0]
  const matches = records.filter(record => record.name === selected.name &&
    (!selected.version || !record.version || selected.version === record.version) &&
    (!selected.publisher || !record.publisher || selected.publisher === record.publisher) &&
    [record.location, record.executablePath].filter(Boolean).some(value =>
      [selected.path, selected.location, selected.executablePath].filter(Boolean).some(target => normalize(value) === normalize(target))))
  if (matches.length !== 1) throw new Error('无法唯一对应到安装登记，请进入 TV 的应用管理选择该应用。')
  return matches[0]
}

function createApplicationUninstaller({ listRegisteredApps, listRegisteredIdentities = listRegisteredApps, listWindowsAppxApps, launch = executePlan, planOptions, diagnoseOptions, now = Date.now, onChanged = () => {}, onRemoved, captureResidue, inspectResidue, inspectExecutable: fingerprintExecutable = inspectExecutable }) {
  const pending = new Map(), jobs = new Map()
  let active = null, preparing = null
  const recordsFor = selected => selected.packageFullName || selected.source === 'appx' || String(selected.id).startsWith('app-appx-')
    ? listWindowsAppxApps() : listRegisteredApps()
  const publicJob = job => ({ id: job.id, name: job.record.name, state: job.state, message: job.message, restartRequired: job.restartRequired, kind: job.plan.kind, canInspectRemainder: job.state === 'removed' && job.plan.kind !== 'appx', historyId: job.historyId || null, historyWarning: job.historyWarning || '' })
  function prune() {
    for (const [key, item] of pending) if (item.expires < now()) pending.delete(key)
    for (const [key, item] of jobs) if (item.state !== 'running' && item.expires < now()) jobs.delete(key)
  }
  async function prepare(selected, ownerId) {
    prune()
    if (active) throw new Error('已有卸载正在进行，请先完成该卸载。')
    for (const [key, value] of pending) if (value.ownerId === ownerId) pending.delete(key)
    const record = findSelectedRecord(selected, await recordsFor(selected))
    let plan
    try { plan = await planUninstall(record, planOptions) }
    catch (error) {
      if (!error.code) throw error
      return { available: false, name: record.name, version: record.version || '', publisher: record.publisher || '', diagnostic: await diagnoseUnavailable(record, error, diagnoseOptions) }
    }
    const executableStamp = await fingerprintExecutable(plan)
    const token = randomUUID()
    for (const [key, value] of pending) if (value.ownerId === ownerId) pending.delete(key)
    pending.set(token, { ownerId, record, plan, executableStamp, fingerprint: recordFingerprint(record), expires: now() + 2 * 60 * 1000 })
    return { token, name: record.name, version: record.version || '', publisher: record.publisher || '', kind: plan.kind, scopePath: record.location || null,
      description: plan.kind === 'appx' ? '将从当前 Windows 账户卸载此应用，应用自身保存的本地数据可能一并移除。'
        : plan.kind === 'platform' ? '将打开 Steam 的游戏卸载确认窗口，完成后可以在这里重新检查结果。'
          : plan.kind === 'registered-host' ? '将调用签名已核实的 NVIDIA 官方卸载组件，只处理当前登记的项目。卸载驱动可能影响显示、声音或相关设备，请保存工作后按向导完成。'
          : '将调用应用自带的卸载程序；出现向导时请按提示完成。TV 会随后检查结果。' }
  }
  async function inspectResult(job) {
    job.restartRequired = [3010, 1641].includes(job.execution?.exitCode)
    try {
      const records = job.record.packageFullName || job.record.source === 'appx' ? await listWindowsAppxApps() : await listRegisteredIdentities()
      if (!Array.isArray(records)) throw new Error('安装清单不完整。')
      const remaining = records.some(record => sameRecord(job.record, record))
      const successfulReturn = !job.execution?.launchError && !job.execution?.cancelled && (job.execution?.platform === true || [0, 3010, 1641].includes(job.execution?.exitCode))
      if (!remaining && successfulReturn) { job.state = 'removed'; job.message = '应用已从安装清单移除。' + (job.restartRequired ? '卸载程序要求重启后完成处理。' : '') }
      else if (!remaining) { job.state = 'unconfirmed'; job.message = '安装登记已消失，但卸载程序报告取消、失败或没有明确结果，尚不能确认卸载完成；暂不提供残留清理。' }
      else if (job.execution?.cancelled || [1602, 1223].includes(job.execution?.exitCode)) { job.state = 'cancelled'; job.message = '卸载已取消，应用仍在安装清单中。' }
      else if (job.execution?.launchError || (job.execution?.exitCode != null && ![0, 3010, 1641].includes(job.execution.exitCode))) { job.state = 'failed'; job.message = '卸载程序未完成，应用仍在安装清单中。' }
      else { job.state = 'unconfirmed'; job.message = job.restartRequired ? '卸载程序要求重启，安装登记仍在，尚不能确认完成。' : '卸载程序已返回，但安装登记仍在；可能尚未完成或已取消。完成向导后可重新检查。' }
    } catch { job.state = 'unconfirmed'; job.message = '卸载程序已返回，但暂时无法读取安装登记，请重新检查。' }
    if (job.state === 'removed' && job.plan.kind !== 'appx' && onRemoved && !job.historyId) {
      job.historyRecording ||= Promise.resolve().then(() => onRemoved(job)).then(id => { job.historyId = id; job.historyWarning = '' })
        .catch(() => { job.historyWarning = '卸载已完成，但未能保存残留检查记录。仍可在本窗口检查；关闭后可能无法再次核对。' })
        .finally(() => { job.historyRecording = null })
      await job.historyRecording
    }
  }
  async function execute(token, ownerId, { onSettled = () => {} } = {}) {
    prune()
    const prepared = pending.get(token)
    if (!prepared || prepared.ownerId !== ownerId || prepared.expires < now()) throw new Error('卸载确认已过期，请重新选择应用。')
    if (active) throw new Error('已有卸载正在进行。')
    pending.delete(token)
    active = token
    const preparation = { ownerId, controller: new AbortController() }
    preparing = preparation
    const checkPreparation = () => { if (preparation.controller.signal.aborted) throw Object.assign(Error('卸载前目录检查已停止，未启动卸载程序。'), { code: 'ABORT_ERR' }) }
    try {
      checkPreparation()
      const current = (await recordsFor(prepared.record)).find(record => sameRecord(prepared.record, record))
      if (!current || recordFingerprint(current) !== prepared.fingerprint) throw new Error('应用登记已经变化，请刷新后重新确认卸载。')
      const plan = await planUninstall(current, planOptions)
      if (prepared.plan.kind === 'registered-host' && JSON.stringify(prepared.plan) !== JSON.stringify(plan)) throw new Error('特殊卸载组件在确认后发生变化，请重新核对。')
      const baseline = captureResidue ? await captureResidue(current, { signal: preparation.controller.signal }).catch(error => {
        checkPreparation(); if (error.code === 'ABORT_ERR') throw error
        return { blocked: '卸载前快照未能保存，残留仅供查看。' }
      }) : null
      checkPreparation()
      if (captureResidue) {
        const latest = (await recordsFor(current)).find(record => sameRecord(current, record))
        if (!latest || recordFingerprint(latest) !== prepared.fingerprint) throw new Error('建立残留快照期间应用登记发生变化，请重新确认。')
        const latestPlan = await planUninstall(latest, planOptions)
        if (plan.kind === 'registered-host' && JSON.stringify(latestPlan) !== JSON.stringify(plan)) throw new Error('特殊卸载组件在建立快照期间发生变化，请重新核对。')
      }
      const currentStamp = await fingerprintExecutable(plan)
      checkPreparation()
      if (JSON.stringify(currentStamp) !== JSON.stringify(prepared.executableStamp)) throw new Error('卸载程序在确认后发生变化，请重新确认。')
      if (currentStamp) plan.executableHash = currentStamp.hash
      const job = { id: randomUUID(), ownerId, record: current, baseline, plan, state: 'running', message: plan.kind === 'appx' ? '正在卸载 Windows 应用包…' : '正在等待应用卸载程序完成…', expires: now() + 30 * 60 * 1000 }
      jobs.set(job.id, job)
      preparing = null
      active = job.id
      job.done = Promise.resolve().then(() => launch(plan)).then(result => { job.execution = result }).catch(() => { job.execution = { launchError: true } }).then(async () => {
        await inspectResult(job)
        job.expires = now() + 30 * 60 * 1000
        try { await onChanged(publicJob(job)) } catch {}
      }).finally(async () => {
        try { await onSettled() } finally { if (active === job.id) active = null }
      })
      return publicJob(job)
    } catch (error) { preparing = null; active = null; throw error }
  }
  async function status(id, ownerId, recheck = false) {
    prune()
    const job = jobs.get(id)
    if (!job || job.ownerId !== ownerId) throw new Error('没有找到本次卸载记录。')
    if (job.state !== 'running') await job.done
    if (recheck && job.state !== 'running') {
      await inspectResult(job)
      try { await onChanged(publicJob(job)) } catch {}
    }
    return publicJob(job)
  }
  async function remainder(id, ownerId, { signal } = {}) {
    const job = jobs.get(id)
    if (!job || job.ownerId !== ownerId || job.state !== 'removed') throw new Error('请先确认卸载已完成。')
    await job.done
    if (inspectResidue) return inspectResidue(job.record, job.baseline, ownerId, { restartRequired: job.restartRequired, signal })
    return inspectRemainder(job.record, await listRegisteredApps())
  }
  function cancelPreparation(ownerId) {
    if (!preparing || preparing.ownerId !== ownerId) return { stopped: false }
    preparing.controller.abort(); return { stopped: true }
  }
  return { prepare, execute, status, remainder, cancelPreparation, isBusy: () => Boolean(active) }
}

async function inspectRemainder(record, registered, { filesystem = fs, maxEntries = 5000, maxMs = 1500 } = {}) {
  const root = path.normalize(record.location || '')
  const key = normalize(root)
  if (!/^[a-z]:\\/i.test(root) || /^[a-z]:\\?$/i.test(root) || /\\(?:windows|windowsapps|\$recycle.bin|system volume information)(?:\\|$)/i.test(root) ||
      /^(?:program files(?: \(x86\))?|common files|programdata|users|appdata|local|roaming|desktop|downloads?|documents|apps|games|tools)$/i.test(path.basename(root)) || /^[a-z]:\\users\\[^\\]+$/i.test(root)) {
    return { state: 'skipped', message: '未能确认独立的安装目录，未检查共享目录。' }
  }
  if (registered.some(app => { const other = normalize(app.location); return other && (other === key || other.startsWith(key + '\\') || key.startsWith(other + '\\')) })) {
    return { state: 'skipped', message: '该位置仍被其他已登记应用使用，未作为卸载残留处理。' }
  }
  let stat
  try { stat = await filesystem.lstat(root) } catch (error) {
    return error.code === 'ENOENT' ? { state: 'none', message: '原安装目录已不存在。' } : { state: 'skipped', message: '原安装目录无法读取。' }
  }
  if (!stat.isDirectory() || stat.isSymbolicLink()) return { state: 'skipped', message: '原位置不是可独立检查的普通目录。' }
  const stack = [root], started = Date.now()
  let visited = 0, files = 0, bytes = 0, partial = false
  while (stack.length && visited < maxEntries && Date.now() - started < maxMs) {
    const directory = stack.pop()
    let entries
    try {
      const info = await filesystem.lstat(directory)
      if (info.isSymbolicLink() || !info.isDirectory()) { partial = true; continue }
      entries = await filesystem.readdir(directory, { withFileTypes: true })
    } catch { partial = true; continue }
    for (const entry of entries) {
      if (++visited > maxEntries || Date.now() - started >= maxMs) { partial = true; break }
      const target = path.join(directory, entry.name)
      try {
        const info = await filesystem.lstat(target)
        if (info.isSymbolicLink()) { partial = true; continue }
        if (info.isDirectory()) stack.push(target)
        else if (info.isFile()) { files++; bytes += info.size }
      } catch { partial = true }
    }
  }
  return { state: 'found', path: root, files, bytes, partial: partial || stack.length > 0,
    message: '原安装目录仍存在。它可能包含设置或个人数据，可打开位置核对。' }
}

module.exports = { splitArguments, quoteArgument, planUninstall, executePlan, findSelectedRecord, createApplicationUninstaller, inspectRemainder }
