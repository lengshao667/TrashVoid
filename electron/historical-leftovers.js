const fs = require('node:fs/promises')
const path = require('node:path').win32
const { createHash } = require('node:crypto')
const { software } = require('./file-knowledge')
const { normalize, inside, noLinks, scanTree } = require('./uninstall-residue-policy')
const { inspectStoragePath } = require('./file-storage-state')
const { storageContext } = require('./cloud-storage')

const productKey = value => String(value || '').toLowerCase().replace(/\b(?:v?\d+(?:\.\d+)*|x64|x86|64-bit|32-bit)\b/g, '').replace(/[^a-z\u4e00-\u9fff]+/g, '')
function sameProduct(a, b) {
  const left = productKey(a), right = productKey(b)
  return Boolean(left && right) && (left === right || (Math.min(left.length, right.length) >= 4 && (left.includes(right) || right.includes(left))))
}
function ownerInstalled(owner, registered, catalogue = software) {
  const aliases = catalogue.filter(([, name]) => name === owner).map(([token]) => token)
  return registered.some(app => sameProduct(app.name, owner) || aliases.some(alias => sameProduct(app.name, path.basename(alias)) ||
    (app.location && ('\\' + normalize(app.location) + '\\').includes('\\' + alias.toLowerCase() + '\\'))))
}
function historyInstalled(record, registered) {
  return registered.some(app => (record.registryKey && app.registryKey === record.registryKey) || sameProduct(app.name, record.name) ||
    (record.location && app.location && (inside(record.location, app.location) || inside(app.location, record.location))))
}

function indexedWalkingFilesystem(indexed, fallback = fs) {
  const whenMissing = (error, run) => {
    if (error && error.code === 'ENOENT') return run()
    throw error
  }
  return {
    lstat: (target, options) => indexed.lstat(target, options).catch(error => whenMissing(error, () => fallback.lstat(target, options))),
    stat: (target, options) => indexed.stat(target, options).catch(error => whenMissing(error, () => fallback.stat(target, options))),
    readdir: (target, options) => indexed.readdir(target, options).catch(error => whenMissing(error, () => fallback.readdir(target, options)))
  }
}

// A drive root normalizes to "c:" and then fails the drive-absolute check, so
// keep the separator that keeps it addressable.
function rootPath(value) {
  const trimmed = String(value || '').trim()
  if (!/^[a-z]:\\/i.test(trimmed)) return ''
  const absolute = path.resolve(trimmed).replace(/\\+$/, '')
  return /^[a-z]:$/i.test(absolute) ? absolute + '\\' : normalize(absolute)
}

// Leftovers live in the per-user and machine-wide data folders. Walking a whole
// drive spends the budget inside Windows and Program Files and never reaches
// them, so a drive scope expands to the locations that actually hold them.
const PROFILE_ROOT_NAMES = ['Roaming', 'Local', 'LocalLow']
const RECENT_USE_MS = 2 * 24 * 60 * 60 * 1000

// Program Files entries that still contain binaries belong to working installs
// whose registry entry we could not read, so they are not reported as leftovers.
const PROGRAM_FILE = /\.(?:exe|dll|node|pyd|sys|msi|mui|scr|cpl)$/i
async function holdsProgramFiles(directory, filesystem) {
  try {
    const entries = await filesystem.readdir(directory, { withFileTypes: true })
    return entries.some(entry => entry.isFile() && PROGRAM_FILE.test(entry.name))
  } catch { return true }
}
function scopeRoots(scope, environment = process.env) {
  const expanded = []
  for (const value of scope) {
    const root = rootPath(value)
    if (!root) continue
    if (!/^[a-z]:\\$/i.test(root)) { expanded.push(root); continue }
    const profile = String(environment.USERPROFILE || '')
    if (profile.toLowerCase().startsWith(root.toLowerCase())) {
      for (const name of PROFILE_ROOT_NAMES) expanded.push(rootPath(path.join(profile, 'AppData', name)))
    }
    for (const name of ['ProgramData', 'Program Files', 'Program Files (x86)']) expanded.push(rootPath(path.join(root, name)))
  }
  return [...new Set(expanded.filter(Boolean))]
}

function multiDriveStandardRoots(primaryScope, drives = [], environment = process.env) {
  const base = scopeRoots(primaryScope, environment)
  const seen = new Set(base.map(normalize))
  for (const rawDrive of drives || []) {
    const driveRoot = rootPath(rawDrive)
    if (!driveRoot || !/^[a-z]:\\$/i.test(driveRoot)) continue
    for (const folder of ['ProgramData', 'Program Files', 'Program Files (x86)']) {
      const candidate = rootPath(path.join(driveRoot, folder))
      if (!candidate) continue
      const key = normalize(candidate)
      if (!seen.has(key)) {
        seen.add(key)
        base.push(candidate)
      }
    }
  }
  return base
}

function deepScopeRoots(scope, environment = process.env) {
  const driveRoots = scope.map(rootPath).filter(root => /^[a-z]:\\$/i.test(root))
  // Cover standard locations first across volumes, then custom locations via breadth-first traversal.
  const explicitAppData = [environment.APPDATA, environment.LOCALAPPDATA, environment.PROGRAMDATA]
    .map(rootPath).filter(root => root && driveRoots.some(drive => root.toLowerCase().startsWith(drive.toLowerCase())))
  return [...new Set([...scopeRoots(scope, environment), ...explicitAppData, ...driveRoots])]
}

const DEEP_SKIP = /^(?:windows|windowsapps|users|program files(?: \(x86\))?|programdata|\$recycle\.bin|system volume information|recovery|documents|downloads?|desktop|pictures|videos|music|node_modules|\.git|onedrive.*|\.trashvoid-delivery)$/i
const DEEP_APPDATA_SKIP = /^(?:temp|common files|microsoft\.windows\..+)$/i

async function findHistoricalLeftovers({ registered, tracked = [], exclusions = [], environment = process.env, filesystem = fs,
  catalogue = software, now = Date.now, maxMs = 8000, maxDirectories = 3000, maxCandidates = 100, storageProbe = inspectStoragePath, roots: selectedRoots, signal, measureDirectory = null, deep = false } = {}) {
  const check = () => { if (signal?.aborted) throw Object.assign(Error('旧目录检查已停止。'), { code: 'ABORT_ERR' }) }
  check()
  const shared = deep ? null : require('./unified-runtime').unifiedRuntime()
  if (shared && filesystem === fs) {
    const volume = shared.rootFor(selectedRoots?.[0] || environment.APPDATA || environment.LOCALAPPDATA)
    const indexed = await shared.filesystem(volume)
    const walkingFs = indexedWalkingFilesystem(indexed)
    // Snapshots only hold the scanned roots, so ancestors and sibling folders
    // outside them fall back to the real filesystem instead of vanishing.
    // For directories present in the snapshot, aggregate sizes directly in SQLite
    // instead of re-walking every file and re-probing storage per entry.
    const measureIndexed = async directory => {
      if (!await noLinks(directory, { filesystem: walkingFs, storageProbe })) return { ok: false, partial: true }
      try {
        const result = await shared.read(volume, reader => {
          const stat = reader.stat(directory)
          if (!stat.isDirectory()) return null
          return reader.measure(directory)
        })
        if (result) return { ok: true, bytes: result.bytes, partial: result.partial }
      } catch (error) {
        if (error?.code !== 'ENOENT') throw error
      }
      return null
    }
    try { return await findHistoricalLeftovers({ registered, tracked, environment, catalogue, now, exclusions,
      maxMs: 15000, maxDirectories: 3000, maxCandidates: Infinity, filesystem: walkingFs, storageProbe, roots: selectedRoots, signal, measureDirectory: measureIndexed }) }
    finally { indexed.close() }
  }
  if (!Array.isArray(registered)) throw new Error('安装清单未完整读取，本次没有判定卸载残留。')
  const selected = selectedRoots || [environment.APPDATA, environment.LOCALAPPDATA, environment.PROGRAMDATA]
  const roots = deep ? deepScopeRoots(selected, environment) : scopeRoots(selected, environment)
  const rules = [...catalogue].sort((a, b) => b[0].length - a[0].length)
  const items = [], seen = new Set(), warnings = [], start = now()
  const rootKeys = new Set(roots.map(normalize))
  const excluded = directory => exclusions.some(rule => inside(directory, rule.path))
  const fromHistory = directory => tracked.some(record => inside(directory, record.record.location))
  const registeredLocations = registered.map(app => app.location).filter(Boolean)
  const installedHere = directory => registeredLocations.some(location => inside(directory, location))
  const enclosesInstalled = directory => registeredLocations.some(location => inside(location, directory))
  let checked = 0, partial = false
  const exhausted = () => checked >= maxDirectories || items.length >= maxCandidates || now() - start >= maxMs
  const queues = deep && roots.length ? [roots.map(root => ({ target: root, depth: 0, root }))] : roots.map(root => [{ target: root, depth: 0, root }])
  for (const stack of queues) {
    let cursor = 0
    const pending = () => deep ? cursor < stack.length : stack.length > 0
    while (pending() && !exhausted()) {
      check()
      const { target, depth, root } = deep ? stack[cursor++] : stack.pop()
      if (deep) {
        if (excluded(target) || fromHistory(target) || installedHere(target) || storageContext(target)) continue
        // Release already processed queue entries on long scans.
        if (cursor >= 4096) { stack.splice(0, cursor); cursor = 0 }
        if (depth === 0) {
          try { await filesystem.lstat(target) } catch (error) { if (error?.code !== 'ENOENT') partial = true; continue }
        }
      }
      if (!await noLinks(target, { filesystem, storageProbe })) { partial = true; continue }
      let entries
      try { entries = await filesystem.readdir(target, { withFileTypes: true }) }
      catch { partial = true; continue }
      for (const entry of entries) {
        check()
        if (checked && checked % 128 === 0) await new Promise(resolve => setImmediate(resolve))
        if (exhausted()) { partial = true; break }
        const directory = path.join(target, entry.name)
        checked++
        if (deep && typeof entry.isDirectory === 'function' && !entry.isDirectory() && !entry.isSymbolicLink()) continue
        if (deep && (rootKeys.has(normalize(directory)) || DEEP_SKIP.test(entry.name) || DEEP_APPDATA_SKIP.test(entry.name) ||
            excluded(directory) || fromHistory(directory) || installedHere(directory) || storageContext(directory))) continue
        let stat
        try { stat = await filesystem.lstat(directory) } catch { partial = true; continue }
        if (stat.isSymbolicLink()) { partial = true; continue }
        if (!stat.isDirectory() || excluded(directory) || fromHistory(directory) || installedHere(directory)) continue
        const containsLiveInstall = enclosesInstalled(directory)
        if (containsLiveInstall && !deep) continue
        const relative = path.relative(root, directory).toLowerCase()
        const known = !containsLiveInstall && rules.find(([token]) => relative === token.toLowerCase() || relative.endsWith('\\' + token.toLowerCase()))
        const recorded = !containsLiveInstall && !known && tracked.find(record => deep
          ? Boolean(productKey(entry.name)) && productKey(entry.name) === productKey(record.record.name)
          : sameProduct(entry.name, record.record.name))
        const match = known || (recorded ? [entry.name, recorded.record.name] : null)
        if (!match) {
          const maxNonDeepDepth = shared ? 2 : 1
          if (deep || (depth < maxNonDeepDepth && !/^(?:packages|windows|temp|common files|node_modules|\.git)$/i.test(entry.name))) {
            stack.push({ target: directory, depth: depth + 1, root })
          }
          continue
        }
        const [token, owner] = match
        if (ownerInstalled(owner, registered, catalogue) || seen.has(normalize(directory))) continue
        // A data folder written to within the last couple of days almost always
        // belongs to something still in use, even when its install entry is
        // missing. Listing a running program as a leftover made the list wrong, so
        // this guard now covers every AppData scope, not only a whole-drive one.
        if (/\\appdata\\/i.test(directory) && Number(stat.mtimeMs || 0) > now() - RECENT_USE_MS) continue
        // A program folder that still holds executables is most likely a working
        // install whose entry we could not read, so it stays out of the list.
        if (/\\program files(?: \(x86\))?$/i.test(root) && await holdsProgramFiles(directory, filesystem)) continue
        if (deep && !await noLinks(directory, { filesystem, storageProbe })) { partial = true; continue }
        // Deep results are advisory; a portable app not in the registry must not look like an orphan.
        if (deep && !/\\appdata\\|\\programdata\\/i.test(directory) && await holdsProgramFiles(directory, filesystem)) continue
        seen.add(normalize(directory))
        const remainingMs = maxMs - (now() - start)
        if (remainingMs <= 0) { partial = true; break }
        let bytes = 0, itemPartial = false
        const indexedMeasured = deep ? { ok: true, bytes: 0, partial: true } : measureDirectory ? await measureDirectory(directory) : null
        if (indexedMeasured) {
          if (!indexedMeasured.ok) { partial ||= indexedMeasured.partial; continue }
          bytes = indexedMeasured.bytes
          itemPartial = indexedMeasured.partial
        } else {
          const measured = await scanTree(directory, { filesystem, storageProbe, maxEntries: shared ? Infinity : 1500, maxMs: shared ? Infinity : Math.min(250, remainingMs), now, signal })
          if (measured.missing || !measured.rootStamp) { partial ||= measured.partial; continue }
          bytes = measured.files.reduce((total, file) => total + file.bytes, 0)
          itemPartial = measured.partial
        }
        if (!bytes && !itemPartial) continue
        if (!deep) partial ||= itemPartial
        items.push({ id: 'historical-' + createHash('sha256').update(normalize(directory)).digest('hex').slice(0, 24),
          name: path.basename(directory), owner, path: directory, bytes, sizeUnknown: deep, partial: itemPartial, selectable: false,
          what: `${owner}可能留下的数据目录，其中也可能有账号、设置、存档或其他个人内容。`,
          reason: '当前安装清单没有对应应用，但这不能证明软件已卸载，也不能证明文件可以删除。',
          evidence: [recorded ? '目录名称与 TV 的卸载记录对应，但这里没有卸载前的文件记录' : `目录名称符合本地已知软件规则：${token}`, '未找到对应的安装记录；便携版或未登记的应用仍可能在使用它'],
          handling: '默认保留。先查看内容；确认不再需要的数据，请通过所属软件或系统回收站手动处理。' })
      }
    }
    if (pending() || exhausted()) partial = true
  }
  if (deep) warnings.push('深度查找只比较可访问的本地目录、安装清单和卸载记录；跳过系统位置、其他账户、个人资料、忽略项及云盘。它不扫描全注册表，也不会将归属不明的数据算作残留。')
  if (partial) warnings.push('只检查了部分目录或文件；未列出的内容没有被纳入清理，显示的大小可能偏小。')
  items.sort((a, b) => b.bytes - a.bytes)
  check()
  return { items, warnings, partial, checked, deep, scannedAt: now(), token: null }
}
module.exports = { findHistoricalLeftovers, indexedWalkingFilesystem, ownerInstalled, historyInstalled, sameProduct, rootPath, scopeRoots, multiDriveStandardRoots, holdsProgramFiles }
