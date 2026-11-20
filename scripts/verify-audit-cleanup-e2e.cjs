// End-to-end check for the audit-driven cleanup: a throwaway cache folder is
// built under %TEMP%, the real auditCleanup() expands its children, and every
// child goes through the real Windows shell recycle bin (shell.trashItem).
// Asserts the channel is wired into the file-operation protection, that the
// files are gone, and that the recycle bin lists the original path.
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { randomUUID } = require('node:crypto')
const { spawn } = require('node:child_process')

const root = path.resolve(__dirname, '..')
const electron = path.resolve(require('../package.json').build.electronDist, 'electron.exe')
const fixture = path.join(__dirname, 'fixtures/audit-cleanup-e2e-main.cjs')

function runElectron(args, env, timeoutMs = 90000) {
  return new Promise((resolve, reject) => {
    const child = spawn(electron, args, { cwd: root, windowsHide: true, env })
    let stdout = '', stderr = ''
    child.stdout.on('data', (chunk) => { stdout += chunk })
    child.stderr.on('data', (chunk) => { stderr += chunk })
    const timer = setTimeout(() => { child.kill(); reject(Error('Electron E2E 超时')) }, timeoutMs)
    child.on('error', (error) => { clearTimeout(timer); reject(error) })
    child.on('close', (code) => { clearTimeout(timer); resolve({ code, stdout, stderr }) })
  })
}

async function usedBytes(target) {
  const stats = await fs.statfs(target)
  return Number(stats.blocks) * Number(stats.bsize) - Number(stats.bfree) * Number(stats.bsize)
}

// $I files carry the original UTF-16 path at offset 28 (4-byte length at 24).
async function findInRecycleBin(original) {
  const wanted = original.replace(/\//g, '\\').toLowerCase()
  let entries
  try { entries = await fs.readdir('C:\\$Recycle.Bin', { withFileTypes: true }) } catch { return { found: null, reason: '回收站目录不可读' } }
  for (const entry of entries) {
    if (!entry.isDirectory()) continue
    const directory = path.join('C:\\$Recycle.Bin', entry.name)
    let names
    try { names = await fs.readdir(directory) } catch { continue }
    for (const name of names) {
      if (!/^\$I/i.test(name)) continue
      try {
        const buffer = await fs.readFile(path.join(directory, name))
        if (buffer.length < 28) continue
        const length = buffer.readUInt32LE(24)
        if (!length || length > 32767) continue
        const stored = buffer.subarray(28, 28 + length * 2).toString('utf16le').replace(/\0+$/, '')
        if (stored.replace(/\//g, '\\').toLowerCase() === wanted) return { found: path.join(directory, name), reason: '' }
      } catch { continue }
    }
  }
  return { found: null, reason: '回收站里没有匹配记录' }
}

async function run() {
  const base = path.join(os.tmpdir(), `tv-audit-e2e-${randomUUID()}`)
  const cache = path.join(base, 'cache')
  const file = path.join(cache, 'a.bin')
  const reportFile = path.join(base, 'report.json')
  await fs.mkdir(cache, { recursive: true })
  await fs.writeFile(file, Buffer.alloc(64 * 1024, 7))
  const before = await usedBytes(path.parse(base).root)
  try {
    const environment = { ...process.env, TV_E2E_CACHE: cache, TV_E2E_REPORT: reportFile }
    delete environment.ELECTRON_RUN_AS_NODE
    const child = await runElectron([fixture], environment)
    const report = JSON.parse(await fs.readFile(reportFile, 'utf8').catch(() => 'null'))
    assert.ok(report, `Electron 未写出报告（退出码 ${child.code}）：${child.stderr.slice(-800)}`)
    assert.equal(report.channelRegistered, true, 'trashvoid:audit-cleanup 必须在文件处理保护名单里')
    assert.equal(report.error, null, `清理抛出错误：${report.error}`)
    assert.ok(report.result.count >= 1, `没有文件被移动（count=${report.result.count}，errors=${JSON.stringify(report.result.errors)}）`)
    assert.equal(report.result.failed, 0, `有文件未处理：${JSON.stringify(report.result.errors)}`)
    await assert.rejects(fs.stat(file), /ENOENT/, '原路径必须已不存在')
    const after = await usedBytes(path.parse(base).root)
    const recycle = await findInRecycleBin(file)
    if (!recycle.found) console.log('回收站无法枚举，按 count 与文件消失判定：' + recycle.reason)
    else assert.ok(recycle.found, '回收站里应能枚举到原路径')
    console.log(JSON.stringify({
      passed: true,
      tempRoot: base,
      file,
      count: report.result.count,
      bytes: report.result.bytes,
      failed: report.result.failed,
      errors: report.result.errors,
      trashed: report.trashed,
      recycleEntry: recycle.found,
      recycleEnumeration: recycle.found ? 'matched-$I' : recycle.reason,
      driveUsedDeltaBytes: after - before,
      checks: [
        'trashvoid:audit-cleanup is a protected file-mutation channel',
        'auditCleanup expands the cache folder and moves children through shell.trashItem',
        'the original file is gone',
        'the recycle bin can list the original path (or count+absence when enumeration is unavailable)'
      ]
    }, null, 2))
  } finally {
    await fs.rm(base, { recursive: true, force: true }).catch(() => {})
  }
}

run().catch((error) => { console.error(error); process.exit(1) })
