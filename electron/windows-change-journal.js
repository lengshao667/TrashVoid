const fs = require('node:fs')
const path = require('node:path')
const { spawn } = require('node:child_process')

function createChangeJournal({ platform = process.platform, launch = spawn } = {}) {
  let child, output = '', id = 0, disposed = false
  const pending = new Map()
  function reference(active) { for (const stream of [child, child?.stdin, child?.stdout, child?.stderr]) stream?.[active ? 'ref' : 'unref']?.() }
  function stop(error = Error('文件同步已停止。')) {
    const previous = child; child = null; output = ''
    for (const entry of pending.values()) { clearTimeout(entry.timer); entry.reject(error) }
    pending.clear(); previous?.stdin.end(); previous?.kill()
  }
  function start() {
    if (child) return
    const script = fs.readFileSync(path.join(__dirname, 'windows-change-journal.ps1'), 'utf8')
    const executable = path.win32.join(process.env.SystemRoot || 'C:\\Windows', 'System32/WindowsPowerShell/v1.0/powershell.exe')
    const current = launch(executable, ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')], { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] })
    child = current; current.stdout.setEncoding('utf8'); current.stderr.resume()
    current.stdout.on('data', chunk => {
      if (child !== current) return
      output += chunk
      if (output.length > 4 * 1024 * 1024) { stop(Error('文件变更记录返回异常。')); return }
      let newline
      while ((newline = output.indexOf('\n')) >= 0) {
        const line = output.slice(0, newline); output = output.slice(newline + 1)
        let response
        try { response = JSON.parse(line) } catch { stop(Error('无法读取文件变更记录。')); return }
        const entry = pending.get(response.id)
        if (!entry) { stop(Error('文件变更响应不匹配。')); return }
        pending.delete(response.id); clearTimeout(entry.timer)
        if (response.error) entry.reject(Object.assign(Error(response.error), { code: 'EJOURNAL', nativeCode: response.code }))
        else entry.resolve(response.value)
      }
      if (!pending.size) reference(false)
    })
    const failed = () => { if (child === current) stop(Error('Windows 文件同步读取器已退出。')) }
    current.on('error', failed); current.on('close', failed); current.stdin.on('error', failed)
  }
  async function request(action, root, values = {}) {
    if (disposed || platform !== 'win32' || !/^[a-z]:\\$/i.test(root)) throw Object.assign(Error('此位置暂不支持文件变更同步。'), { code: 'EJOURNAL' })
    start(); reference(true)
    const requestId = ++id
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => stop(Error('文件变更读取超时，原记录已保留。')), 15000)
      pending.set(requestId, { timer, resolve, reject })
      child.stdin.write(JSON.stringify({ id: requestId, action, root, ...values }) + '\n')
    })
  }
  return {
    query: root => request('query', root),
    read: (root, point, start, end) => request('read', root, { journal: point.id, start, end }),
    resolve: (root, ids) => request('resolve', root, { ids }),
    dispose: () => { disposed = true; stop() }
  }
}
module.exports = { createChangeJournal }
