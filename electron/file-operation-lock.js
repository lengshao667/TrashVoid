const path = require('node:path')
const { randomUUID } = require('node:crypto')
const { spawn } = require('node:child_process')

const FILE_MUTATION_CHANNELS = new Map([
  ['trashvoid:clear-scan-records', '清除扫描记录'],
  ['trashvoid:maintain-records', '整理过期记录'],
  ['trashvoid:cleanup-indexed', '清理'],
  ['trashvoid:trash-old-installers', '清理旧安装包'],
  ['trashvoid:cleanup', '清理'], ['trashvoid:audit-cleanup', '清理'], ['trashvoid:trash-inspected-file', '删除文件'],
  ['trashvoid:trash-search', '删除文件'], ['trashvoid:trash-large-file', '删除大文件'],
  ['trashvoid:trash-duplicates', '清理重复文件'],
  ['trashvoid:empty-recycle-bin', '清理回收站'], ['trashvoid:restore-last-cleanup', '恢复文件'],
  ['trashvoid:restore-recycle-bundle', '恢复分类回收包'],
  ['trashvoid:restore-recycle-file', '恢复普通回收文件'],
  ['trashvoid:clean-uninstall-residue', '清理卸载残留'], ['trashvoid:restore-uninstall-residue', '恢复卸载残留'],
  ['trashvoid:apply-rule-update', '更新清理规则'], ['trashvoid:rollback-rule-update', '恢复清理规则'],
  ['trashvoid:add-cleanup-exclusion', '更新忽略清单'], ['trashvoid:add-cleanup-exclusions', '更新忽略清单'],
  ['trashvoid:ignore-cleanup-selection', '更新忽略清单'], ['trashvoid:remove-cleanup-exclusion', '更新忽略清单']
])
function operationError(code) {
  const error = Error(code === 'TV_OPERATION_BUSY'
    ? '当前有清理、恢复或卸载正在进行，请完成后再试。'
    : '文件处理保护暂时不可用，请完成当前操作后关闭 TV，再重新打开；不会开始新的文件处理。')
  error.code = code
  return error
}

// A Windows handle, not a "lock file exists" test: closing/crashing releases the
// handle. The bounded owner record also protects a still-live TV if its helper dies.
const LEASE_SCRIPT = String.raw`
$ErrorActionPreference = 'Stop'
$tvStream = $null; $tvOwned = $false; $tvRelease = $false
try {
  $tvPath = [IO.Path]::GetFullPath($env:TV_FILE_OPERATION_LOCK)
  $tvCursor = $tvPath
  while ($tvCursor) {
    if ([IO.File]::Exists($tvCursor) -or [IO.Directory]::Exists($tvCursor)) {
      if ([IO.File]::GetAttributes($tvCursor) -band [IO.FileAttributes]::ReparsePoint) { throw 'linked path' }
    }
    $tvNext = [IO.Path]::GetDirectoryName($tvCursor)
    if ($tvNext -eq $tvCursor) { break }; $tvCursor = $tvNext
  }
  [IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($tvPath)) | Out-Null
  $tvStream = [IO.File]::Open($tvPath, [IO.FileMode]::OpenOrCreate, [IO.FileAccess]::ReadWrite, [IO.FileShare]::None)
  if ($tvStream.Length -gt 256) { throw 'invalid ownership record' }
  $tvBytes = New-Object byte[] ([int]$tvStream.Length)
  if ($tvBytes.Length) { [void]$tvStream.Read($tvBytes, 0, $tvBytes.Length) }
  $tvRecord = [Text.Encoding]::ASCII.GetString($tvBytes)
  if ($tvRecord.Length) {
    if ($tvRecord -notmatch '^TrashVoid-file-operations-v1:([0-9]{1,10}):([0-9]{1,19}):([a-f0-9-]{36})$') { throw 'invalid ownership record' }
    $tvStartTicks = [long]$Matches[2]
    $tvOwnerAlive = $false
    try {
      $tvOwner = [Diagnostics.Process]::GetProcessById([int]$Matches[1])
      try { $tvOwnerAlive = -not $tvOwner.HasExited -and $tvOwner.StartTime.ToUniversalTime().Ticks -eq $tvStartTicks } finally { $tvOwner.Dispose() }
    } catch [ArgumentException] { }
    if ($tvOwnerAlive) { [Console]::Out.WriteLine('busy'); return }
  }
  $tvCaller = [Diagnostics.Process]::GetProcessById([int]$env:TV_FILE_OPERATION_PID)
  try { $tvCallerTicks = $tvCaller.StartTime.ToUniversalTime().Ticks } finally { $tvCaller.Dispose() }
  $tvIdentity = 'TrashVoid-file-operations-v1:' + $env:TV_FILE_OPERATION_PID + ':' + $tvCallerTicks + ':' + $env:TV_FILE_OPERATION_NONCE
  $tvBytes = [Text.Encoding]::ASCII.GetBytes($tvIdentity)
  $tvStream.SetLength(0); $tvStream.Position = 0
  $tvStream.Write($tvBytes, 0, $tvBytes.Length); $tvStream.Flush()
  $tvOwned = $true
  [Console]::Out.WriteLine('locked'); [Console]::Out.Flush()
  $tvRelease = [Console]::ReadLine() -eq 'release'
} catch {
  $tvCode = $_.Exception.GetBaseException().HResult -band 65535
  if ($tvCode -eq 32 -or $tvCode -eq 33) { [Console]::Out.WriteLine('busy') }
  else { [Console]::Out.WriteLine('error') }
} finally {
  if ($tvStream) {
    try {
      if ($tvOwned -and $tvRelease) { $tvStream.SetLength(0); $tvStream.Flush() }
    } catch { $tvRelease = $false }
    finally { $tvStream.Dispose() }
    if ($tvOwned -and $tvRelease) { [Console]::Out.WriteLine('released') }
  }
}
`

function acquireWindowsFileLease(filename, { timeoutMs = 10000 } = {}) {
  if (process.platform !== 'win32' || !path.isAbsolute(filename) || filename.includes('\0')) {
    return Promise.reject(operationError('TV_OPERATION_LOCK_UNAVAILABLE'))
  }
  return new Promise((resolve, reject) => {
    const executable = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32/WindowsPowerShell/v1.0/powershell.exe')
    const child = spawn(executable, ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(LEASE_SCRIPT, 'utf16le').toString('base64')], {
      windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'],
      env: { ...process.env, TV_FILE_OPERATION_LOCK: filename, TV_FILE_OPERATION_PID: String(process.pid), TV_FILE_OPERATION_NONCE: randomUUID() }
    })
    let buffer = '', ready = false, settled = false, released = false, releasePromise
    let finishClose
    const closed = new Promise(done => { finishClose = done })
    const stop = code => {
      if (settled) return
      settled = true; clearTimeout(timer)
      child.kill()
      closed.then(() => reject(operationError(code)))
    }
    const timer = setTimeout(() => stop('TV_OPERATION_LOCK_UNAVAILABLE'), timeoutMs)
    child.stdin.on('error', () => {})
    child.stderr.on('data', () => {})
    child.on('error', () => stop('TV_OPERATION_LOCK_UNAVAILABLE'))
    child.on('close', () => {
      finishClose()
      if (!settled) stop('TV_OPERATION_LOCK_UNAVAILABLE')
    })
    child.stdout.on('data', chunk => {
      buffer += chunk.toString('utf8')
      if (buffer.length > 2048) return stop('TV_OPERATION_LOCK_UNAVAILABLE')
      let newline
      while ((newline = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, newline).trim(); buffer = buffer.slice(newline + 1)
        if (!settled) {
          if (line !== 'locked') return stop(line === 'busy' ? 'TV_OPERATION_BUSY' : 'TV_OPERATION_LOCK_UNAVAILABLE')
          settled = true; ready = true; clearTimeout(timer)
          resolve({ helperPid: child.pid, isHeld: () => ready && !released && child.exitCode === null && child.signalCode === null,
            release() {
              return releasePromise ||= (async () => {
                if (child.exitCode !== null || child.signalCode !== null) throw operationError('TV_OPERATION_LOCK_UNAVAILABLE')
                child.stdin.end('release\n')
                const timeout = setTimeout(() => child.kill(), 5000)
                try { await closed; if (!released || child.exitCode !== 0) throw operationError('TV_OPERATION_LOCK_UNAVAILABLE') }
                finally { clearTimeout(timeout) }
              })()
            } })
        } else if (line === 'released') released = true
      }
    })
  })
}

function createFileOperationGate({ directory, filename = 'file-operations.lock', acquireLease = acquireWindowsFileLease }) {
  if (!/^[a-z-]+\.lock$/.test(filename)) throw Error('Invalid internal operation lock name')
  let active = null, poisoned = false
  async function acquire() {
    if (active) throw operationError('TV_OPERATION_BUSY')
    if (poisoned) throw operationError('TV_OPERATION_LOCK_UNAVAILABLE')
    const owner = {}; active = owner
    let lease
    try {
      const root = typeof directory === 'function' ? directory() : directory
      if (!path.isAbsolute(root || '')) throw operationError('TV_OPERATION_LOCK_UNAVAILABLE')
      lease = await acquireLease(path.join(root, filename))
      if (!lease.isHeld()) throw operationError('TV_OPERATION_LOCK_UNAVAILABLE')
    } catch (error) {
      if (lease) await lease.release().catch(() => {})
      active = null
      if (error.code !== 'TV_OPERATION_BUSY') poisoned = true
      throw error
    }
    owner.lease = lease
    let finished
    return () => finished ||= (async () => {
      try { await lease.release() } catch { poisoned = true }
      finally { if (active === owner) active = null }
    })()
  }
  function assertHeld() {
    if (!active?.lease?.isHeld()) { poisoned = true; throw operationError('TV_OPERATION_LOCK_UNAVAILABLE') }
  }
  async function run(task) {
    const release = await acquire()
    try { assertHeld(); return await task() } finally { await release() }
  }
  return { acquire, run, assertHeld, busy: () => Boolean(active), healthy: () => !poisoned }
}

module.exports = { FILE_MUTATION_CHANNELS, acquireWindowsFileLease, createFileOperationGate, operationError }
