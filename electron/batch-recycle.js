const fs = require('node:fs/promises')
const path = require('node:path')
const { spawn } = require('node:child_process')
const { createInterface } = require('node:readline')

const worker = String.raw`
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Console]::InputEncoding = [Text.UTF8Encoding]::new($false)
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
$source = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String([Console]::ReadLine()))
Add-Type -TypeDefinition $source
[Console]::WriteLine('ready')
function Candidate($row) {
  $item = [TrashVoidBatchRecycle+Candidate]@{
    Path=$row.Path; Device=$row.Device; Index=$row.Index; ModifiedNs=$row.ModifiedNs
    ChangedNs=$row.ChangedNs; Size=$row.Size; Directory=$row.Directory -eq $true
  }
  if ($null -ne $row.Members) { $item.Members = @($row.Members | ForEach-Object { Candidate $_ }) }
  return $item
}
while ($null -ne ($line = [Console]::ReadLine())) {
  $data = ConvertFrom-Json $line
  $rows = @($data | ForEach-Object { Candidate $_ })
  [Console]::WriteLine((ConvertTo-Json -InputObject ([TrashVoidBatchRecycle]::Run($rows)) -Compress))
}
`

function createBatchRecycler({ idleMs = 0 } = {}) {
  let child, lines, ready, idleTimer, activeCalls = 0
  function setReferenced(value) {
    for (const handle of [child, child?.stdin, child?.stdout]) handle?.[value ? 'ref' : 'unref']?.()
  }
  function close() {
    clearTimeout(idleTimer)
    idleTimer = null
    lines?.close()
    lines = null
    child?.stdin.end()
    child = null
    ready = null
  }
  function scheduleIdle() {
    clearTimeout(idleTimer)
    idleTimer = null
    if (!idleMs || activeCalls > 0 || !child) return
    setReferenced(false)
    idleTimer = setTimeout(() => close(), idleMs)
    idleTimer.unref?.()
  }
  async function receive(iterator, timeoutMs) {
    let timer
    try {
      const result = await Promise.race([iterator.next(), new Promise((_, reject) => {
        timer = setTimeout(() => reject(Error('Windows 批量回收未能确认结果。')), timeoutMs)
      })])
      if (result.done) throw Error('Windows 批量回收进程提前结束。')
      return result.value
    } finally { clearTimeout(timer) }
  }
  async function start() {
    const win = process.env.SystemRoot
    if (!win || process.platform !== 'win32') return null
    const executable = path.join(win, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
    const source = await fs.readFile(path.join(__dirname, 'batch-recycle.cs'))
    child = spawn(executable, ['-NoProfile', '-NonInteractive', '-Sta', '-EncodedCommand', Buffer.from(worker, 'utf16le').toString('base64')], {
      windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'],
      env: { ...process.env, PSModulePath: path.join(path.dirname(executable), 'Modules') }
    })
    child.on('error', () => close())
    child.on('close', () => { if (child) close() })
    child.stdin.on('error', () => close())
    lines = createInterface({ input: child.stdout, crlfDelay: Infinity })
    const iterator = lines[Symbol.asyncIterator]()
    child.stdin.write(source.toString('base64') + '\n')
    if (await receive(iterator, 15000) !== 'ready') throw Error('Windows 批量回收入口无效。')
    return iterator
  }
  async function ensureReady() {
    clearTimeout(idleTimer)
    idleTimer = null
    if (child) setReferenced(true)
    ready ||= start().catch(() => { child?.kill(); close(); return null })
    return ready
  }
  let queue = Promise.resolve()
  function recycle(items) {
    const run = async () => {
      activeCalls += 1
      try {
        const iterator = await ensureReady()
        if (!iterator || !child) return null
        const encode = item => ({
          Path: item.path, Device: item.device, Index: item.index,
          ModifiedNs: item.modifiedNs, ChangedNs: item.changedNs, Size: item.bytes,
          Directory: item.directory === true, ...(item.members ? { Members: item.members.map(encode) } : {})
        })
        const rows = items.map(encode)
        try {
          child.stdin.write(JSON.stringify(rows) + '\n', 'utf8')
          const result = JSON.parse(await receive(iterator, 45000))
          if (!Array.isArray(result) || result.length !== rows.length || result.some(value => !['recycled', 'permission', 'unconfirmed'].includes(value))) {
            throw Error('Windows 批量回收返回了不完整的结果。')
          }
          return result
        } catch (error) {
          child?.kill()
          close()
          throw error
        }
      } finally {
        activeCalls = Math.max(0, activeCalls - 1)
        scheduleIdle()
      }
    }
    const next = queue.then(run, run)
    queue = next.catch(() => {})
    return next
  }
  function warmup() {
    if (process.platform !== 'win32') return
    ensureReady().then(() => scheduleIdle(), () => {})
  }
  return { recycle, close, warmup }
}

let sharedRecycler = null
function getSharedBatchRecycler() {
  if (!sharedRecycler) sharedRecycler = createBatchRecycler({ idleMs: 60000 })
  return sharedRecycler
}
function warmupBatchRecycler() {
  getSharedBatchRecycler().warmup()
}
function closeSharedBatchRecycler() {
  if (!sharedRecycler) return
  sharedRecycler.close()
  sharedRecycler = null
}

module.exports = { createBatchRecycler, getSharedBatchRecycler, warmupBatchRecycler, closeSharedBatchRecycler }
