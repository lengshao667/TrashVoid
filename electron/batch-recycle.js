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

function createBatchRecycler() {
  let child, lines, ready
  function close() {
    lines?.close()
    child?.stdin.end()
    child = null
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
    child.on('error', () => lines?.close())
    child.stdin.on('error', () => lines?.close())
    lines = createInterface({ input: child.stdout, crlfDelay: Infinity })
    const iterator = lines[Symbol.asyncIterator]()
    child.stdin.write(source.toString('base64') + '\n')
    if (await receive(iterator, 10000) !== 'ready') throw Error('Windows 批量回收入口无效。')
    return iterator
  }
  async function recycle(items) {
    ready ||= start().catch(() => { child?.kill(); close(); return null })
    const iterator = await ready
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
  }
  return { recycle, close }
}

module.exports = { createBatchRecycler }
