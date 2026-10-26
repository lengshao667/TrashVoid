const fs = require('node:fs/promises')
const path = require('node:path')
const { explainFile } = require('./file-explainer')
const { createAdviceCollector } = require('./space-advisor')
const { statTimeMs, fileIdentity, sameIdentity } = require('./file-operation-guard')
const { inspectStoragePath } = require('./file-storage-state')
const { storageContext } = require('./cloud-storage')

async function scanCapacity(root, { signal, onProgress = () => {}, concurrency = 8, describeRows = true, adviceContext, keptKeys, storageProbe = inspectStoragePath, directoryProbe = null, maxDepth = Infinity, filesystem = fs } = {}) {
  if (!path.isAbsolute(root)) throw new Error('请选择有效磁盘')
  root = path.resolve(root)
  const rootStorage = await storageProbe(root)
  if (!rootStorage.allowed) throw Object.assign(new Error(rootStorage.message), { code: rootStorage.code })
  const rootStat = await fs.lstat(root)
  const rootIdentity = fileIdentity(rootStat)
  if (!rootStat.isDirectory() || rootStat.isSymbolicLink()) throw new Error('扫描根目录必须是实际文件夹')
  const start = Date.now()
  const roots = new Map()
  const hardlinks = new Set()
  const issues = []
  const adviceCollector = createAdviceCollector({ actionContext: adviceContext, keptKeys })
  const queue = [{ target: root, depth: 0 }]
  const active = new Set()
  let bytes = 0, files = 0, directories = 0, unreadable = 0, linksSkipped = 0, duplicateLinks = 0, multiLinkFiles = 0, unexpanded = 0
  let lastProgress = 0
  function record(map, name, target, kind) {
    if (!map.has(name)) map.set(name, {
      name, path: target, kind, bytes: 0, files: 0, directories: 0, unreadable: 0,
      linksSkipped: 0, duplicateLinks: 0, mtimeMs: 0, children: new Map()
    })
    return map.get(name)
  }
  function buckets(target, kind) {
    const parts = path.relative(root, target).split(path.sep).filter(Boolean)
    if (!parts.length) return []
    const rows = []
    let map = roots
    for (let index = 0; index < parts.length; index++) {
      const currentPath = path.join(root, ...parts.slice(0, index + 1))
      const row = record(map, parts[index], currentPath, index === parts.length - 1 ? kind : 'folder')
      rows.push(row)
      map = row.children
    }
    return rows
  }
  function issue(target, reason) {
    unreadable++
    for (const bucket of buckets(target, 'unknown')) bucket.unreadable++
    if (issues.length < 100) issues.push({ path: target, reason })
  }
  function progress(force = false, phase = '') {
    if (!force && Date.now() - lastProgress < 250) return
    lastProgress = Date.now()
    try {
      // Live first-level sizes let the UI show where the space is going while the walk is still
      // running, instead of leaving the user with a spinner until the whole drive is measured.
      const topDirectories = phase ? undefined : [...roots.values()]
        .map(row => ({ name: row.name, path: row.path, bytes: row.bytes, files: row.files }))
        .sort((a, b) => b.bytes - a.bytes)
        .slice(0, 8)
      onProgress({ bytes, files, directories, unreadable, linksSkipped, duplicateLinks,
        pendingDirectories: queue.length + active.size, elapsedMs: Date.now() - start,
        ...(topDirectories ? { topDirectories } : {}), ...(phase ? { phase } : {}) })
    } catch {}
  }
  async function visit(directory, depth) {
    let stream
    // A depth limit stops a quick scan from walking the entire drive. The node stays in the tree
    // marked as not expanded, so the UI can request that subtree on demand instead of showing 0.
    if (depth > maxDepth) {
      for (const row of buckets(directory, 'folder')) row.expanded = false
      unexpanded++
      return
    }
    try {
      // Scanning every directory through the native attribute helper costs one IPC round trip
      // per folder (measured ~2.8 ms, i.e. minutes on a full system drive). The name-based
      // context check below is pure in-memory work and rejects the same network and synced
      // locations, so the expensive probe is no longer on the scan path. Anything that would
      // be a reparse point is already caught by the lstat check right after this.
      const context = storageContext(directory)
      if (context) { issue(directory, 'ESTORAGE'); return }
      if (directoryProbe) {
        const storage = await directoryProbe(directory)
        if (!storage.allowed) { issue(directory, storage.code || 'unreadable'); return }
      }
      const stat = await filesystem.lstat(directory)
      if (stat.isSymbolicLink()) { linksSkipped++; return }
      const directoryRows = buckets(directory, 'folder')
      for (const row of directoryRows) row.directories++
      if (directoryRows.length) directoryRows[directoryRows.length - 1].mtimeMs = stat.mtimeMs
      stream = await filesystem.opendir(directory)
      directories++
      for await (const entry of stream) {
        if (signal?.aborted) break
        const target = path.join(directory, entry.name)
        try {
          if (entry.isSymbolicLink()) {
            linksSkipped++
            for (const row of buckets(target, 'unknown')) row.linksSkipped++
            continue
          }
          if (entry.isDirectory()) { buckets(target, 'folder'); queue.push({ target, depth: depth + 1 }); progress(); continue }
          const stat = await filesystem.lstat(target, { bigint: true })
          if (stat.isSymbolicLink()) { linksSkipped++; continue }
          if (!stat.isFile()) continue
          files++
          const rows = directory === root ? buckets(target, 'file') : directoryRows
          for (const row of rows) row.files++
          const size = Number(stat.size)
          if (path.dirname(target) === root && rows.length) rows[rows.length - 1].mtimeMs = Number(stat.mtimeMs)
          const identity = stat.ino > 0n && stat.nlink > 1n ? `${stat.dev}:${stat.ino}` : null
          if (identity) multiLinkFiles++
          if (identity && hardlinks.has(identity)) {
            duplicateLinks++
            for (const row of rows) row.duplicateLinks++
            continue
          }
          if (identity) hardlinks.add(identity)
          bytes += size
          adviceCollector.record(target, { size, mtimeMs: statTimeMs(stat), ctimeMs: statTimeMs(stat, 'ctime'), dev: stat.dev, ino: stat.ino })
          for (const row of rows) row.bytes += size
        } catch (error) { issue(target, error.code || 'unreadable') }
        progress()
      }
    } catch (error) { issue(directory, error.code || 'unreadable') }
    progress()
  }
  progress(true)
  while ((queue.length || active.size) && !signal?.aborted) {
    while (queue.length && active.size < Math.max(1, Math.min(16, concurrency))) {
      const next = queue.pop()
      const job = visit(next.target, next.depth)
      active.add(job)
      job.finally(() => active.delete(job))
    }
    if (active.size) await Promise.race(active)
  }
  await Promise.all(active)
  let rootChanged = false
  try { rootChanged = !sameIdentity(await fs.lstat(root), rootIdentity) } catch { rootChanged = true }
  if (rootChanged) issue(root, 'root-changed')
  progress(true)
  const traversalMs = Date.now() - start
  let serializedRows = 0
  const serialize = async (map, depth = 0, maxDepth = Infinity) => {
    const rows = []
    for (const row of map.values()) {
      serializedRows++
      if (serializedRows % 250 === 0) {
        progress(false, '正在整理目录结果')
        await new Promise(resolve => setImmediate(resolve))
      }
      // A node cut off by the depth limit keeps hasChildren so the UI can offer to measure it
      // later, while expanded:false records that its bytes are still unknown.
      const hasChildren = row.children.size > 0 || row.expanded === false
      const children = hasChildren && depth < maxDepth
        ? await serialize(row.children, depth + 1, maxDepth)
        : []
      if (describeRows) row.summary = explainFile({ path: row.path, name: row.name, type: row.kind === 'folder' ? 'folder' : 'file' }).what
      row.children = children
      row.hasChildren = hasChildren
      rows.push(row)
    }
    map.clear()
    return rows.sort((a, b) => b.bytes - a.bytes || a.name.localeCompare(b.name))
  }
  progress(true, '正在整理目录结果')
  const rootsResult = await serialize(roots, 0, signal?.aborted ? 0 : Infinity)
  progress(true, '目录结果已整理')
  return {
    root, bytes, files, directories, unreadable, linksSkipped, duplicateLinks, multiLinkFiles, issues,
    roots: rootsResult, cancelled: signal?.aborted === true,
    partial: Boolean(signal?.aborted || unreadable || unexpanded), rootChanged, scannedAt: new Date().toISOString(), elapsedMs: Date.now() - start,
    measurement: 'logical-file-bytes-hardlinks-deduplicated',
    timings: { traversalMs, finalizationMs: Date.now() - start - traversalMs },
    // Reported so a depth-limited scan can tell the user its totals only cover part of the tree.
    unexpandedDirectories: unexpanded, maxDepth: Number.isFinite(maxDepth) ? maxDepth : null,
    adviceCandidates: adviceCollector.values(),
    largeCandidates: adviceCollector.largestFiles(),
    candidateStats: adviceCollector.stats(),
    rootMtimeMs: rootStat.mtimeMs
  }
}

function compactCapacityRows(rows = []) {
  return rows.map(row => ({
    ...row,
    children: [],
    hasChildren: Boolean(row.hasChildren || row.children?.length)
  }))
}

function normalized(target) {
  return path.resolve(target).replace(/[\\/]$/, '').toLowerCase()
}

function sameOrInside(target, root) {
  const child = normalized(target)
  const parent = normalized(root)
  return child === parent || child.startsWith(parent + path.sep)
}

async function inspectCapacityRootChanges(root, previousRoots = []) {
  const previous = new Map(previousRoots.map(row => [normalized(row.path), row]))
  const unchanged = []
  const changed = []
  const seen = new Set()
  let uncertain = false
  const entries = await fs.readdir(root, { withFileTypes: true })
  for (const entry of entries) {
    const target = path.join(root, entry.name)
    const key = normalized(target)
    seen.add(key)
    let stat
    try { stat = await fs.lstat(target) } catch { uncertain = true; continue }
    if (stat.isSymbolicLink()) { uncertain = true; continue }
    const kind = stat.isDirectory() ? 'folder' : stat.isFile() ? 'file' : 'unknown'
    if (kind === 'unknown') { uncertain = true; continue }
    const before = previous.get(key)
    const same = before && before.kind === kind && Number(before.mtimeMs) === Number(stat.mtimeMs) &&
      (kind !== 'file' || Number(before.bytes) === Number(stat.size))
    if (same) unchanged.push(before)
    else changed.push({ path: target, name: entry.name, kind, stat })
  }
  const removed = previousRoots.filter(row => !seen.has(normalized(row.path)))
  return { unchanged, changed, removed, uncertain }
}

function sumRows(rows, field) {
  return rows.reduce((sum, row) => sum + (Number(row[field]) || 0), 0)
}

async function scanCapacityIncremental(root, previous, { signal, onProgress = () => {}, concurrency = 8 } = {}) {
  if (!previous?.roots?.length || normalized(previous.root) !== normalized(root)) {
    return scanCapacity(root, { signal, onProgress, concurrency })
  }
  const start = Date.now()
  const changes = await inspectCapacityRootChanges(root, previous.roots)
  if (changes.uncertain) return { ...(await scanCapacity(root, { signal, onProgress, concurrency })), incrementalFallback: '链接或特殊根目录发生变化' }
  if (!changes.changed.length && !changes.removed.length) {
    return {
      ...previous,
      cancelled: false,
      scannedAt: new Date().toISOString(),
      elapsedMs: Date.now() - start,
      incremental: { reusedRootCount: changes.unchanged.length, rescannedRootCount: 0, removedRootCount: 0 }
    }
  }

  const roots = [...changes.unchanged]
  const issues = (previous.issues || []).filter(issue => changes.unchanged.some(row => sameOrInside(issue.path, row.path)))
  const reusedCandidates = (previous.adviceCandidates || []).filter(item => changes.unchanged.some(row => sameOrInside(item.path, row.path)))
  const newCandidates = []
  let completedBytes = sumRows(changes.unchanged, 'bytes')
  let completedFiles = sumRows(changes.unchanged, 'files')
  let multiLinkFiles = 0

  for (const entry of changes.changed) {
    if (signal?.aborted) break
    if (entry.kind === 'folder') {
      const result = await scanCapacity(entry.path, {
        signal,
        concurrency,
        onProgress: value => {
          try { onProgress({ ...value, bytes: completedBytes + value.bytes, files: completedFiles + value.files }) } catch {}
        }
      })
      roots.push({
        name: entry.name,
        path: entry.path,
        kind: 'folder',
        bytes: result.bytes,
        files: result.files,
        directories: result.directories,
        unreadable: result.unreadable,
        linksSkipped: result.linksSkipped,
        duplicateLinks: result.duplicateLinks,
        mtimeMs: Number(entry.stat.mtimeMs),
        summary: explainFile({ path: entry.path, name: entry.name, type: 'folder' }).what,
        children: result.roots
      })
      completedBytes += result.bytes
      completedFiles += result.files
      issues.push(...result.issues)
      newCandidates.push(...result.adviceCandidates)
      multiLinkFiles += result.multiLinkFiles || 0
      continue
    }
    if (entry.kind === 'file') {
      const collector = createAdviceCollector()
      collector.record(entry.path, entry.stat)
      roots.push({
        name: entry.name,
        path: entry.path,
        kind: 'file',
        bytes: entry.stat.size,
        files: 1,
        directories: 0,
        unreadable: 0,
        linksSkipped: 0,
        duplicateLinks: 0,
        mtimeMs: Number(entry.stat.mtimeMs),
        summary: explainFile({ path: entry.path, name: entry.name, type: 'file' }).what,
        children: []
      })
      completedBytes += entry.stat.size
      completedFiles++
      newCandidates.push(...collector.values())
      if (entry.stat.nlink > 1) multiLinkFiles++
    }
  }

  roots.sort((a, b) => b.bytes - a.bytes || a.name.localeCompare(b.name))
  const uniqueCandidates = new Map([...reusedCandidates, ...newCandidates].map(item => [normalized(item.path), item]))
  const rootStat = await fs.lstat(root)
  return {
    root,
    bytes: sumRows(roots, 'bytes'),
    files: sumRows(roots, 'files'),
    directories: 1 + sumRows(roots, 'directories'),
    unreadable: sumRows(roots, 'unreadable'),
    linksSkipped: sumRows(roots, 'linksSkipped'),
    duplicateLinks: sumRows(roots, 'duplicateLinks'),
    multiLinkFiles: (previous.multiLinkFiles || 0) + multiLinkFiles,
    issues: issues.slice(0, 100),
    roots,
    cancelled: signal?.aborted === true,
    partial: signal?.aborted === true || roots.some(row => row.unreadable > 0),
    scannedAt: new Date().toISOString(),
    elapsedMs: Date.now() - start,
    measurement: 'logical-file-bytes-hardlinks-deduplicated',
    adviceCandidates: [...uniqueCandidates.values()].sort((a, b) => b.bytes - a.bytes).slice(0, 280),
    rootMtimeMs: rootStat.mtimeMs,
    incremental: {
      reusedRootCount: changes.unchanged.length,
      rescannedRootCount: changes.changed.length,
      removedRootCount: changes.removed.length
    }
  }
}

module.exports = { compactCapacityRows, inspectCapacityRootChanges, scanCapacity, scanCapacityIncremental }
