const fs = require('node:fs/promises')
const path = require('node:path')
const { inside, key, stamp, milliseconds } = require('./unified-index-store')
const { inspectStoragePath } = require('./file-storage-state')
const { createCandidateCollector } = require('./capacity-candidates')
const compareNames = new Intl.Collator().compare
const EMPTY_FILE_CHILDREN = Object.freeze([])

const timeMs = value => value == null ? 0 : milliseconds(value)
const inode = value => value instanceof Uint8Array && value.length === 8 ? Buffer.from(value.buffer, value.byteOffset, 8).readBigUInt64LE() : BigInt(value || 0)
function node(name, target, kind, mtimeMs = 0) {
  return { name, path: target, kind, bytes: 0, files: 0, directories: kind === 'folder' ? 1 : 0,
    unreadable: 0, linksSkipped: 0, duplicateLinks: 0, directFiles: 0, mtimeMs, children: kind === 'file' ? EMPTY_FILE_CHILDREN : [], hasChildren: false }
}
const BUILTIN_CAPACITY_FILES = Symbol.for('trashvoid.builtinCapacityFiles')
async function scanIndexedCapacity(reader, root, { signal, onProgress = () => {},
  storageProbe = inspectStoragePath } = {}) {
  root = path.resolve(root)
  const rootKey = key(root), prefix = rootKey.replace(/[\\/]$/, '') + path.sep
  if (key(reader.state.root) !== rootKey) throw Error('容量记录不属于所选磁盘。')
  const storage = await storageProbe(root)
  if (!storage.allowed) throw Object.assign(Error(storage.message || '此位置暂不能统计。'), { code: storage.code })
  const initial = await fs.lstat(root, { bigint: true })
  if (!initial.isDirectory() || initial.isSymbolicLink() || reader.state.rootIdentity && stamp(initial) !== reader.state.rootIdentity) throw Error('磁盘身份已变化，请先更新文件记录。')
  const started = Date.now(), folders = new Map(), paths = new Map(), links = new Set(), issues = [], collector = createCandidateCollector()
  let candidateRow, candidateFolder, candidateIno
  // Reuse one synchronous loader; ordinary rows allocate neither a full path nor detailed stats.
  const loadCandidate = () => {
    const details = reader.capacityFileDetails(candidateRow.id)
    return { target: candidateFolder.prefix + candidateRow.name,
      stat: { mtimeMs: timeMs(details.mtime), ctimeMs: timeMs(details.ctime), mtimeNs: BigInt(details.mtime),
        ctimeNs: BigInt(details.ctime), dev: details.dev, ino: candidateRow.links > 1 ? candidateIno : inode(details.ino) } }
  }
  let rootNode, rootId, files = 0, bytes = 0, duplicateLinks = 0, multiLinkFiles = 0, inspected = 0, lastProgress = 0
  const progress = force => {
    if (!force && Date.now() - lastProgress < 200) return
    lastProgress = Date.now()
    try { onProgress({ phase: '正在汇总文件记录', files, directories: folders.size, bytes, unreadable: reader.state.unreadable || 0, elapsedMs: Date.now() - started }) } catch {}
  }
  async function yieldControl() { progress(); await new Promise(resolve => setImmediate(resolve)) }
  const sep = path.sep
  const win32 = process.platform === 'win32'
  const fastKey = target => {
    if (win32 && target.length >= 3 && target[1] === ':' && target[2] === '\\' && !target.includes('/') && !target.includes('\\\\') && !target.includes('\\.')) {
      return (target.length > 3 && target.endsWith('\\') ? target.slice(0, -1) : target).toLowerCase()
    }
    return key(target)
  }
  const fastName = target => {
    const trimmed = target.length > 3 && target.endsWith(sep) ? target.slice(0, -1) : target
    const idx = trimmed.lastIndexOf(sep)
    return idx >= 0 && idx < trimmed.length - 1 ? trimmed.slice(idx + 1) : path.basename(target)
  }
  for (const row of reader.capacityFolders()) {
    if (signal?.aborted) break
    const folderKey = fastKey(row.path)
    if (folderKey !== rootKey && !folderKey.startsWith(prefix)) throw Error('文件记录包含范围外的目录。')
    const value = node(fastName(row.path), row.path, 'folder', timeMs(row.mtime))
    folders.set(row.id, { value, parent: row.parent, folderKey, prefix: row.path.endsWith(sep) ? row.path : row.path + sep }); paths.set(folderKey, value)
    if (folderKey === rootKey) { rootNode = value; rootId = row.id }
    if (++inspected % 2048 === 0) await yieldControl()
  }
  if (!rootNode) { if (!signal?.aborted) throw Error('文件记录缺少根目录。'); rootNode = node(path.basename(root), root, 'folder') }
  const parents = new Map()
  let linkedFolders = 0
  for (const { value, parent } of folders.values()) {
    if (signal?.aborted) break
    if (value === rootNode) continue
    const parentEntry = folders.get(parent)
    const directChild = parentEntry && value.path.length > parentEntry.prefix.length && value.path.startsWith(parentEntry.prefix) && value.path.indexOf(path.sep, parentEntry.prefix.length) === -1
    const holder = directChild ? parentEntry.value : (() => {
      const expectedParent = key(path.dirname(value.path))
      const matched = parentEntry?.value || paths.get(expectedParent)
      if (!matched || matched === value || (parentEntry ? parentEntry.folderKey : expectedParent) !== expectedParent) return null
      return matched
    })()
    if (!holder || holder === value) { if (signal?.aborted) continue; throw Error('文件记录的目录层级不完整，请重建记录。') }
    holder.children.push(value); parents.set(value, holder)
    if (++linkedFolders % 2048 === 0) await yieldControl()
  }
  const useSqlSummary = !signal?.aborted && reader.capacityFiles?.[BUILTIN_CAPACITY_FILES] === true && typeof reader.capacitySingleLinkRange === 'function'
  let observedFiles = 0
  if (useSqlSummary) {
    const { minId, maxId } = reader.capacityBounds()
    const duplicateIds = new Set()
    let afterId = minId == null ? 0 : minId - 1, processedMaxId = afterId, firstChunk = true
    while (minId != null && afterId < maxId && !signal?.aborted) {
      const boundId = reader.capacityNextBound(afterId, firstChunk ? 2047 : 65535)
      const endId = boundId == null ? maxId : boundId
      const bad = reader.capacityInvalidRow(afterId, endId)
      if (bad) {
        if (!folders.has(bad.folder)) throw Error('文件记录缺少所属目录。')
        const size = Number(bad.bytes)
        if (!Number.isFinite(size) || size < 0) throw Error('文件大小记录无效。')
        throw Error('文件名称超出所属目录。')
      }
      let rootTouched = false
      for (const summary of reader.capacitySingleLinkRange(afterId, endId)) {
        const entry = folders.get(summary.folder), holder = entry?.value
        if (!holder) throw Error('文件记录缺少所属目录。')
        const size = Number(summary.b)
        if (!Number.isFinite(size) || size < 0) throw Error('文件大小记录无效。')
        files += summary.n; holder.files += summary.n; holder.directFiles += summary.n
        bytes += size; holder.bytes += size
        if (holder === rootNode) rootTouched = true
      }
      for (const row of reader.capacityMultiLinkRange(afterId, endId)) {
        const folder = folders.get(row.folder), holder = folder?.value
        if (!holder) throw Error('文件记录缺少所属目录。')
        const size = Number(row.bytes)
        if (!Number.isFinite(size) || size < 0) throw Error('文件大小记录无效。')
        files++; holder.files++; holder.directFiles++
        if (holder === rootNode) rootTouched = true
        const ino = inode(row.ino), identity = ino > 0n ? row.dev + ':' + ino : null
        if (identity) multiLinkFiles++
        if (identity && links.has(identity)) { duplicateLinks++; holder.duplicateLinks++; duplicateIds.add(row.id); continue }
        if (identity) links.add(identity)
        bytes += size; holder.bytes += size
      }
      if (rootTouched && rootId != null) {
        const rootFolder = folders.get(rootId)
        for (const row of reader.capacityRootFilesRange(rootId, afterId, endId)) {
          const rootFile = node(row.name, rootFolder.prefix + row.name, 'file', timeMs(row.mtime))
          rootFile.files = 1
          if (duplicateIds.has(row.id)) rootFile.duplicateLinks++
          else rootFile.bytes = Number(row.bytes)
          rootNode.children.push(rootFile)
        }
      }
      processedMaxId = endId; afterId = endId; firstChunk = false
      await yieldControl()
    }
    observedFiles = files - duplicateLinks
    if (files > duplicateLinks) {
      let picked = 0
      const limitId = processedMaxId < (maxId ?? 0) ? processedMaxId : null
      for (const row of reader.capacityLargestFiles(limitId)) {
        if (duplicateIds.has(row.id)) continue
        const folder = folders.get(row.folder)
        if (!folder) throw Error('文件记录缺少所属目录。')
        const size = Number(row.bytes)
        candidateRow = row; candidateFolder = folder; candidateIno = 0n
        collector.recordLazy(row.name, size, () => {
          const details = reader.capacityFileDetails(row.id)
          return { target: folder.prefix + row.name,
            stat: { mtimeMs: timeMs(details.mtime), ctimeMs: timeMs(details.ctime), mtimeNs: BigInt(details.mtime),
              ctimeNs: BigInt(details.ctime), dev: details.dev, ino: inode(details.ino) } }
        })
        if (++picked >= 50) break
      }
    }
  } else {
    for (const row of reader.capacityFiles(rootId)) {
      if (signal?.aborted) break
      const folder = folders.get(row.folder), holder = folder?.value
      if (!holder) throw Error('文件记录缺少所属目录。')
      if (!row.name || row.name === '.' || row.name === '..' || /[\\/\0]/.test(row.name) || process.platform === 'win32' && row.name.includes(':')) throw Error('文件名称超出所属目录。')
      files++; holder.files++; holder.directFiles++
      const rootFile = holder === rootNode ? node(row.name, folder.prefix + row.name, 'file', timeMs(row.rootMtime)) : null
      if (rootFile) { rootFile.files = 1; holder.children.push(rootFile) }
      const ino = row.links > 1 ? inode(row.ino) : 0n
      const identity = row.links > 1 && ino > 0n ? row.dev + ':' + ino : null
      if (identity) multiLinkFiles++
      if (identity && links.has(identity)) { duplicateLinks++; holder.duplicateLinks++; if (rootFile) rootFile.duplicateLinks++; if (++inspected % 2048 === 0) await yieldControl(); continue }
      if (identity) links.add(identity)
      const size = Number(row.bytes)
      if (!Number.isFinite(size) || size < 0) throw Error('文件大小记录无效。')
      bytes += size; holder.bytes += size; if (rootFile) rootFile.bytes = size
      candidateRow = row; candidateFolder = folder; candidateIno = ino
      collector.recordLazy(row.name, size, loadCandidate)
      if (++inspected % 2048 === 0) await yieldControl()
    }
    observedFiles = collector.stats().observedFiles
  }
  const traversalMs = Date.now() - started
  for (const issue of reader.issues()) {
    if (!inside(issue.path, root)) continue
    let cursor = issue.path
    while (!paths.has(key(cursor)) && key(cursor) !== key(root)) cursor = path.dirname(cursor)
    ;(paths.get(key(cursor)) || rootNode).unreadable++
    if (issues.length < 100) issues.push({ path: issue.path, reason: issue.code === 'EIDENTITY' ? '文件身份无法完整核对' : issue.code })
  }
  const order = [], stack = [rootNode]
  while (stack.length) { const current = stack.pop(); order.push(current); for (const child of current.children) if (child.kind === 'folder') stack.push(child) }
  for (let index = order.length - 1; index >= 0; index--) {
    const current = order[index], parent = parents.get(current)
    current.children.sort((a, b) => b.bytes - a.bytes || compareNames(a.name, b.name)); current.hasChildren = current.children.length > 0 || current.directFiles > 0
    if (parent) for (const field of ['bytes', 'files', 'directories', 'unreadable', 'duplicateLinks']) parent[field] += current[field]
    if (index % 8192 === 0) await new Promise(resolve => setImmediate(resolve))
  }
  let rootChanged = false
  try { rootChanged = stamp(await fs.lstat(root, { bigint: true })) !== stamp(initial) } catch { rootChanged = true }
  if (rootChanged) throw Error('统计期间磁盘已变化，结果未采用。')
  progress(true)
  return { root, bytes, files, directories: folders.size, unreadable: Math.max(reader.state.unreadable || 0, rootNode.unreadable),
    linksSkipped: reader.state.linksSkipped || 0, duplicateLinks, multiLinkFiles, issues, roots: rootNode.children,
    cancelled: signal?.aborted === true, partial: Boolean(signal?.aborted || reader.state.partial || rootNode.unreadable), rootChanged: false,
    scannedAt: reader.state.scannedAt, elapsedMs: Date.now() - started, measurement: 'logical-file-bytes-hardlinks-deduplicated',
    timings: { traversalMs, finalizationMs: Date.now() - started - traversalMs }, largeCandidates: collector.largestFiles(),
    candidateStats: { ...collector.stats(), observedFiles }, rootMtimeMs: Number(initial.mtimeMs), source: 'unified', aggregation: 'sequential-index' }
}
module.exports = { scanIndexedCapacity }
