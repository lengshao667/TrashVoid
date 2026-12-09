const fs = require('node:fs/promises')
const path = require('node:path')
const { sameMetadata } = require('./identity-metadata')

const providers = Object.freeze({
  codex: { name: 'Codex' },
  custom: { name: '自定义助手' },
  doubao: { name: '豆包', install: '安装豆包 CLI（@bytedance/doubao-cli）并运行 doubao login' },
  workbuddy: { name: 'WorkBuddy', install: '安装 CodeBuddy CLI（@tencent-ai/codebuddy-code）并登录' },
  dsh: { name: 'DeepSeek Harness', install: '安装 DeepSeek Harness CLI（dsh）并配置 headless 的模型' },
  claude: { name: 'Claude Code', install: '安装 Claude Code 并运行 claude auth login' }
})

const pathDirs = () => (process.env.PATH || '').split(path.delimiter).filter(dir => path.isAbsolute(dir))
const fromPath = name => pathDirs().map(dir => path.join(dir, name))
const npmDirs = () => [...new Set([
  process.env.APPDATA && path.join(process.env.APPDATA, 'npm'),
  process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'pnpm', 'global', '5'),
  ...pathDirs()
].filter(Boolean))]
const fromNpm = (...parts) => npmDirs().map(dir => path.join(dir, 'node_modules', ...parts))

async function firstFile(candidates) {
  for (const candidate of candidates.filter(Boolean)) {
    if (await fs.stat(candidate).then(stat => stat.isFile(), () => false)) return candidate
  }
  return null
}

async function findProvider(id) {
  const local = process.env.LOCALAPPDATA
  const locations = {
    doubao: [local && path.join(local, 'doubao_cli', 'app', 'current', 'doubao.exe'), ...fromPath('doubao.exe')],
    workbuddy: fromPath('codebuddy.exe'),
    claude: [path.join(require('node:os').homedir(), '.local', 'bin', 'claude.exe'),
      ...fromNpm('@anthropic-ai', 'claude-code', 'bin', 'claude.exe'), ...fromPath('claude.exe')],
    dsh: fromPath('dsh.exe')
  }
  const executable = await firstFile(locations[id])
  if (executable) return { executable, prefix: [] }
  const npmScripts = {
    claude: ['@anthropic-ai', 'claude-code', 'cli.js'],
    dsh: ['@deepseek-ai', 'dsh', 'lib', 'bin.js'],
    workbuddy: ['@tencent-ai', 'codebuddy-code', 'bin', 'codebuddy']
  }
  if (npmScripts[id]) {
    const script = await firstFile(fromNpm(...npmScripts[id]))
    if (script) {
      const node = await firstFile(fromPath('node.exe'))
      if (!node) throw new Error('找不到 Node.js，请先安装 Node.js，再测试 ' + providers[id].name + '。')
      return { executable: node, prefix: [script] }
    }
  }
  throw new Error('请先' + providers[id].install + '，然后重试。')
}

function dshEntries(config) {
  const entries = new Map()
  for (const block of config.split(/(?=^- id: )/m)) {
    const match = /^- id: ([\w-]+)\r?\n/.exec(block)
    if (match) entries.set(match[1], {
      disabled: /^  disabled: true\s*$/m.test(block),
      name: /^  name: ['"]?([^'"\r\n]+)['"]?\s*$/m.exec(block)?.[1]
    })
  }
  return entries
}

let dshDefaults
const DSH_DEFAULTS_TTL_MS = 5 * 60 * 1000

async function dshCommandStamp(command) {
  if (!command) return null
  const files = [command.executable, ...command.prefix]
  try {
    return JSON.stringify(await Promise.all(files.map(async file => {
      const stat = await fs.stat(file, { bigint: true })
      if (!stat.isFile()) throw new Error('Expected a CLI file.')
      return [file, stat.dev, stat.ino, stat.ctimeNs, stat.mtimeNs, stat.size].map(String)
    })))
  } catch { return null }
}

async function prepareDsh(invoke, cwd, command) {
  const base = ['--profile', 'headless']
  const stamp = await dshCommandStamp(command)
  const saved = stamp && dshDefaults?.stamp === stamp && Date.now() < dshDefaults.expiresAt ? dshDefaults : null
  const defaults = saved?.entries || dshEntries(await invoke([...base, '--dump-default-config']))
  if (!defaults.has('headless-runner') || !defaults.has('tool-fs')) throw new Error('无法核对当前 DSH 的工具配置，请更新 DSH 后重试。')
  const disabled = [...defaults.keys()].filter(id =>
    /^(?:tool-(?!executor|result-pruner)|mcp|agent-instructions$)/.test(id))
  const patch = path.join(cwd, 'tools-disabled.yml')
  await fs.writeFile(patch, disabled.map(id => '- id: ' + id + '\n  disabled: true\n').join(''))
  const args = [...base, '--patch', patch]
  const active = dshEntries(await invoke([...args, '--dump-config']))
  if (!active.has('headless-runner') || disabled.some(id => active.get(id)?.disabled !== true) ||
      [...active].some(([id, entry]) => !entry.disabled && (!defaults.has(id) || entry.name !== defaults.get(id).name))) {
    if (saved && dshDefaults === saved) dshDefaults = null
    throw new Error('DSH 的 headless 配置包含无法核对的工具或插件，请使用官方默认 headless 配置。')
  }
  // Cache shipped defaults only. Always verify the effective config and patch before invoking the model.
  if (!saved && stamp) dshDefaults = { stamp, entries: defaults, expiresAt: Date.now() + DSH_DEFAULTS_TTL_MS }
  return [...args, '--permission-mode', 'read-only', '--approval-policy', 'never', '-']
}

const STANDARD_ROOT_MARKERS = [
  ['\\appdata\\roaming', 'AppData\\Roaming'],
  ['\\appdata\\locallow', 'AppData\\LocalLow'],
  ['\\appdata\\local', 'AppData\\Local'],
  ['\\program files (x86)', 'Program Files (x86)'],
  ['\\program files', 'Program Files'],
  ['\\programdata', 'ProgramData']
]
const EVIDENCE_CONFIG_EXT = /\.(?:json|ini|cfg|conf|xml|manifest|vdf|acf|toml|yaml|yml)$/i
const EVIDENCE_HIGH_SIGNAL_EXT = /\.(?:exe|dll|msi|json|ini|cfg|conf|xml|toml|yaml|yml|log|csv|pak|pck|asar|uasset|db|sqlite|sqlite3|sav|save|ushaderpreca|vdf|acf)$/i
const PURE_PLACEHOLDER_RE = /^<(?:uuid|hash|id|目录|用户|email)>$/i

function pathContext(targetPath, hiddenNames) {
  const { sanitizePublicSegment } = require('./ai-leftovers')
  const parent = path.dirname(path.win32.normalize(String(targetPath || '')))
  const lower = parent.toLowerCase()
  for (const [marker, label] of STANDARD_ROOT_MARKERS) {
    const idx = lower.indexOf(marker)
    if (idx === -1) continue
    const after = parent.slice(idx + marker.length).replace(/^\\+/, '')
    if (!after) return label
    const parts = after.split('\\').filter(Boolean)
    if (label === 'AppData\\Local' && /^temp$/i.test(parts[0])) return 'AppData\\Local\\Temp'
    const safeParts = parts.slice(0, 2).map(seg => sanitizePublicSegment(seg, hiddenNames)).filter(Boolean)
    return safeParts.length ? `${label}\\${safeParts.join('\\')}` : label
  }
  const home = (process.env.USERPROFILE || '').toLowerCase()
  if (home && lower.startsWith(home + '\\')) {
    const first = parent.slice(home.length + 1).split('\\')[0] || ''
    if (/^(?:downloads|documents|desktop|pictures|videos|music)$/i.test(first)) return first
  }
  return ''
}

async function fileEvidence(checked) {
  const { accountNames } = require('./ai-leftovers')
  const location = pathContext(checked.target, accountNames())
  const handle = await fs.open(checked.target, 'r')
  try {
    if (!sameMetadata(checked.stat, await handle.stat())) throw new Error('文件已变化，请重新选择。')
    const buffer = Buffer.alloc(Math.min(checked.stat.size, 16384))
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0)
    if (!sameMetadata(checked.stat, await handle.stat()) || !sameMetadata(checked.stat, await fs.lstat(checked.target))) {
      throw new Error('文件已变化，请重新选择。')
    }
    if (!bytesRead) return location ? { location } : undefined
    const sample = buffer.subarray(0, bytesRead)
    try {
      const decoded = new TextDecoder('utf-8', { fatal: true }).decode(sample, { stream: sample.length < checked.stat.size })
      if (decoded && !/[\x00-\x08\x0B\x0C\x0E-\x1F]/u.test(decoded)) {
        return location
          ? { location, textSample: decoded, partial: sample.length < checked.stat.size }
          : { textSample: decoded, partial: sample.length < checked.stat.size }
      }
    } catch { /* Non-text formats use a short header. */ }
    return location
      ? { location, headerHex: sample.subarray(0, 256).toString('hex') }
      : { headerHex: sample.subarray(0, 256).toString('hex') }
  } finally { await handle.close() }
}

async function folderEvidence(checked) {
  const { extractProductClues, accountNames, sanitizePublicSegment } = require('./ai-leftovers')
  const hiddenNames = accountNames()
  const root = checked.target
  const location = pathContext(root, hiddenNames)
  const subfolders = []
  const seenSubfolders = new Set()
  const placeholderSubfolders = []
  const priorityFiles = []
  const otherFiles = []
  const seenFiles = new Set()
  const extCounts = new Map()
  const configCandidates = []
  const queue = [{ dir: root, prefix: '', depth: 0 }]
  let visited = 0
  while (queue.length && visited < 240) {
    const current = queue.shift()
    let entries = []
    try { entries = await fs.readdir(current.dir, { withFileTypes: true }) } catch { continue }
    let perDir = 0
    let placeholderDescends = 0
    for (const entry of entries) {
      if (++visited > 240 || ++perDir > 32) break
      if (entry.isSymbolicLink()) continue
      const safeName = sanitizePublicSegment(entry.name, hiddenNames)
      if (!safeName) continue
      const rel = current.prefix ? `${current.prefix}/${safeName}` : safeName
      const isPlaceholder = PURE_PLACEHOLDER_RE.test(safeName)
      if (entry.isDirectory()) {
        if (isPlaceholder) {
          if (!placeholderSubfolders.length) placeholderSubfolders.push(rel)
          if (current.depth < 2 && placeholderDescends < 2 && queue.length < 24) {
            placeholderDescends++
            queue.push({ dir: path.join(current.dir, entry.name), prefix: rel, depth: current.depth + 1 })
          }
        } else {
          const key = rel.toLowerCase()
          if (!seenSubfolders.has(key) && subfolders.length < 12) {
            seenSubfolders.add(key)
            subfolders.push(rel)
          }
          if (current.depth < 2 && queue.length < 24) {
            queue.push({ dir: path.join(current.dir, entry.name), prefix: rel, depth: current.depth + 1 })
          }
        }
      } else if (entry.isFile()) {
        const ext = path.extname(entry.name).toLowerCase()
        if (ext && ext.length <= 16) extCounts.set(ext, (extCounts.get(ext) || 0) + 1)
        const key = rel.toLowerCase()
        if (!seenFiles.has(key)) {
          seenFiles.add(key)
          if (EVIDENCE_HIGH_SIGNAL_EXT.test(entry.name)) {
            if (priorityFiles.length < 16) priorityFiles.push(rel)
          } else if (otherFiles.length < 16) {
            otherFiles.push(rel)
          }
        }
        if (EVIDENCE_CONFIG_EXT.test(entry.name) && configCandidates.length < 8) {
          configCandidates.push(path.join(current.dir, entry.name))
        }
      }
    }
  }
  const finalSubfolders = subfolders.length ? subfolders : placeholderSubfolders
  const sampleFiles = [...priorityFiles, ...otherFiles].slice(0, 14)
  const topExtensions = [...extCounts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 6).map(([ext]) => ext)
  const measuredFiles = []
  for (const filePath of configCandidates) {
    try {
      const stat = await fs.lstat(filePath)
      if (stat.isFile() && !stat.isSymbolicLink() && stat.size > 0 && stat.size <= 256 * 1024) {
        measuredFiles.push({ path: filePath, name: path.basename(filePath), bytes: stat.size })
      }
    } catch {}
  }
  const productClues = await extractProductClues(root, measuredFiles, fs, hiddenNames).catch(() => [])
  const evidence = {}
  if (location) evidence.location = location
  if (finalSubfolders.length) evidence.subfolders = finalSubfolders
  if (sampleFiles.length) evidence.sampleFiles = sampleFiles
  if (topExtensions.length) evidence.topExtensions = topExtensions
  if (productClues.length) evidence.productClues = productClues
  return Object.keys(evidence).length ? evidence : undefined
}

function parseDoubaoOutput(raw) {
  const trimmed = String(raw || '').trim()
  if (!trimmed) return { text: '', sessionId: '' }
  try {
    const parsed = JSON.parse(trimmed)
    const body = parsed?.result && typeof parsed.result === 'object' ? parsed.result : parsed
    const text = String(body?.text ?? body?.response ?? body?.content ?? body?.message ?? '').trim()
    const sessionId = String(body?.session_id ?? body?.sessionId ?? parsed?.session_id ?? parsed?.sessionId ?? '').trim()
    if (text) return { text, sessionId }
  } catch {}
  return { text: trimmed, sessionId: '' }
}

async function runProvider(id, { invoke, cwd, input, command, sessionId = '', ephemeral = false, onSessionId = () => {} }) {
  const common = ['--tools', '', '--strict-mcp-config', '--setting-sources', '', '--no-session-persistence']
  const errorPattern = /(?:^|\n)\s*(?:(?:dsh:\s*)?MISSING_CREDENTIAL|login_required|error:.*not logged in|未登录|请先登录)/i
  if (id === 'doubao') {
    const buildArgs = resumeId => resumeId
      ? ['-C', cwd, '--resume', resumeId, '-p', '-', '--permission-mode', 'ask_always', '--output-format', 'json']
      : ['-C', cwd, '-p', '-', '--permission-mode', 'ask_always', '--output-format', 'json']
    let output
    if (!ephemeral && sessionId) {
      try { output = await invoke(buildArgs(sessionId), input) }
      catch {
        onSessionId('')
        output = await invoke(buildArgs(''), input)
      }
    } else {
      output = await invoke(buildArgs(''), input)
    }
    if (errorPattern.test(output)) throw new Error('请先' + providers[id].install + '，然后重试。')
    const parsed = parseDoubaoOutput(output)
    if (!ephemeral && parsed.sessionId) onSessionId(parsed.sessionId)
    return parsed.text
  }
  const commands = {
    workbuddy: () => ['-p', ...common, '--output-format', 'text'],
    claude: () => ['-p', ...common, '--disable-slash-commands', '--output-format', 'text'],
    dsh: () => prepareDsh(invoke, cwd, command)
  }
  const args = await commands[id]()
  const output = await invoke(args, input)
  if (errorPattern.test(output)) throw new Error('请先' + providers[id].install + '，然后重试。')
  return output.trim()
}

module.exports = { providers, findProvider, runProvider, fileEvidence, folderEvidence }
