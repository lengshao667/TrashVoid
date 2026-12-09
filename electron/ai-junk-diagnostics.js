const fs = require('node:fs/promises')
const path = require('node:path')
const { inspectPlainPath, prepareIgnoredExclusions } = require('./file-operation-guard')

const DAY = 86400000
const MIN_AGE_DAYS = 30
const MIN_BYTES = 1024 * 1024
const DUMP_NAME = /^[^\\/]+\.exe\.\d+\.dmp$/i
const ROTATED_LOG = /(?:[._-]20\d{2}[-_.]?\d{2}[-_.]?\d{2}(?:[-_.]?\d{2,6})?\.log|\.log\.[1-9]\d{0,2})$/i
const normalizeApp = name => String(name || '').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '')

async function scanDiagnosticCandidates({ environment = process.env, installedApps = [], exclusions = [], signal, now = Date.now() } = {}) {
  const ignored = prepareIgnoredExclusions(exclusions)
  const appKeys = new Set(installedApps.map(app => normalizeApp(app?.name)).filter(key => key.length >= 3))
  const found = []
  const deadline = Date.now() + 3000
  let checkedFiles = 0
  async function walk(dir, limit, visit) {
    signal?.throwIfAborted()
    if (Date.now() >= deadline) return
    let handle
    try {
      const checked = await inspectPlainPath(dir, ignored)
      if (!checked.stat.isDirectory()) return
      handle = await fs.opendir(checked.target)
    } catch { return }
    let visited = 0
    for await (const entry of handle) {
      signal?.throwIfAborted()
      if (++visited > limit || checkedFiles >= 600 || Date.now() >= deadline) break
      await visit(entry)
    }
  }
  async function collect(dir, scope, kind, pattern) {
    let bytes = 0
    let fileCount = 0
    await walk(dir, 300, async entry => {
      if (!entry.isFile() || !pattern.test(entry.name)) return
      checkedFiles++
      let stat
      try { ({ stat } = await inspectPlainPath(path.join(dir, entry.name), ignored)) } catch { return }
      if (!stat.isFile() || stat.nlink !== 1 || stat.size <= 0 || stat.mtimeMs > now - MIN_AGE_DAYS * DAY) return
      bytes += stat.size
      fileCount++
    })
    if (bytes >= MIN_BYTES) found.push({ kind, directory: dir, scope, bytes, fileCount })
  }
  for (const [key, scope] of [['LOCALAPPDATA', 'local'], ['APPDATA', 'roaming']]) {
    const root = environment[key]
    if (typeof root !== 'string' || !path.isAbsolute(root)) continue
    if (scope === 'local') await collect(path.join(root, 'CrashDumps'), scope, 'crash-dump', DUMP_NAME)
    let appsScanned = 0
    await walk(root, 300, async entry => {
      if (appsScanned >= 24 || !entry.isDirectory() || !appKeys.has(normalizeApp(entry.name))) return
      appsScanned++
      await collect(path.join(root, entry.name, 'Logs'), scope, 'rotated-log', ROTATED_LOG)
    })
  }
  return found.sort((a, b) => b.bytes - a.bytes).slice(0, 6).map((item, i) => ({ ...item, id: 'd' + (i + 1) }))
}

function diagnosticPromptLines(items) {
  if (!items.length) return []
  return [
    '本机也可能提供旧诊断文件、已核实的旧安装包或项目产物候选，仅供人工查看，不可加入规则或清理。仅按下列摘要为 d 或 r 开头的 id 排查看优先级。每项仅返回 {"id":"d1","priority":"review"} 或 {"id":"d1","priority":"later"}。勿填写 approve、路径或处理命令。把这些结果放进同一个 JSON 数组。',
    '崩溃转储留作排障，日志可能留有排障记录。优先级仅表示值得看，不表示能删。证据不足时用 later。',
    JSON.stringify(items.map(item => ({
      id: item.id, kind: item.kind, scope: item.scope,
      type: item.type, partial: item.partial || undefined,
      minimumAgeDays: item.kind === 'project-artifact' ? undefined : MIN_AGE_DAYS,
      sizeMB: Number((item.bytes / (1024 * 1024)).toFixed(1)), fileCount: item.fileCount
    })))
  ]
}

function prioritizeDiagnostics(items, verdicts) {
  const seen = new Map()
  for (const item of verdicts) {
    if (!item || typeof item.id !== 'string') continue
    seen.set(item.id, seen.has(item.id) ? null : item.priority === 'review' ? 'review' : item.priority === 'later' ? 'later' : null)
  }
  return items.map(item => ({ ...item, priority: seen.get(item.id) || '' }))
    .sort((a, b) => Number(b.priority === 'review') - Number(a.priority === 'review'))
}

module.exports = { scanDiagnosticCandidates, diagnosticPromptLines, prioritizeDiagnostics }
