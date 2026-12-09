const fs = require('node:fs/promises')
const path = require('node:path')
const { execFile } = require('node:child_process')
const { promisify } = require('node:util')
const { inspectPlainPath, prepareIgnoredExclusions, isIgnored } = require('./file-operation-guard')

const exec = promisify(execFile)
const SPECS = [
  { marker: 'package.json', folder: 'node_modules', type: 'node-dependencies', detail: '可从项目依赖清单重装；可能需要联网，也可能包含手动改动。' },
  { marker: 'package.json', config: /^next\.config\.[cm]?[jt]s$/i, folder: '.next', type: 'next-build', detail: 'Next.js 生成目录候选；核对构建设置后可重新生成。' },
  { marker: 'package.json', config: /^vite\.config\.[cm]?[jt]s$/i, folder: 'dist', type: 'vite-build', detail: 'Vite 的默认输出目录候选；核对构建设置和是否有手工文件。' },
  { marker: 'Cargo.toml', folder: 'target', type: 'rust-build', detail: 'Rust 默认编译输出候选；重新编译可能耗时。' }
]
const maybeStat = async p => {
  try { return await fs.lstat(p) } catch (error) { if (error.code === 'ENOENT') return null; throw error }
}

async function untrackedArtifact(root, folder, signal) {
  let dir = root
  while (!await maybeStat(path.join(dir, '.git'))) {
    const parent = path.dirname(dir)
    if (dir === parent) return true
    dir = parent
  }
  // Never resolve a project-supplied executable or run project scripts.
  const bases = process.platform === 'win32' ? [process.env.ProgramFiles, process.env['ProgramFiles(x86)']].filter(Boolean) : []
  const clients = bases.map(base => path.join(base, 'Git', 'cmd', 'git.exe'))
  const git = (await Promise.all(clients.map(async file => (await maybeStat(file))?.isFile() ? file : null))).find(Boolean)
  if (!git) return false
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^GIT_/i.test(key)))
  try {
    const { stdout } = await exec(git, ['--no-optional-locks', '-C', root, '-c', 'core.fsmonitor=false',
      '-c', 'core.hooksPath=NUL', 'ls-files', '-z', '--', folder],
    { env, cwd: path.dirname(git), windowsHide: true, timeout: 1000, maxBuffer: 16384, signal })
    return stdout.length === 0
  } catch {
    signal?.throwIfAborted()
    return false
  }
}

async function scanProjectArtifacts(root, { exclusions = [], signal, checkUntracked = untrackedArtifact, budgetMs = 2500 } = {}) {
  const ignored = prepareIgnoredExclusions(exclusions)
  const checked = await inspectPlainPath(root, ignored)
  if (!checked.stat.isDirectory() || path.dirname(checked.target) === checked.target) throw new Error('请选择具体项目的根目录，不能选择整个磁盘。')
  root = checked.target
  const deadline = Date.now() + budgetMs
  const rows = []
  let partial = false
  for (const spec of SPECS) {
    signal?.throwIfAborted()
    const marker = path.join(root, spec.marker)
    const directory = path.join(root, spec.folder)
    if (Date.now() >= deadline) { partial = true; break }
    if (isIgnored(marker, ignored) || isIgnored(directory, ignored) || !(await maybeStat(marker))?.isFile()) continue
    if (spec.config) {
      let matched = false
      let checkedEntries = 0
      for await (const entry of await fs.opendir(root)) {
        signal?.throwIfAborted()
        if (++checkedEntries > 400 || Date.now() >= deadline) { partial = true; break }
        if (entry.isFile() && spec.config.test(entry.name) && !isIgnored(path.join(root, entry.name), ignored)) { matched = true; break }
      }
      if (!matched) continue
    }
    const checkedDir = await inspectPlainPath(directory, ignored).catch(() => null)
    if (!checkedDir?.stat.isDirectory() || path.relative(root, checkedDir.target) !== spec.folder) continue
    if (!await checkUntracked(root, spec.folder, signal)) { partial = true; continue }
    let bytes = 0, fileCount = 0, visited = 0, nested = false, limited = false
    const queue = [directory]
    scan: while (queue.length) {
      const current = queue.shift()
      if (Date.now() >= deadline) { limited = true; break }
      let handle
      try { handle = await fs.opendir(current) } catch { limited = true; continue }
      for await (const entry of handle) {
        signal?.throwIfAborted()
        if (++visited > 3000 || Date.now() >= deadline) { limited = true; break scan }
        const target = path.join(current, entry.name)
        if (entry.name.toLowerCase() === '.git') { nested = true; break scan }
        if (isIgnored(target, ignored)) continue
        let stat
        try { stat = await fs.lstat(target) } catch { limited = true; continue }
        if (stat.isSymbolicLink()) { limited = true; continue }
        if (stat.isDirectory()) queue.push(target)
        else if (stat.isFile() && stat.nlink === 1) { bytes += stat.size; fileCount++ }
        else limited = true
      }
    }
    if (nested) { partial = true; continue }
    partial ||= limited
    if (fileCount > 0) rows.push({
      kind: 'project-artifact', type: spec.type, name: spec.folder, directory, bytes, fileCount, detail: spec.detail, partial: limited
    })
  }
  return { rows, partial }
}

module.exports = { scanProjectArtifacts }
