const fs = require('node:fs/promises')
const path = require('node:path')
const { randomUUID } = require('node:crypto')
const { listInstalledApps } = require('./advanced-tools')
const { measureSoftwareDirectory } = require('./software-catalog')
const { validateFileSnapshot, fileIdentity } = require('./file-operation-guard')
const { assertLocalStoragePath } = require('./file-storage-state')
const { fileActionPolicy } = require('./file-action-policy')
const { fileListRow } = require('./file-list-row')
const MAX_SEARCH_MS = 30000
const MAX_RESULTS = 1000
const SKIPPED_DIRECTORIES = new Set(['$recycle.bin', 'system volume information'])

function normalizeSearchOptions(options = {}) {
  if (!options || typeof options !== 'object') throw new Error('搜索条件无效')
  const result = { kind: options.kind ?? 'all' }
  if (!['all', 'file', 'software'].includes(result.kind)) throw new Error('搜索类型无效')
  for (const [key, fallback] of [['minFileMB', 100], ['minSoftwareMB', 0]]) {
    const value = options[key] ?? fallback
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 104857600) throw new Error('最小大小需为 0–104857600 MB，0 表示不限')
    result[key] = value
  }
  return result
}

function normalizedPath(target) { return path.resolve(target).toLowerCase() }
function insideRoots(target, roots) {
  if (!target || !path.isAbsolute(target)) return false
  const resolved = normalizedPath(target)
  return roots.some(root => resolved === root || resolved.startsWith(root.endsWith(path.sep) ? root : root + path.sep))
}

async function resolveSearchInput(roots, query) {
  const text = String(query || '').trim().replace(/^"(.*)"$/, '$1')
  if (text.length > 2000) throw new Error('名称或路径不能超过 2000 字')
  if (!Array.isArray(roots) || !roots.length || roots.some(root => !path.isAbsolute(root))) throw new Error('没有可搜索的本机磁盘')
  let searchRoots = [...new Map(roots.map(root => [normalizedPath(root), path.resolve(root)])).values()]
  const allowedRoots = searchRoots.map(normalizedPath)
  const directPath = path.isAbsolute(text)
  if (directPath) {
    if (!insideRoots(text, allowedRoots)) throw new Error('这个路径不在所选磁盘，请切换搜索范围')
    try { await assertLocalStoragePath(text); await fs.lstat(text) }
    catch (error) { if (error.code === 'ESTORAGE') throw error; throw new Error('找不到这个路径或没有读取权限') }
    searchRoots = [path.resolve(text)]
  }
  const needle = directPath ? normalizedPath(text) : text.toLowerCase()
  return { searchRoots, allowedRoots, needle }
}

async function searchLocal(roots, query, signal, progress = () => {}, options = {}, dependencies = {}) {
  const { unifiedRuntime, indexedFiles } = require('./unified-runtime')
  const shared = unifiedRuntime()
  const filters = normalizeSearchOptions(options)
  const { searchRoots, allowedRoots, needle } = await resolveSearchInput(roots, query)
  if (shared && filters.kind !== 'software') {
    return require('./indexed-search').searchIndexed(searchRoots, needle, filters, {
      signal, progress,
      softwareSearch: () => searchLocal(roots, query, signal, () => {}, { ...options, kind: 'software' }, dependencies),
      fileContext: dependencies.fileContext || (async () => ({ apps: [], exclusions: [] }))
    })
  }
  const items = []
  const seen = new Set()
  let checked = 0
  let unreadable = 0
  let skippedDirectories = 0
  let filteredBySize = 0
  let unknownSoftwareSizes = 0
  let incompleteSoftwareSizes = 0
  let softwareError = ''
  let stopReason = ''
  let sent = 0
  let lastProgressAt = 0
  const deadline = shared ? Infinity : Date.now() + MAX_SEARCH_MS
  const maxResults = shared ? Infinity : dependencies.maxResults ?? MAX_RESULTS
  const actionContext = dependencies.fileContext ? await dependencies.fileContext() : { apps: [], exclusions: [] }
  const stopped = () => {
    if (signal?.aborted) stopReason = 'cancelled'
    else if (Date.now() >= deadline) stopReason = 'time-limit'
    else if (items.length >= maxResults) stopReason = 'result-limit'
    return Boolean(stopReason)
  }
  function publish(phase, force = false) {
    if (!force && Date.now() - lastProgressAt < 120) return
    progress({ checked, found: items.length, phase, items: items.slice(sent) })
    sent = items.length
    lastProgressAt = Date.now()
  }
  async function addFile(target, stat) {
    const key = normalizedPath(target)
    if (!key.includes(needle) || seen.has(key)) return
    if (stat.size < filters.minFileMB * 1024 ** 2) { filteredBySize++; return }
    const item = { id: randomUUID(), name: path.basename(target), path: target, bytes: stat.size,
      mtimeMs: stat.mtimeMs, fileIdentity: fileIdentity(stat), kind: 'file' }
    items.push(fileListRow(item, actionContext))
    seen.add(key)
  }
  publish('正在准备搜索', true)
  if (filters.kind !== 'file' && !stopped()) {
    publish('正在读取桌面软件和系统安装记录', true)
    let software = []
    try { software = await (dependencies.listSoftware || listInstalledApps)({ measureDirectories: false }) }
    catch { softwareError = '部分软件信息未能读取' }
    const measurements = new Map()
    const softwareDeadline = shared ? Infinity : filters.kind === 'all' ? Math.min(deadline, Date.now() + 8000) : deadline
    for (const app of software) {
      if (stopped()) break
      const location = app.sizePath || app.executablePath || app.path || app.location || app.shortcutPath
      if (!insideRoots(location, allowedRoots)) continue
      if (!`${app.name} ${app.path || ''} ${app.location || ''} ${app.sizePath || ''}`.toLowerCase().includes(needle)) continue
      let bytes = app.bytes
      let sizePartial = app.sizePartial === true
      let sizeScope = app.sizeScope
      const sizeRoot = app.sizePath || (app.source === 'installed-registry' && bytes == null ? app.location : '')
      if (sizeRoot) {
        const key = normalizedPath(sizeRoot)
        if (!measurements.has(key)) {
          publish(`正在统计软件文件夹：${app.name}`, true)
          try { measurements.set(key, Date.now() >= softwareDeadline ? { bytes: null, partial: true } :
            await (dependencies.measureDirectory || measureSoftwareDirectory)(sizeRoot,
              { signal, deadline: Math.min(softwareDeadline, Date.now() + 2000) })) }
          catch { measurements.set(key, { bytes: null, partial: true }) }
        }
        const measurement = measurements.get(key)
        bytes = measurement.bytes
        sizePartial = measurement.partial
        sizeScope = 'software-directory'
      }
      if (signal?.aborted) { stopReason = 'cancelled'; break }
      if (sizePartial) incompleteSoftwareSizes++
      if (sizeScope === 'executable-only' || bytes == null || (sizePartial && bytes < filters.minSoftwareMB * 1024 ** 2)) {
        unknownSoftwareSizes++
        if (filters.minSoftwareMB > 0) continue
      } else if (bytes < filters.minSoftwareMB * 1024 ** 2) { filteredBySize++; continue }
      const key = normalizedPath(app.path || location)
      if (seen.has(key)) continue
      items.push({ ...app, bytes, sizePartial, sizeScope, path: app.path || location,
        id: randomUUID(), kind: 'software', canDelete: false })
      seen.add(key)
      publish('已找到软件，正在继续搜索')
    }
  }
  if (shared && filters.kind !== 'software') {
    const states = new Map()
    for await (const row of indexedFiles(searchRoots, { signal })) {
      if (stopped()) break
      checked++
      states.set(row.scanState.root, row.scanState)
      if (normalizedPath(row.path).includes(needle)) await addFile(row.path, { size: row.bytes, mtimeMs: row.mtimeMs, dev: BigInt(row.fileIdentity.dev), ino: BigInt(row.fileIdentity.ino), ctimeNs: BigInt(row.ctimeNs) })
      publish('正在查询完整文件清单')
    }
    unreadable += [...states.values()].reduce((sum, state) => sum + state.unreadable, 0)
    skippedDirectories += [...states.values()].reduce((sum, state) => sum + state.linksSkipped, 0)
  }
  const queue = shared ? [] : [...searchRoots]
  const visited = new Set()
  let cursor = 0
  outer: while (filters.kind !== 'software' && cursor < queue.length) {
    if (stopped()) break
    const directory = queue[cursor++]
    const directoryKey = normalizedPath(directory)
    if (visited.has(directoryKey)) continue
    visited.add(directoryKey)
    if (SKIPPED_DIRECTORIES.has(path.basename(directory).toLowerCase())) { skippedDirectories++; continue }
    let entries
    try {
      const stat = await fs.lstat(directory)
      if (stat.isSymbolicLink()) { skippedDirectories++; continue }
      if (stat.isFile()) { checked++; await addFile(directory, stat); continue }
      await assertLocalStoragePath(directory)
      entries = await fs.readdir(directory, { withFileTypes: true })
    } catch { unreadable++; continue }
    for (const entry of entries) {
      if (stopped()) break outer
      const target = path.join(directory, entry.name)
      if (entry.isSymbolicLink()) { skippedDirectories++; continue }
      if (entry.isDirectory()) {
        queue.push(target)
        continue
      }
      if (!entry.isFile()) continue
      checked++
      if (checked % 250 === 0) { publish('正在搜索文件'); await new Promise(resolve => setImmediate(resolve)) }
      if (!normalizedPath(target).includes(needle) || seen.has(normalizedPath(target))) continue
      try {
        const stat = await fs.lstat(target)
        if (stat.isFile()) await addFile(target, stat)
      } catch { unreadable++ }
    }
    publish('正在搜索文件')
  }
  items.sort((a, b) => (b.bytes ?? -1) - (a.bytes ?? -1))
  publish(stopReason === 'cancelled' ? '已停止，保留找到的结果' : '搜索完成', true)
  return { items, checked, unreadable, skippedDirectories, filteredBySize, unknownSoftwareSizes, incompleteSoftwareSizes,
    softwareError, stopReason, partial: Boolean(stopReason || unreadable || softwareError || unknownSoftwareSizes || incompleteSoftwareSizes),
    searchedRoots: searchRoots, maxDurationMs: shared ? null : MAX_SEARCH_MS, maxResults: shared ? null : maxResults, filters, source: shared ? 'unified' : 'fresh' }
}

async function validateSearchDeletion(item, exclusions, apps, { details = false } = {}) {
  if (!item?.canDelete || item.kind !== 'file') throw new Error('此项请通过软件卸载或保留')
  if (apps !== undefined) {
    const decision = fileActionPolicy(item, { apps, exclusions })
    if (!decision.canDelete) throw new Error(decision.reason)
  }
  const context = await require('./file-action-context').canonicalActionContext({ apps, exclusions })
  let checked = await validateFileSnapshot(item, context.exclusions)
  const { target, stat } = checked
  if (apps !== undefined) {
    const decision = fileActionPolicy({ ...item, path: target }, context)
    if (!decision.canDelete) throw new Error(decision.reason)
    await require('./file-list-row').assertDeletionRecognition({ ...item, path: target }, context, stat)
    checked = await validateFileSnapshot({ ...item, path: target }, context.exclusions)
  }
  return details ? { target, fileIdentity: checked.fileIdentity } : target
}
module.exports = { searchLocal, validateSearchDeletion, normalizeSearchOptions, resolveSearchInput }
