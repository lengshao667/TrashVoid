const fs = require('node:fs/promises')
const path = require('node:path')
const { indexReader, indexWriter, inside, key, stamp } = require('./unified-index-store')
const { inspectStoragePath, inspectStoragePaths, readWindowsSiblingStates, stateDecision } = require('./file-storage-state')
const { storageContext } = require('./cloud-storage')

const gap = message => Object.assign(Error(message), { code: 'EJOURNAL_GAP' })
function validatePoint(point) {
  if (!point || ['id', 'first', 'next'].some(field => typeof point[field] !== 'string' || !/^\d{1,20}$/.test(point[field])) || BigInt(point.id) > 18446744073709551615n || BigInt(point.first) > BigInt(point.next) || BigInt(point.next) > 9223372036854775807n) throw gap('文件变更记录无法核对，需要重建文件记录。')
  if (point.pending != null && (!Array.isArray(point.pending) || point.pending.length > 100000 || point.pending.some(row => !/^\d{1,20}$/.test(row?.id) || !/^\d{1,20}$/.test(row?.parent)))) throw gap('未完成写入的文件记录无法核对。')
  return point
}
async function changedDirectories(root, snapshot, journal, { excludedRoots = [], signal, onProgress = () => {} } = {}) {
  const point = validatePoint(await journal.query(root)), previous = validatePoint(snapshot.state.journal)
  if (point.id !== previous.id || BigInt(previous.next) < BigInt(point.first) || BigInt(previous.next) > BigInt(point.next)) throw gap('这段时间的变化记录已失效，需要重建文件记录。')
  const pending = new Map((previous.pending || []).map(row => [row.id, row]))
  const reader = indexReader(snapshot.filename), parents = new Set([...pending.values()].map(row => row.parent)), entries = new Map(pending), forcedIds = new Set()
  let cursor = previous.next, count = 0
  const paths = new Map(), files = new Map(), recursive = new Set()
  const scopes = snapshot.state.scopes?.length ? snapshot.state.scopes : [root]
  if (!Array.isArray(scopes) || scopes.some(scope => typeof scope !== 'string' || !path.isAbsolute(scope) || !inside(scope, root))) { reader.close(); throw gap('扫描范围无法核对，需要重新建立文件记录。') }
  const selected = target => scopes.some(scope => inside(target, scope))
  const valid = target => typeof target === 'string' && path.isAbsolute(target) && inside(target, root) && !excludedRoots.some(excluded => inside(target, excluded))
  const add = target => {
    if (!valid(target)) return
    if (!selected(target) && scopes.some(scope => inside(scope, target))) throw gap('扫描范围的上级目录发生变化，需要重新核对所选范围。')
    if (selected(target)) paths.set(path.resolve(target), path.resolve(target))
  }
  const addFile = target => { if (valid(target) && selected(target)) files.set(path.resolve(target), path.resolve(target)) }
  const check = () => { if (signal?.aborted) throw Object.assign(Error('同步已停止，原记录保持不变。'), { code: 'ABORT_ERR' }) }
  try {
    while (BigInt(cursor) < BigInt(point.next)) {
      check()
      const page = await journal.read(root, point, cursor, point.next)
      if (!page || !Array.isArray(page.rows) || !/^\d{1,20}$/.test(page.next) || BigInt(page.next) <= BigInt(cursor) || BigInt(page.next) > BigInt(point.next)) throw gap('文件变更记录不连续，需要重建文件记录。')
      for (const row of page.rows) {
        if (!/^\d{1,20}$/.test(row.id) || !/^\d{1,20}$/.test(row.parent) || !Number.isInteger(row.reason) || row.reason < 0 || row.reason > 0xffffffff || typeof row.directory !== 'boolean') throw gap('文件变更记录格式异常。')
        if (row.reason & 0x80000000) pending.delete(row.id)
        else pending.set(row.id, { id: row.id, parent: row.parent, directory: row.directory })
        if (!(row.reason & 0x7fffffff)) continue
        // A journal does not enumerate every newly added hardlink name. Never
        // claim a complete update from only the one name present in its record.
        if (row.reason & 0x10000) throw gap('文件链接发生变化，正在重新核对文件记录。')
        parents.add(row.parent); entries.set(row.id, row); count++
        if (row.directory && row.reason & 0x100800) forcedIds.add(row.id)
      }
      if (parents.size > 100000 || entries.size > 500000) throw gap('累积变化较多，正在重建文件记录。')
      cursor = page.next
      onProgress({ phase: '正在读取文件变化', changedRecords: count, progress: Number((BigInt(cursor) - BigInt(previous.next)) * 100n / (BigInt(point.next) - BigInt(previous.next))) })
    }
    let unresolved = 0
    const ids = [...new Set([...parents, ...entries.keys()])], resolved = new Map()
    for (let offset = 0; offset < ids.length; offset += 256) {
      check()
      const batch = ids.slice(offset, offset + 256), locations = await journal.resolve(root, batch)
      if (!Array.isArray(locations) || locations.length !== batch.length || locations.some((row, index) => row.id !== batch[index])) throw gap('无法核对变动文件的位置。')
      for (const row of locations) { if (row.path && (!path.isAbsolute(row.path) || !inside(row.path, path.parse(root).root))) throw gap('变更位置不属于本次磁盘。'); resolved.set(row.id, row) }
    }
    let processed = 0
    for (const [id, entry] of entries) {
      if (++processed % 256 === 0) { check(); await new Promise(resolve => setImmediate(resolve)) }
      const row = resolved.get(id), parent = resolved.get(entry.parent)
      if (entry.directory) {
        const old = reader.folderByIdentity(id)
        if (old) add(old.path)
        if (row.path) { add(row.path); if (forcedIds.has(id) && selected(row.path)) recursive.add(key(row.path)) }
        else if (parent.path) add(parent.path)
        else if (!old && ![2, 3].includes(row.error)) unresolved++
      } else {
        const old = reader.filesByIdentity(id)
        for (const file of old) addFile(file.path)
        if (row.path) addFile(row.path)
        else if (!old.length && ![2, 3].includes(row.error)) { if (parent.path) add(parent.path); else unresolved++ }
      }
      const currentPath = row.path || parent.path
      if (currentPath && (!inside(currentPath, root) || !selected(currentPath) && !scopes.some(scope => inside(scope, currentPath)) || excludedRoots.some(excluded => inside(currentPath, excluded))) || !row.path && [2, 3].includes(row.error)) pending.delete(id)
    }
    if (pending.size > 100000) throw gap('未完成的文件变化较多，需要重新核对文件记录。')
    return { point: { ...point, pending: [...pending.values()] }, paths: [...paths.values()], files: [...files.values()], recursive, unresolved, changedRecords: count }
  } finally { reader.close() }
}

async function inspectChildBatch(targets, { io, probe, check }) {
  const allowStates = new Array(targets.length)
  if (probe === inspectStoragePath && io === fs && process.platform === 'win32') {
    const eligible = []
    for (let i = 0; i < targets.length; i++) {
      const ctx = storageContext(targets[i])
      if (ctx) allowStates[i] = { allowed: false, code: 'ESTORAGE', message: ctx.result }
      else eligible.push(i)
    }
    if (eligible.length) {
      try {
        const rows = await readWindowsSiblingStates(eligible.map(i => targets[i]))
        for (let k = 0; k < eligible.length; k++) allowStates[eligible[k]] = stateDecision(rows?.[k] ?? null)
      } catch {
        for (const i of eligible) allowStates[i] = { allowed: false, code: 'ESTORAGE' }
      }
    }
  } else {
    let pCursor = 0
    await Promise.all(Array.from({ length: Math.min(8, targets.length) }, async () => {
      while (pCursor < targets.length) {
        const i = pCursor++
        try { allowStates[i] = await probe(targets[i]) }
        catch (error) { allowStates[i] = { error } }
      }
    }))
  }
  const stats = new Array(targets.length)
  let sCursor = 0
  await Promise.all(Array.from({ length: Math.min(8, targets.length) }, async () => {
    while (sCursor < targets.length) {
      check()
      const i = sCursor++, decision = allowStates[i]
      if (decision?.error) { stats[i] = { error: decision.error }; continue }
      if (!decision?.allowed) { stats[i] = { error: Object.assign(Error('此位置不能读取。'), { code: decision?.code || 'ESTORAGE' }) }; continue }
      try { stats[i] = { stat: await io.lstat(targets[i], { bigint: true }) } }
      catch (error) { stats[i] = { error } }
    }
  }))
  return stats
}

async function reconcileChanges(snapshot, filename, plan, { io = fs, probe = inspectStoragePath, excludedRoots = [], signal, onProgress = () => {} } = {}) {
  const root = snapshot.root, initial = await io.lstat(root, { bigint: true })
  if (stamp(initial) !== snapshot.state.rootIdentity) throw gap('磁盘身份已变化，需要重新建立文件记录。')
  const scopes = snapshot.state.scopes?.length ? snapshot.state.scopes : [root]
  if (!Array.isArray(scopes) || scopes.some(scope => typeof scope !== 'string' || !path.isAbsolute(scope) || !inside(scope, root)) ||
      [...plan.paths, ...(plan.files || [])].some(target => !scopes.some(scope => inside(target, scope)))) throw gap('变更位置超出原扫描范围，已停止更新。')
  await io.copyFile(snapshot.filename, filename, require('node:fs').constants.COPYFILE_EXCL)
  require('./scan-record-ownership').claimCopiedRecord(filename)
  const reader = indexReader(snapshot.filename), writer = indexWriter(filename, { append: true, incrementalLinks: snapshot.state.linksDerived === true })
  const queue = plan.paths.map(target => ({ target, recursive: plan.recursive.has(key(target)) })).concat((plan.files || []).map(target => ({ target, file: true }))), visited = new Map()
  let checked = 0, directories = 0, cursor = 0
  const check = () => { if (signal?.aborted) throw Object.assign(Error('同步已停止，原记录保持不变。'), { code: 'ABORT_ERR' }) }
  const excluded = target => excludedRoots.some(value => inside(target, value))
  async function inspect(target) {
    const storage = await probe(target)
    if (!storage.allowed) throw Object.assign(Error('此位置不能读取。'), { code: storage.code || 'ESTORAGE' })
    return io.lstat(target, { bigint: true })
  }
  async function parentDirectory(target) {
    const missing = []; let parent = path.dirname(target)
    while (key(parent) !== key(root)) {
      try { if (reader.stat(parent).isDirectory()) break } catch (error) { if (error.code !== 'ENOENT') throw error }
      missing.push(parent); parent = path.dirname(parent)
      if (!inside(parent, root)) throw Error('文件位置超出本次范围。')
    }
    let id = writer.directory(parent)
    for (const directory of missing.reverse()) {
      const stat = await inspect(directory)
      if (!stat.isDirectory() || stat.isSymbolicLink()) throw Object.assign(Error('父目录已变化。'), { code: 'ESTORAGE' })
      writer.removeFile(directory)
      id = writer.directory(directory, stat, id)
    }
    return id
  }
  try {
    while (cursor < queue.length) {
      check()
      const { target, recursive, file } = queue[cursor]
      queue[cursor++] = null
      if (file) {
        try {
          if (excluded(target)) continue
          const stat = await inspect(target)
          if (stat.isSymbolicLink()) writer.remove(target)
          else if (stat.isDirectory()) { writer.removeFile(target); queue.push({ target, recursive: true }) }
          else if (stat.isFile()) {
            try { if (reader.stat(target).isDirectory()) writer.remove(target) } catch (error) { if (error.code !== 'ENOENT') throw error }
            const old = reader.file(target)
            if (old && old.path !== target && key(old.path) === key(target)) writer.remove(old.path)
            writer.file(target, stat, await parentDirectory(target)); writer.clearIssues(target, false); checked++
          }
        } catch (error) { if (error.code === 'ABORT_ERR') throw error; if (['ENOENT', 'ENOTDIR'].includes(error.code)) writer.remove(target); else writer.issue(target, error.code || 'EIO') }
        onProgress({ phase: '正在更新变动文件', files: checked, changedDirectories: directories, pendingDirectories: queue.length - cursor })
        await new Promise(resolve => setImmediate(resolve)); continue
      }
      const previous = visited.get(target)
      if (previous === true || previous === false && !recursive || excluded(target)) continue
      visited.set(target, recursive)
      try {
        const stat = await inspect(target)
        if (!stat.isDirectory() || stat.isSymbolicLink()) { if (key(target) !== key(root)) writer.remove(target); continue }
        const oldFolder = reader.folderByIdentity(String(stat.ino))
        const caseRename = oldFolder && oldFolder.path !== target && key(oldFolder.path) === key(target)
        const recursiveNow = recursive || !oldFolder || oldFolder.path !== target
        visited.set(target, recursiveNow)
        if (caseRename) writer.remove(oldFolder.path)
        writer.removeFile(target)
        const parent = key(target) === key(root) ? null : await parentDirectory(target)
        const folder = writer.directory(target, stat, parent)
        let known = []
        try { known = reader.children(target) } catch (error) { if (error.code !== 'ENOENT') throw error }
        const knownMap = new Map()
        for (const item of known) knownMap.set(key(item.path), item)
        const seen = new Set(), stream = await io.opendir(target)
        writer.clearIssues(target, false)
        const pendingEntries = []
        async function flushEntries() {
          if (!pendingEntries.length) return
          check()
          const batch = pendingEntries.splice(0, pendingEntries.length)
          const targets = batch.map(item => item.child)
          const stats = await inspectChildBatch(targets, { io, probe, check })
          for (let i = 0; i < batch.length; i++) {
            check()
            const child = targets[i], childKey = batch[i].childKey
            try {
              if (stats[i]?.error) throw stats[i].error
              const current = stats[i].stat
              if (current.isSymbolicLink()) { writer.remove(child); continue }
              const knownEntry = knownMap.get(childKey)
              if (current.isDirectory()) {
                let oldDir = null
                if (knownEntry?.kind === 'directory') {
                  try { oldDir = reader.stat(knownEntry.path) } catch (error) { if (error.code !== 'ENOENT') throw error }
                }
                const replaced = !oldDir?.isDirectory() || stamp(oldDir) !== stamp(current)
                if (replaced) {
                  writer.remove(child)
                  if (knownEntry?.path && knownEntry.path !== child) writer.remove(knownEntry.path)
                }
                writer.directory(child, current, folder)
                if (recursiveNow || replaced) queue.push({ target: child, recursive: true })
              } else if (current.isFile()) {
                if (knownEntry?.kind === 'directory') writer.remove(knownEntry.path)
                else if (knownEntry?.kind === 'file' && knownEntry.path !== child) writer.remove(knownEntry.path)
                writer.file(child, current, folder); writer.clearIssues(child, false); checked++
              }
            } catch (error) {
              if (error.code === 'ABORT_ERR') throw error
              if (['ENOENT', 'ENOTDIR'].includes(error.code)) writer.remove(child)
              else writer.issue(child, error.code || 'EIO')
            }
          }
        }
        for await (const entry of stream) {
          check()
          const child = path.join(target, entry.name), childKey = key(child); seen.add(childKey)
          if (excluded(child)) { writer.remove(child); continue }
          pendingEntries.push({ child, childKey })
          if (pendingEntries.length === 64) await flushEntries()
        }
        await flushEntries()
        // Only successful enumeration proves that an old name disappeared.
        for (const old of known) if (!seen.has(key(old.path))) writer.remove(old.path)
        directories++
      } catch (error) {
        if (error.code === 'ABORT_ERR' || key(target) === key(root) && ['ENOENT', 'ENODEV', 'EIO'].includes(error.code)) throw error
        if (['ENOENT', 'ENOTDIR'].includes(error.code) && key(target) !== key(root)) writer.remove(target)
        else writer.issue(target, error.code || 'EIO')
      }
      onProgress({ phase: '正在更新变动位置', files: checked, changedDirectories: directories, pendingDirectories: queue.length - cursor })
      await new Promise(resolve => setImmediate(resolve))
    }
    check()
    if (stamp(await io.lstat(root, { bigint: true })) !== snapshot.state.rootIdentity) throw gap('同步期间磁盘已变化，原记录已保留。')
    // An unresolved earlier change is not proved resolved by a later successful update.
    const unresolved = Math.max(snapshot.state.journalUnresolved || 0, plan.unresolved)
    const counts = writer.counts(), partial = counts.unreadable > 0 || unresolved > 0 || Boolean(snapshot.state.excludedRoots?.length)
    const state = { ...snapshot.state, ...counts, journal: plan.point, journalUnresolved: unresolved,
      scannedAt: new Date().toISOString(), partial, ...(snapshot.state.scopeComplete === undefined ? {} : { scopeComplete: !partial }), syncMode: 'incremental',
      synchronizedFiles: checked, synchronizedDirectories: directories, changedRecords: plan.changedRecords,
      permissionDecision: snapshot.state.permissionDecision === 'attempted' ? 'attempted' : counts.permissions ? 'deferred' : undefined }
    writer.finish(state)
    return state
  } catch (error) { writer.close(); throw error }
  finally { reader.close() }
}
async function hasMetadataChanges(snapshot, plan, { io = fs, probe = inspectStoragePath, signal } = {}) {
  if (plan.paths.length || plan.unresolved && !snapshot.state.partial) return true
  const reader = indexReader(snapshot.filename)
  try {
    for (let start = 0; start < plan.files.length; start += 64) {
      if (signal?.aborted) throw Object.assign(Error('同步已停止。'), { code: 'ABORT_ERR' })
      const targets = plan.files.slice(start, start + 64)
      const decisions = probe === inspectStoragePath ? await inspectStoragePaths(targets) : null
      let changed = false
      for (let chunk = 0; chunk < targets.length; chunk += 8) {
        if (signal?.aborted) throw Object.assign(Error('同步已停止。'), { code: 'ABORT_ERR' })
        const slice = targets.slice(chunk, chunk + 8).map((target, index) => ({ target, old: reader.file(target), decision: decisions ? decisions[chunk + index] : null }))
        const results = await Promise.all(slice.map(async ({ target, old, decision }) => {
          try {
            const allowed = decision ? decision.allowed : (await probe(target)).allowed
            if (!allowed) return true
            const stat = await io.lstat(target, { bigint: true })
            return !old || old.path !== target || !stat.isFile() || stat.isSymbolicLink() || BigInt(old.bytes) !== stat.size || old.fileIdentity.ino !== String(stat.ino) || old.fileIdentity.dev !== String(stat.dev) || old.mtimeNs !== String(stat.mtimeNs) || old.ctimeNs !== String(stat.ctimeNs) || old.birthtimeNs !== String(stat.birthtimeNs) || old.links !== Number(stat.nlink)
          } catch (error) { return !['ENOENT', 'ENOTDIR'].includes(error.code) || Boolean(old) }
        }))
        if (results.some(Boolean)) { changed = true; break }
      }
      if (signal?.aborted) throw Object.assign(Error('同步已停止。'), { code: 'ABORT_ERR' })
      if (changed) return true
    }
    return false
  } finally { reader.close() }
}
module.exports = { validatePoint, changedDirectories, reconcileChanges, hasMetadataChanges }
