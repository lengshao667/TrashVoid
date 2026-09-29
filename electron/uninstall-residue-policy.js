const fs = require('node:fs/promises')
const path = require('node:path').win32
const { createHash } = require('node:crypto')
const normalize = value => path.normalize(String(value || '')).replace(/\\+$/, '').toLowerCase()
const inside = (target, root) => Boolean(root) && (normalize(target) === normalize(root) || normalize(target).startsWith(normalize(root) + '\\'))
const DATA_PARTS = /(?:^|\\)(?:user ?data|profiles?|settings?|config(?:uration)?s?|saves?|saved ?games|documents?|downloads?|backups?|workspaces?|projects?|mods?|plugins?|extensions?|licenses?|accounts?|data|steamapps|games|libraries|shared|个人|用户|配置|设置|存档|项目|备份|插件)(?:\\|$)/i
const PROGRAM_TYPES = new Set(['.exe', '.dll', '.node', '.pyd', '.mui', '.resources', '.pak', '.asar', '.wasm'])
const TEMP_TYPES = new Set(['.log', '.tmp', '.dmp'])
const RUN_KEYS = ['Software\\Microsoft\\Windows\\CurrentVersion\\Run', 'Software\\Microsoft\\Windows\\CurrentVersion\\RunOnce']
const APP_PATHS = 'Software\\Microsoft\\Windows\\CurrentVersion\\App Paths\\'

function rootProblem(record, registered = [], exclusions = [], { ignoreSelf = false, environment = process.env } = {}) {
  const root = record.location || ''
  if (record.source === 'appx' || record.packageFullName || record.systemComponent || record.nonRemovable) return '系统托管应用的残留由 Windows 管理。'
  if (!/^[a-z]:\\/i.test(root) || /[\0\r\n<>|?*]/.test(root) || /^[a-z]:\\?$/i.test(root)) return '未确认独立的本机安装目录。'
  const key = normalize(root)
  if (/\\(?:windows|windowsapps|common files|programdata|\$recycle.bin|system volume information|recovery)(?:\\|$)/i.test(key) ||
      /^[a-z]:\\(?:program files(?: \(x86\))?|users|apps|tools|games|downloads?|desktop|documents)$/i.test(key) ||
      /^[a-z]:\\users\\[^\\]+(?:\\appdata(?:\\(?:local|roaming)(?:\\programs)?)?)?$/i.test(key)) return '系统或共享目录不作为应用残留清理。'
  const personal = ['Desktop', 'Documents', 'Downloads', 'Pictures', 'Videos', 'Music', 'OneDrive'].map(name => path.join(environment.USERPROFILE || 'C:\\Users\\Default', name))
  if (personal.some(directory => inside(root, directory))) return '该安装位置位于个人资料范围，只供查看。'
  if (exclusions.some(item => inside(root, item.path))) return '该位置已加入忽略清单。'
  if (registered.some(app => !(ignoreSelf && app.registryKey === record.registryKey) && app.location &&
      (inside(root, app.location) || inside(app.location, root)))) return '该目录仍被已登记应用使用，不能作为独立残留清理。'
  return ''
}

function statStamp(stat) {
  return [stat.dev, stat.ino, stat.size, stat.mtimeMs, stat.ctimeMs, stat.birthtimeMs].map(value => String(value ?? ''))
}
const sameStamp = (a, b) => JSON.stringify(a) === JSON.stringify(b)

async function noLinks(target, { filesystem = fs, allowMissing = false } = {}) {
  if (!/^[a-z]:\\/i.test(target) || /[\0\r\n]/.test(target)) return false
  const absolute = path.resolve(target), root = path.parse(absolute).root
  const parts = absolute.slice(root.length).split('\\').filter(Boolean)
  let current = root
  for (let index = -1; index < parts.length; index++) {
    if (index >= 0) current = path.join(current, parts[index])
    try {
      const stat = await filesystem.lstat(current)
      if (stat.isSymbolicLink() || (index < parts.length - 1 && !stat.isDirectory())) return false
    } catch (error) { return allowMissing && error.code === 'ENOENT' }
  }
  return true
}

async function scanTree(root, { filesystem = fs, maxEntries = 4000, maxMs = 1500, now = Date.now } = {}) {
  const files = [], stack = [root], started = now()
  let visited = 0, partial = false
  try { await filesystem.lstat(root) } catch (error) { return { files, partial: error.code !== 'ENOENT', rootStamp: null, missing: error.code === 'ENOENT' } }
  if (!await noLinks(root, { filesystem })) return { files, partial: true, rootStamp: null }
  const rootStat = await filesystem.lstat(root)
  if (!rootStat.isDirectory()) return { files, partial: true, rootStamp: null }
  while (stack.length && visited < maxEntries && now() - started < maxMs) {
    const directory = stack.pop()
    try {
      if (!await noLinks(directory, { filesystem })) { partial = true; continue }
      for (const entry of await filesystem.readdir(directory, { withFileTypes: true })) {
        if (++visited > maxEntries || now() - started >= maxMs) { partial = true; break }
        const target = path.join(directory, entry.name)
        const stat = await filesystem.lstat(target)
        if (stat.isSymbolicLink()) { partial = true; continue }
        if (stat.isDirectory()) stack.push(target)
        else if (stat.isFile()) files.push({ path: target, bytes: stat.size, links: stat.nlink, stamp: statStamp(stat) })
      }
    } catch { partial = true }
  }
  return { files, partial: partial || stack.length > 0, rootStamp: [rootStat.dev, rootStat.ino, rootStat.birthtimeMs].map(String) }
}

function classifyFile(item, record, before, exclusions = []) {
  const relative = path.relative(record.location, item.path)
  if (!inside(item.path, record.location) || !relative || relative.startsWith('..')) return { selectable: false, reason: '无法确认文件归属。' }
  if (exclusions.some(rule => inside(item.path, rule.path))) return { selectable: false, reason: '已加入忽略清单。' }
  if (!before || !sameStamp(before.stamp, item.stamp)) return { selectable: false, reason: '卸载前未记录，或文件已经变化。' }
  if (item.links > 1) return { selectable: false, reason: '文件存在多个硬链接，可能被其他程序共用。' }
  if (DATA_PARTS.test(relative)) return { selectable: false, reason: '可能包含配置、账号、存档、插件或个人数据。' }
  const extension = path.extname(item.path).toLowerCase()
  if (TEMP_TYPES.has(extension)) return { selectable: true, reason: '原安装目录中未变化的日志或临时文件。' }
  if (PROGRAM_TYPES.has(extension)) return { selectable: true, reason: '原安装目录中未变化的程序文件；仍需确认不再使用。' }
  return { selectable: false, reason: '此类型可能保存用户数据，保留供查看。' }
}

function validRegistrySnapshot(snapshot) {
  if (!snapshot || snapshot.hive !== 'HKCU' || !['Registry32', 'Registry64'].includes(snapshot.view) || !Array.isArray(snapshot.values) || snapshot.values.length > 2 || !snapshot.values.length || snapshot.subKeys?.length) return false
  if (snapshot.values.some(value => typeof value.name !== 'string' || /[\0\r\n]/.test(value.name) || !['String', 'ExpandString'].includes(value.type) || typeof value.value !== 'string' || value.value.length > 8192)) return false
  if (snapshot.kind === 'registry-value') return RUN_KEYS.some(key => key.toLowerCase() === String(snapshot.key).toLowerCase()) && snapshot.values.length === 1 && Boolean(snapshot.values[0].name)
  if (snapshot.kind !== 'registry-key' || !String(snapshot.key).toLowerCase().startsWith(APP_PATHS.toLowerCase())) return false
  const leaf = String(snapshot.key).slice(APP_PATHS.length)
  return /^[^\\/:*?<>|\0\r\n]+\.exe$/i.test(leaf) && snapshot.values.some(value => value.name === '') && snapshot.values.every(value => ['', 'path'].includes(value.name.toLowerCase()))
}

function referenceTarget(snapshot, environment = process.env) {
  const value = snapshot?.values?.find(value => snapshot.kind === 'registry-value' || value.name === '')
  if (!value || !['String', 'ExpandString'].includes(value.type)) return ''
  const text = String(value.value).replace(/%([^%]+)%/g, (original, key) => Object.entries(environment).find(([name]) => name.toLowerCase() === key.toLowerCase())?.[1] || original).trim()
  const match = text.match(/^"([a-z]:\\[^"\r\n]+\.exe)"/i) || text.match(/^([a-z]:\\[^\r\n]*?\.exe)(?=\s|$)/i)
  return match ? path.normalize(match[1]) : ''
}

function registryFingerprint(snapshot) {
  return createHash('sha256').update(JSON.stringify({ kind: snapshot.kind, hive: snapshot.hive, view: snapshot.view, key: snapshot.key,
    values: [...snapshot.values].sort((a, b) => a.name.localeCompare(b.name)), subKeys: [...(snapshot.subKeys || [])].sort() })).digest('hex')
}

module.exports = { normalize, inside, rootProblem, statStamp, sameStamp, noLinks, scanTree, classifyFile, validRegistrySnapshot, referenceTarget, registryFingerprint, RUN_KEYS, APP_PATHS }
