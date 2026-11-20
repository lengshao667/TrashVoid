const fs = require('node:fs/promises')
const path = require('node:path')
const { Worker } = require('node:worker_threads')
const { randomUUID, createHash } = require('node:crypto')
const { indexReader, indexWriter, openIndex, key, stamp, inside } = require('./unified-index-store')

const ownedName = /^snapshot-[a-f0-9-]{36}\.sqlite$/
const analysisName = /^analysis-[a-f0-9-]{36}\.sqlite$/
function createUnifiedIndex({ directory, storageRoots = () => [], excludedRoots = () => [], onProgress = () => {}, scan = workerScan,
  changeJournal = null, syncInterval = 15000, canSynchronize = () => true, onSynchronized = async () => {}, withSyncWrite = task => task() } = {}) {
  const jobs = new Map(), current = new Map()
  const reconcileRunner = createReconcileRunner()
  const permissionWaiters = new Map()
  const filesystemClosers = new Set()
  const analyses = new Set(), retired = new Set(), retained = new Map()
  let retireTimer
  let clearing = false, generation = 0, readers = 0, manuallyCleared = false, disposed = false
  let preparation = Promise.resolve()
  let syncTimer
  const paused = new Set()
  const location = () => typeof directory === 'function' ? directory() : directory
  function scheduleSync() {
    if (!changeJournal || syncTimer || disposed || !syncInterval) return
    syncTimer = setInterval(() => {
      if (disposed || manuallyCleared || clearing || !canSynchronize()) return
      for (const snapshot of current.values()) {
        if (!snapshot.state.journal || paused.has(key(snapshot.root)) || jobs.has(key(snapshot.root))) continue
        ensure(snapshot.root, { refresh: true, automatic: true }).catch(() => {})
      }
    }, syncInterval)
    syncTimer.unref()
  }
  async function saveState(filename, state) {
    const db = openIndex(filename, { readOnly: false })
    try { db.prepare('INSERT OR REPLACE INTO meta VALUES(?,?)').run('state', JSON.stringify(state)) } finally { db.close() }
  }
  async function saveCursor(root, snapshot, state) {
    const base = await prepare(), reference = path.join(base, manifestName(root)), old = await previous(root)
    if (!old || old.currentFile && old.currentFile !== path.basename(snapshot.filename)) throw Error('文件记录引用已经变化。')
    const temporary = reference + '.' + randomUUID() + '.new'
    await fs.writeFile(temporary, JSON.stringify({ ...old, journal: state.journal, syncedAt: state.syncedAt, journalUnresolved: state.journalUnresolved }), { flag: 'wx', mode: 0o600 })
    await fs.rename(temporary, reference)
  }
  function prepare() {
    const pending = preparation.catch(() => {}).then(prepareDirectory)
    preparation = pending
    return pending
  }
  async function prepareDirectory() {
    const base = location()
    if (!path.isAbsolute(base || '') || path.dirname(base) === base) throw Error('扫描记录目录无效。')
    await fs.mkdir(base, { recursive: true })
    let cursor = base
    while (true) {
      if ((await fs.lstat(cursor)).isSymbolicLink()) throw Error('扫描记录位置包含链接，已停止。')
      const parent = path.dirname(cursor); if (parent === cursor) break; cursor = parent
    }
    const marker = path.join(base, 'owner.json')
    try {
      if ((await fs.lstat(marker)).isSymbolicLink()) throw Error('扫描记录标记包含链接。')
      if (JSON.parse(await fs.readFile(marker, 'utf8')).kind !== 'TV-unified-index-directory-v1') throw Error('记录目录归属不明，原内容已保留。')
    } catch (error) {
      if (error.code !== 'ENOENT') throw error
      if ((await fs.readdir(base)).length) throw Error('记录目录包含未知内容，已保留。')
      try { await fs.writeFile(marker, JSON.stringify({ kind: 'TV-unified-index-directory-v1' }), { flag: 'wx', mode: 0o600 }) }
      catch (writeError) {
        if (writeError.code !== 'EEXIST' || (await fs.lstat(marker)).isSymbolicLink() || JSON.parse(await fs.readFile(marker, 'utf8')).kind !== 'TV-unified-index-directory-v1') throw writeError
      }
    }
    if (!clearing) await sweep(base)
    return base
  }
  async function sweep(base) {
    const entries = await fs.readdir(base, { withFileTypes: true }), referenced = new Set()
    for (const entry of entries) if (entry.isFile() && /^volume-[a-f0-9]{24}\.json$/.test(entry.name)) {
      try {
        const value = JSON.parse(await fs.readFile(path.join(base, entry.name), 'utf8'))
        if (value.kind === 'TV-unified-index-reference-v1') for (const file of [value.file, value.currentFile, value.completeFile]) if (ownedName.test(file || '')) referenced.add(file)
      } catch {}
    }
    const active = new Set([...current.values()].map(value => value.filename).concat([...jobs.values()].map(value => value.filename), [...analyses]))
    for (const entry of entries) {
      const journal = /^(?:snapshot|analysis)-[a-f0-9-]{36}\.sqlite\.pending\.json$/.test(entry.name)
      if (!journal || !entry.isFile()) continue
      let value
      try { value = JSON.parse(await fs.readFile(path.join(base, entry.name), 'utf8')) } catch { continue }
      if (value.kind !== 'TV-unified-record-pending-v1' || !(ownedName.test(value.file || '') || analysisName.test(value.file || ''))) continue
      const target = path.join(base, value.file)
      if (active.has(target)) continue
      if (referenced.has(value.file)) continue
      if (!require('./scan-record-ownership').recordOwnership(target)) continue
      try { await removeOwned(target) } catch { continue }
    }
    for (const entry of entries) {
      if (!entry.isFile() || !(ownedName.test(entry.name) || analysisName.test(entry.name)) || referenced.has(entry.name) || active.has(path.join(base, entry.name))) continue
      try { await removeOwned(path.join(base, entry.name)) } catch {}
    }
  }
  async function journal(filename) {
    const stat = await fs.lstat(filename, { bigint: true }).catch(() => null)
    await fs.writeFile(filename + '.pending.json', JSON.stringify({ kind: 'TV-unified-record-pending-v1', file: path.basename(filename), ...(stat ? { identity: require('./scan-record-ownership').identity(stat) } : {}) }), { flag: 'wx', mode: 0o600 })
  }
  const manifestName = root => 'volume-' + createHash('sha256').update(key(root)).digest('hex').slice(0, 24) + '.json'
  async function previous(root) {
    const base = await prepare(), filename = path.join(base, manifestName(root))
    try {
      if ((await fs.lstat(filename)).isSymbolicLink()) throw Error('扫描记录包含链接。')
      const value = JSON.parse(await fs.readFile(filename, 'utf8'))
      if (value.kind !== 'TV-unified-index-reference-v1' || value.root !== key(root) || !ownedName.test(value.file)) throw Error('扫描记录损坏，原文件已保留。')
      return value
    } catch (error) { if (error.code === 'ENOENT') return null; throw error }
  }
  async function removeOwned(filename) {
    if (path.dirname(filename) !== location() || !(ownedName.test(path.basename(filename)) || analysisName.test(path.basename(filename)))) throw Error('扫描记录删除范围无效。')
    if (!clearing && ownedName.test(path.basename(filename))) {
      if (readers || retained.has(filename)) throw Object.assign(Error('扫描记录仍在读取中。'), { code: 'EBUSY' })
      for (const analysis of analyses) {
        let db
        try {
          db = require('./indexed-analysis-store').openAnalysis(analysis)
          if (db.prepare('SELECT 1 FROM scopes WHERE filename=? LIMIT 1').get(filename)) throw Object.assign(Error('扫描记录仍被结果使用。'), { code: 'EBUSY' })
        } catch (error) { if (error.code === 'EBUSY') throw error }
        finally { db?.close() }
      }
    }
    const ownership = require('./scan-record-ownership').recordOwnership(filename)
    if (ownership === false) throw Error('记录文件身份已变化，已保留，未删除。')
    if (ownership !== true) {
      if (analysisName.test(path.basename(filename))) require('./indexed-analysis-store').openAnalysis(filename).close()
      else { const reader = indexReader(filename); reader.close() }
    }
    await fs.unlink(filename)
    analyses.delete(filename); retired.delete(filename)
    await fs.unlink(filename + '.pending.json').catch(() => {})
  }
  function retire(filename) {
    if (!filename) return
    retired.add(filename)
    if (retireTimer || disposed) return
    retireTimer = setTimeout(async () => {
      retireTimer = null
      for (const target of [...retired]) {
        try { await removeOwned(target) } catch (error) { if (!['EBUSY', 'EPERM', 'EACCES'].includes(error.code)) retired.delete(target) }
      }
      if (retired.size && !disposed) retire([...retired][0])
    }, 1000)
    retireTimer.unref()
  }
  function permissionGate(snapshot) {
    if (!snapshot.state.permissions || snapshot.state.permissionDecision) return
    const old = permissionWaiters.get(key(snapshot.root))
    if (old?.generation === snapshot.generation) return
    old?.resolve(snapshot)
    let resolve
    const promise = new Promise(done => { resolve = done })
    permissionWaiters.set(key(snapshot.root), { generation: snapshot.generation, promise, resolve })
  }
  async function acceptReadable(snapshot) {
    const base = await prepare(), baseline = await previous(snapshot.root)
    let completeFile = baseline?.completeFile || null
    if (!completeFile && baseline?.file) {
      const reader = indexReader(path.join(base, baseline.file))
      try { if (!reader.state.partial && reader.state.rootIdentity === snapshot.state.rootIdentity) completeFile = baseline.file }
      finally { reader.close() }
    }
    if (baseline?.rootIdentity && baseline.rootIdentity !== snapshot.state.rootIdentity) completeFile = null
    const reference = path.join(base, manifestName(snapshot.root)), temporary = reference + '.' + randomUUID() + '.new'
    const filename = path.basename(snapshot.filename)
    await fs.writeFile(temporary, JSON.stringify({ kind: 'TV-unified-index-reference-v1', root: key(snapshot.root), rootIdentity: snapshot.state.rootIdentity,
      file: completeFile || filename, completeFile, currentFile: filename, scannedAt: snapshot.state.scannedAt, journal: snapshot.state.journal }), { flag: 'wx', mode: 0o600 })
    await fs.rename(temporary, reference)
    const old = baseline?.currentFile || (baseline && !completeFile ? baseline.file : null)
    if (old && old !== filename && old !== completeFile) {
      const target = path.join(base, old)
      retire(target)
    }
  }
  async function ensure(root, { refresh = false, automatic = false, rebuild = false } = {}) {
    if (disposed) throw Error('扫描服务已停止。')
    root = path.resolve(root)
    if (manuallyCleared) throw Error('扫描记录已清除，请先开始完整扫描；后台不会立即重建。')
    if (clearing) throw Error('扫描记录正在清除。')
    if (!automatic && (refresh || rebuild)) paused.delete(key(root))
    if (changeJournal && paused.has(key(root)) && !refresh && !current.has(key(root))) throw Error('文件记录已暂停，可在侧栏继续同步。')
    if (jobs.has(key(root))) { const job = jobs.get(key(root)); if (changeJournal && !refresh && current.has(key(root))) return current.get(key(root)); if (refresh) job.refresh = true; return job.promise }
    let active = current.get(key(root))
    const name = 'snapshot-' + randomUUID() + '.sqlite', filename = path.join(location(), name)
    const cancellation = new SharedArrayBuffer(4), revision = generation
    const job = { cancellation, filename, promise: null, refresh }
    jobs.set(key(root), job)
    job.promise = (async () => {
      let journalCreated = false
      try {
        const stat = await fs.lstat(root, { bigint: true })
        if (disposed || revision !== generation || Atomics.load(new Int32Array(cancellation), 0)) throw Error('扫描已停止，原记录保持不变。')
        if (!job.refresh && active && active.state.rootIdentity === stamp(stat)) return active
        const base = await prepare()
        const baseline = await previous(root)
        if (changeJournal && !active && !rebuild && baseline?.rootIdentity === stamp(stat)) {
          const recorded = baseline.currentFile || baseline.file
          if (!ownedName.test(recorded)) throw Error('文件记录引用无效。')
          const reader = indexReader(path.join(base, recorded))
          try {
            if (baseline.journalUnresolved != null && (!Number.isSafeInteger(baseline.journalUnresolved) || baseline.journalUnresolved < 0)) throw Error('文件记录状态无效。')
            const unresolved = Math.max(reader.state.journalUnresolved || 0, baseline.journalUnresolved || 0)
            if (reader.state.rootIdentity === stamp(stat)) active = { root, filename: path.join(base, recorded), generation: recorded, state: { ...reader.state,
              ...(baseline.journal ? { journal: baseline.journal } : {}), journalUnresolved: unresolved, partial: reader.state.partial || unresolved > 0,
              ...(reader.state.scopeComplete === undefined ? {} : { scopeComplete: reader.state.scopeComplete && unresolved === 0 }) } }
          }
          finally { reader.close() }
          if (active) { current.set(key(root), active); onProgress({ ...active.state, root, generation: active.generation, state: 'scanning', updating: true, phase: '正在同步文件变化' }) }
        }
        if (active && active.state.rootIdentity !== stamp(stat)) active = null
        const signal = { get aborted() { return Atomics.load(new Int32Array(cancellation), 0) !== 0 } }
        let synchronizationMode = active?.state.journal && !rebuild ? 'incremental' : 'baseline'
        const progress = value => onProgress({ ...value, root, state: 'scanning', updating: Boolean(baseline), mode: value.mode || synchronizationMode, rebuildReason })
        let state, point, rebuildReason
        if (changeJournal && active?.state.journal && !rebuild) {
          progress({ phase: '正在同步文件变化', files: active.state.files })
          try {
            const { changedDirectories, hasMetadataChanges } = require('./unified-index-sync')
            const syncExclusions = [base, ...excludedRoots()]
            const plan = await changedDirectories(root, active, changeJournal, { excludedRoots: syncExclusions, signal, onProgress: progress })
            if (!await hasMetadataChanges(active, plan, { signal })) {
              const previousPoint = active.state.journal, unresolved = Math.max(active.state.journalUnresolved || 0, plan.unresolved)
              const nextState = { ...active.state, journal: plan.point, journalUnresolved: unresolved, syncedAt: new Date().toISOString(), syncUnavailable: false }
              if (JSON.stringify(previousPoint) !== JSON.stringify(plan.point) || unresolved !== (active.state.journalUnresolved || 0)) await saveCursor(root, active, nextState)
              active.state = nextState
              onProgress({ ...active.state, root, generation: active.generation, state: active.state.partial ? 'partial' : 'complete', changed: false, mode: 'incremental' })
              scheduleSync(); return active
            }
            await journal(filename); journalCreated = true
            state = await withSyncWrite(() => reconcileRunner.run(active, filename, plan, { excludedRoots: syncExclusions, storageRoots: storageRoots(), cancellation, onProgress: progress }))
          } catch (error) {
            if (error.code === 'EJOURNAL_GAP') rebuildReason = error.message
            else throw error
          }
        }
        if (!state) {
          synchronizationMode = 'baseline'
          if (changeJournal) {
            try { point = await changeJournal.query(root); await changeJournal.read(root, point, point.next, point.next) }
            catch (error) { point = null; if (active && !rebuild) throw error }
          }
          if (!journalCreated) { await journal(filename); journalCreated = true }
          progress({ phase: rebuildReason || (baseline ? '正在重新建立文件记录' : '正在建立文件记录'), mode: 'baseline' })
          state = await scan(root, filename, { cancellation, storageRoots: storageRoots(), excludedRoots: changeJournal ? [base] : [], onProgress: progress, elevated: elevationAllowed() })
          if (changeJournal) {
            state = { ...state, journal: state.scopeRootsUnreadable || state.wideIdentity ? null : point || null, syncMode: 'baseline', syncUnavailable: !point || Boolean(state.scopeRootsUnreadable || state.wideIdentity), ...(state.permissions ? { permissionDecision: 'deferred' } : {}) }
            await saveState(filename, state)
          }
        }
        if (revision !== generation || Atomics.load(new Int32Array(cancellation), 0)) throw Error('扫描已停止，原记录保持不变。')
        const snapshot = { filename, state, root, generation: name }
        // A partial current result is viewable, but cannot overwrite a complete baseline.
        if (!state.partial) {
          const reference = path.join(base, manifestName(root)), temporary = reference + '.' + randomUUID() + '.new'
          await fs.writeFile(temporary, JSON.stringify({ kind: 'TV-unified-index-reference-v1', root: key(root), rootIdentity: state.rootIdentity, file: name, currentFile: name, completeFile: name, scannedAt: state.scannedAt, journal: state.journal }), { flag: 'wx', mode: 0o600 })
          await fs.rename(temporary, reference)
        }
        current.set(key(root), snapshot)
        permissionGate(snapshot)
        if (!state.permissions || state.permissionDecision) permissionWaiters.get(key(root))?.resolve(snapshot)
        if (state.partial && (!state.permissions || state.permissionDecision)) await acceptReadable(snapshot)
        const baselineFile = baseline ? path.join(base, baseline.file) : null
        const referenced = new Set([baseline?.file, baseline?.currentFile, baseline?.completeFile].filter(Boolean).map(file => path.join(base, file)))
        const oldFiles = new Set([active?.filename && (!state.partial || !referenced.has(active.filename)) ? active.filename : null, ...(!state.partial ? referenced : [])].filter(Boolean))
        for (const old of oldFiles) if (old !== filename) retire(old)
        if (changeJournal && active) await onSynchronized({ root, generation: name }).catch(() => {})
        onProgress({ ...state, root, state: state.partial ? 'partial' : 'complete', generation: name, changed: Boolean(active), mode: state.syncMode })
        scheduleSync()
        return snapshot
      } catch (error) {
        // Failed candidates are never promoted or used as current results.
        if (error.code !== 'EEXIST' && require('./scan-record-ownership').recordOwnership(filename) === true) await fs.unlink(filename).catch(() => {})
        if (journalCreated) await fs.unlink(filename + '.pending.json').catch(() => {})
        const cancelled = Atomics.load(new Int32Array(cancellation), 0) !== 0
        if (changeJournal && active && !cancelled) { active.state.syncUnavailable = true; if (automatic && error.code !== 'TV_OPERATION_BUSY') paused.add(key(root)) }
        onProgress({ ...(active?.state || {}), root, generation: active?.generation, state: cancelled ? 'stopped' : active ? 'stale' : 'stopped', message: error.code === 'EJOURNAL' ? '暂时无法读取文件变化，原记录已保留。请重试或重新建立记录。' : error.message, syncUnavailable: Boolean(active) && !cancelled })
        throw error
      } finally { if (jobs.get(key(root)) === job) jobs.delete(key(root)) }
    })()
    return job.promise
  }
  function cancel(root) { paused.add(key(root)); const job = jobs.get(key(root)); if (job) Atomics.store(new Int32Array(job.cancellation), 0, 1); return Boolean(job) }
  async function read(root, task) {
    const snapshot = await ensure(root)
    const reader = indexReader(snapshot.filename)
    readers++
    try { return await task(reader, snapshot) } finally { reader.close(); readers-- }
  }
  async function ready(root) {
    let snapshot = await ensure(root)
    while (snapshot.state.permissions && !snapshot.state.permissionDecision) {
      permissionGate(snapshot)
      await permissionWaiters.get(key(root)).promise
      if (disposed) throw Error('扫描服务已停止。')
      snapshot = current.get(key(root))
      if (!snapshot) throw Error('扫描已停止或记录已清除。')
    }
    return snapshot
  }
  function permissionPlan(root, expectedGeneration) {
    root = path.resolve(root)
    const active = current.get(key(root))
    if (!active) throw Error('没有可补扫的当前记录，请先完整扫描。')
    if (!expectedGeneration || active.generation !== expectedGeneration) throw Error('当前扫描已变化，请查看新的权限提示。')
    const reader = indexReader(active.filename)
    let issues
    try { issues = reader.issues().filter(row => ['EACCES', 'EPERM'].includes(row.code)) } finally { reader.close() }
    const targets = []
    for (const row of issues.sort((a, b) => a.path.length - b.path.length || a.path.localeCompare(b.path))) {
      if (!path.isAbsolute(row.path) || row.path.includes('\0') || !inside(row.path, root)) throw Error('补扫记录的位置超出本次范围。')
      if (!targets.some(parent => inside(row.path, parent))) targets.push(path.resolve(row.path))
    }
    targets.sort()
    const scopeToken = createHash('sha256').update(JSON.stringify({ root: key(root), identity: active.state.rootIdentity, generation: active.generation, targets })).digest('hex')
    return { root, generation: active.generation, scopeToken, issueCount: issues.length, targetCount: targets.length, targets }
  }
  async function retryPermissions(root, elevatedRead, expectedGeneration, expectedScopeToken) {
    root = path.resolve(root)
    if (clearing || jobs.has(key(root))) throw Error('请等待当前扫描结束。')
    const active = current.get(key(root))
    if (!active) throw Error('没有可补扫的当前记录，请先完整扫描。')
    if (expectedGeneration && active.generation !== expectedGeneration) throw Error('当前扫描已变化，请查看新的权限提示。')
    const plan = permissionPlan(root, expectedGeneration || active.generation), targets = plan.targets
    if (expectedScopeToken != null && expectedScopeToken !== plan.scopeToken) throw Error('补扫范围已变化，请重新查看授权位置。')
    if (!targets.length) return active
    const cancellation = new SharedArrayBuffer(4), job = { cancellation, promise: null }
    const filename = path.join(location(), 'snapshot-' + randomUUID() + '.sqlite')
    job.filename = filename
    jobs.set(key(root), job)
    job.promise = (async () => {
      let writer
      try {
        await prepare()
        const baseline = await previous(root)
        await fs.copyFile(active.filename, filename, require('node:fs').constants.COPYFILE_EXCL)
        await journal(filename)
        writer = indexWriter(filename, { append: true })
        writer.beginPermissionRepair(targets)
        for (const target of targets) writer.clearIssues(target)
        const completed = new Set(), observed = new Set()
        let permissionFiles = 0, lastProgress = 0
        const progress = (force = false) => {
          if (!force && Date.now() - lastProgress < 200) return
          lastProgress = Date.now()
          onProgress({ ...active.state, root, generation: active.generation, state: 'scanning', mode: 'permission-repair',
            phase: '正在补扫需要权限的位置', permissionTargets: targets.length, permissionCompleted: completed.size, permissionFiles })
        }
        const signal = new AbortController()
        const timer = setInterval(() => { if (Atomics.load(new Int32Array(cancellation), 0)) signal.abort() }, 50)
        progress(true)
        try {
          await elevatedRead({ root, rootIdentity: active.state.rootIdentity, targets, excludedRoots: active.state.excludedRoots || [], storageRoots: storageRoots(), coverageProtocol: 1 }, {
            signal: signal.signal,
            onRecord: row => {
              if (signal.signal.aborted || Atomics.load(new Int32Array(cancellation), 0)) throw Error('补扫已停止，原记录保持不变。')
              if (!inside(row.path, root) || !targets.some(target => inside(row.path, target))) throw Error('补扫返回的位置超出本次范围。')
              if (active.state.excludedRoots?.some(excluded => inside(row.path, excluded))) throw Error('补扫返回了本次已排除的内部目录，原结果保持不变。')
              if (row.type === 'target-done') {
                if (!targets.some(target => key(row.path) === key(target)) || completed.has(key(row.path)) || !observed.has(key(row.path))) throw Error('补扫范围完成记录无效。')
                completed.add(key(row.path)); progress(true); return
              }
              if (!['entry', 'issue'].includes(row.type)) throw Error('补扫返回的记录类型无效。')
              if (targets.some(target => completed.has(key(target)) && inside(row.path, target))) throw Error('补扫位置完成后又返回了记录。')
              if (targets.some(target => key(row.path) === key(target))) observed.add(key(row.path))
              if (row.type === 'issue') { if (row.code !== 'ENOENT') writer.issue(row.path, row.code); return }
              const parent = row.path === root ? null : writer.directory(path.dirname(row.path))
              if (row.kind === 'directory') writer.directory(row.path, row.stat, parent)
              else if (row.kind === 'file') { writer.file(row.path, row.stat, parent); permissionFiles++ }
              else throw Error('补扫返回的文件类型无效。')
              progress()
            }
          })
        } finally { clearInterval(timer) }
        if (signal.signal.aborted || Atomics.load(new Int32Array(cancellation), 0)) throw Error('补扫已停止，原记录保持不变。')
        if (completed.size !== targets.length) throw Error('补扫范围尚未全部完成，原记录保持不变。')
        if (stamp(await fs.lstat(root, { bigint: true })) !== active.state.rootIdentity) throw Error('磁盘身份已变化，原记录保持不变。')
        if (signal.signal.aborted || Atomics.load(new Int32Array(cancellation), 0)) throw Error('补扫已停止，原记录保持不变。')
        writer.finishPermissionRepair()
        const counts = writer.counts()
        const partial = counts.unreadable > 0 || (active.state.journalUnresolved || 0) > 0 || Boolean(active.state.excludedRoots?.length)
        const state = { ...active.state, ...counts, scannedAt: new Date().toISOString(), partial, scopeComplete: !partial, permissionDecision: 'attempted' }
        writer.finish(state); writer = null
        const snapshot = { root, filename, state, generation: path.basename(filename) }
        if (!state.partial) {
          const reference = path.join(location(), manifestName(root)), temporary = reference + '.' + randomUUID() + '.new'
          await fs.writeFile(temporary, JSON.stringify({ kind: 'TV-unified-index-reference-v1', root: key(root), rootIdentity: state.rootIdentity, file: path.basename(filename), currentFile: path.basename(filename), completeFile: path.basename(filename), scannedAt: state.scannedAt }), { flag: 'wx', mode: 0o600 })
          await fs.rename(temporary, reference)
        }
        current.set(key(root), snapshot)
        if (state.partial) await acceptReadable(snapshot)
        permissionWaiters.get(key(root))?.resolve(snapshot)
        const baselineFile = baseline ? path.join(location(), baseline.file) : null
        const oldFiles = new Set([active.filename, ...(!state.partial ? [baseline?.file, baseline?.currentFile, baseline?.completeFile].filter(Boolean).map(file => path.join(location(), file)) : [])])
        for (const old of oldFiles) if (old !== filename && (!state.partial || old !== baselineFile)) retire(old)
        onProgress({ ...state, root, generation: snapshot.generation, state: state.partial ? 'partial' : 'complete' })
        return snapshot
      } catch (error) {
        try { writer?.close() } catch {}
        if (error.code !== 'EEXIST' && require('./scan-record-ownership').recordOwnership(filename) === true) {
          await fs.unlink(filename).catch(() => {})
          await fs.unlink(filename + '.pending.json').catch(() => {})
        }
        active.state.permissionDecision = 'attempted'
        await acceptReadable(active).catch(() => {})
        permissionWaiters.get(key(root))?.resolve(active)
        onProgress({ ...active.state, root, generation: active.generation, state: 'partial', message: error.message })
        throw error
      } finally { if (jobs.get(key(root)) === job) jobs.delete(key(root)) }
    })()
    return job.promise
  }
  async function skipPermissions(root, token, decision = 'skipped') {
    const snapshot = current.get(key(root))
    if (!snapshot || snapshot.generation !== token) throw Error('当前扫描已变化。')
    snapshot.state.permissionDecision = decision
    await acceptReadable(snapshot)
    permissionWaiters.get(key(root))?.resolve(snapshot)
    return { skipped: true }
  }
  async function filesystem(root, { signal } = {}) {
    const snapshot = await require('./unified-runtime').waitForIndex({ ensure, ready }, root, signal), reader = indexReader(snapshot.filename)
    readers++
    let closed = false, measurements, closing
    const close = () => {
      if (closed) return closing
      closed = true; reader.close()
      return closing = Promise.resolve(measurements?.dispose()).finally(() => { readers--; filesystemClosers.delete(close) })
    }
    filesystemClosers.add(close)
    const stat = async (target, options) => {
      const value = reader.stat(target)
      if (options?.bigint) return value
      return { ...value, size: Number(value.size), nlink: Number(value.nlink), dev: Number(value.dev), ino: Number(value.ino) }
    }
    return { lstat: stat, stat,
      readdir: async target => reader.children(target).map(row => ({ name: row.name, isDirectory: () => row.kind === 'directory', isFile: () => row.kind === 'file', isSymbolicLink: () => false })),
      measure: async target => {
        if (closed) throw Error('扫描记录已关闭。')
        measurements ||= require('./file-read-session').createFileReadSession({ indexFilename: snapshot.filename }, { signal })
        return measurements.request('measure', target)
      },
      close, snapshot }
  }
  async function *files(root, target = root, options = {}) {
    const snapshot = options.snapshot || await ensure(root), reader = indexReader(snapshot.filename)
    readers++
    try {
      let count = 0
      for (const row of reader.files(target, options)) { yield row; if (++count % 256 === 0) await new Promise(resolve => setImmediate(resolve)) }
    } finally { reader.close(); readers-- }
  }
  async function info() {
    const base = await prepare()
    let bytes = 0
    for (const entry of await fs.readdir(base, { withFileTypes: true })) {
      if (!entry.isFile() || !(ownedName.test(entry.name) || analysisName.test(entry.name) || /^volume-[a-f0-9]{24}\.json$/.test(entry.name))) continue
      bytes += (await fs.lstat(path.join(base, entry.name))).size
    }
    return { bytes, busy: jobs.size > 0 || readers > 0, suspended: manuallyCleared, activeDrives: [...jobs.keys()] }
  }
  async function clear() {
    if (jobs.size || readers || clearing) throw Error('请先停止扫描，或等待扫描结束。')
    clearing = true
    try {
      clearTimeout(retireTimer); retireTimer = null
      const base = await prepare()
      const entries = await fs.readdir(base, { withFileTypes: true })
      if (entries.some(entry => (ownedName.test(entry.name) || analysisName.test(entry.name) || /^volume-[a-f0-9]{24}\.json$/.test(entry.name)) && !entry.isFile())) throw Error('部分记录不是普通文件，已保留，未继续清除。')
      // Validate every target before removing anything; unknown files stay untouched.
      const candidates = entries.filter(entry => entry.isFile() && (ownedName.test(entry.name) || analysisName.test(entry.name)))
      for (const entry of candidates) {
        const target = path.join(base, entry.name), ownership = require('./scan-record-ownership').recordOwnership(target)
        if (ownership === false) throw Error('部分记录文件身份已变化，已保留。')
        if (ownership !== true) {
          if (analysisName.test(entry.name)) require('./indexed-analysis-store').openAnalysis(target).close()
          else { const reader = indexReader(target); reader.close() }
        }
      }
      const references = entries.filter(entry => /^volume-[a-f0-9]{24}\.json$/.test(entry.name) && entry.isFile())
      for (const entry of references) {
        const value = JSON.parse(await fs.readFile(path.join(base, entry.name), 'utf8'))
        if (value.kind !== 'TV-unified-index-reference-v1') throw Error('部分记录归属无法确认，已保留。')
      }
      generation++; current.clear(); manuallyCleared = true
      for (const gate of permissionWaiters.values()) gate.resolve(null)
      permissionWaiters.clear()
      for (const entry of candidates) await removeOwned(path.join(base, entry.name))
      for (const entry of references) await fs.unlink(path.join(base, entry.name))
      retired.clear()
      return { cleared: true }
    } finally { clearing = false; if (retired.size) retire([...retired][0]) }
  }
  function invalidate(root) { if (root) current.delete(key(root)); else current.clear() }
  // Removing a few thousand cache files one at a time used to open the index and
  // rebuild a temp table for every single file, which dwarfed the recycle cost.
  // One pass per record keeps the same bookkeeping with a single connection.
  async function forgetMissingMany(targets) {
    const groups = new Map()
    for (const target of targets || []) {
      const root = rootFor(target), snapshot = current.get(key(root))
      if (!snapshot || key(target) === key(root)) continue
      const group = groups.get(snapshot.filename) || { snapshot, root, paths: [] }
      group.paths.push(target)
      groups.set(snapshot.filename, group)
    }
    for (const { snapshot, root, paths } of groups.values()) {
      const release = retain(snapshot)
      readers++
      try {
        const state = await new Promise((resolve, reject) => {
          const worker = new Worker(path.join(__dirname, 'index-removal-worker.js'), { workerData: { root, snapshot, paths } })
          let settled = false
          worker.once('message', value => { settled = true; value.error ? reject(Error(value.error)) : resolve(value.state) })
          worker.once('error', reject)
          worker.once('exit', code => { if (!settled) reject(Error(`记录更新进程退出（${code}）。`)) })
        })
        if (state) snapshot.state = state
        else if (current.get(key(root)) === snapshot) current.delete(key(root))
      } catch (error) {
        // The OS operation already succeeded. A busy database must not leave a
        // usable stale generation that can make the removed file reappear.
        if (current.get(key(root)) === snapshot) current.delete(key(root))
        throw error
      } finally { readers--; release() }
    }
  }
  async function forgetMissing(target) { return forgetMissingMany([target]) }
  async function dispose() {
    disposed = true; clearTimeout(retireTimer); clearInterval(syncTimer); changeJournal?.dispose?.()
    for (const job of jobs.values()) Atomics.store(new Int32Array(job.cancellation), 0, 1)
    current.clear(); for (const gate of permissionWaiters.values()) gate.resolve(null); permissionWaiters.clear()
    await Promise.allSettled([...jobs.values()].map(job => job.promise).concat([...filesystemClosers].map(close => close())))
    await reconcileRunner.dispose()
    for (const target of [...retired]) { try { await removeOwned(target) } catch {} }
  }
  function rootFor(target) {
    return [...current.values()].map(row => row.root).filter(root => inside(target, root)).sort((a, b) => b.length - a.length)[0] || path.parse(path.resolve(target)).root
  }
  const roots = () => Array.from(new Set([...current.values()].map(row => row.root).concat([...jobs.keys()])))
  function retain(snapshot) {
    const filename = snapshot.filename
    retained.set(filename, (retained.get(filename) || 0) + 1)
    let released = false
    return () => { if (!released) { released = true; const n = retained.get(filename) || 0; n > 1 ? retained.set(filename, n - 1) : retained.delete(filename) } }
  }
  async function removeAnalysis(filename) {
    try { await removeOwned(filename) }
    catch (error) { if (['EBUSY', 'EPERM', 'EACCES'].includes(error.code)) retire(filename); else throw error }
  }
  async function analysisFile() { const filename = path.join(await prepare(), 'analysis-' + randomUUID() + '.sqlite'); analyses.add(filename); await journal(filename); return filename }
  return { ensure, ready, read, files, filesystem, rootFor, roots, retain, analysisFile, removeAnalysis, forgetMissing, forgetMissingMany, permissionPlan, retryPermissions, skipPermissions, cancel, info, clear, invalidate, dispose,
    startManual: () => { manuallyCleared = false }, suspended: () => manuallyCleared, busy: () => jobs.size > 0 || readers > 0 }
}

// Asking Windows for administrator rights is a per-session decision: one prompt for
// the first full-volume scan, then either remembered consent or remembered refusal.
const elevation = { enabled: true, consent: 'unknown' }
function setElevationPreference(enabled) { elevation.enabled = enabled !== false }
function elevationAllowed() { return elevation.enabled && elevation.consent !== 'denied' }
function elevationState() { return { ...elevation } }

function workerScan(root, filename, { cancellation, storageRoots, excludedRoots, scopes, onProgress, elevated = elevationAllowed() }) {
  return new Promise((resolve, reject) => {
    const worker = new Worker(path.join(__dirname, 'unified-index-worker.js'), { workerData: { root, filename, cancellation, storageRoots, excludedRoots, scopes, elevated }, resourceLimits: { maxOldGenerationSizeMb: 256 } })
    let result, failure
    let cancelledAt = 0
    const stopTimer = setInterval(() => {
      if (!Atomics.load(new Int32Array(cancellation), 0)) return
      cancelledAt ||= Date.now()
      if (Date.now() - cancelledAt >= 2000) worker.terminate().catch(() => {})
    }, 100)
    stopTimer.unref()
    worker.on('message', value => {
      if (value.type === 'progress') onProgress(value.progress)
      else if (value.type === 'elevation') elevation.consent = value.outcome === 'granted' ? 'granted' : 'denied'
      else if (value.type === 'done') result = value.state
      else if (value.type === 'error') failure = Object.assign(Error(value.message), { code: value.code })
    })
    worker.on('error', error => { failure = error })
    worker.on('exit', code => {
      clearInterval(stopTimer)
      if (failure) reject(failure)
      else if (result && code === 0 && !Atomics.load(new Int32Array(cancellation), 0)) resolve(result)
      else reject(Object.assign(Error(cancelledAt || Atomics.load(new Int32Array(cancellation), 0) ? '扫描已停止，原记录保持不变。' : '扫描进程意外退出，原记录保持不变。'), { code: Atomics.load(new Int32Array(cancellation), 0) ? 'ABORT_ERR' : 'ESCAN_EXIT' }))
    })
  })
}
function createReconcileRunner({ idleMs = 15000 } = {}) {
  let worker, running, idleTimer, disposed = false, nextId = 0
  const retiring = new Set()
  const stopped = () => Object.assign(Error('同步已停止，原记录保持不变。'), { code: 'ABORT_ERR' })
  function finish(job, error, state) {
    if (running !== job) return
    running = null; clearInterval(job.stopTimer)
    if (worker && !disposed) {
      worker.unref()
      idleTimer = setTimeout(() => { retire().catch(() => {}) }, idleMs)
      idleTimer.unref()
    }
    error ? job.reject(error) : job.resolve(state)
  }
  function retire() {
    clearTimeout(idleTimer); idleTimer = null
    const previous = worker; worker = null
    if (!previous) return Promise.resolve()
    previous.ref()
    const done = new Promise(resolve => {
      const timer = setTimeout(() => previous.terminate().catch(() => {}), 2000)
      previous.once('exit', () => { clearTimeout(timer); resolve() })
      try { previous.postMessage({ type: 'dispose' }) } catch { previous.terminate().catch(() => {}) }
    })
    retiring.add(done); done.then(() => retiring.delete(done), () => retiring.delete(done))
    return done
  }
  function start() {
    if (worker) return worker
    const created = new Worker(path.join(__dirname, 'unified-sync-worker.js'), { resourceLimits: { maxOldGenerationSizeMb: 512 } })
    worker = created
    created.on('message', value => {
      const job = running
      if (worker !== created || !job || value.id !== job.id) return
      if (value.type === 'progress') { try { job.onProgress(value.progress) } catch {}; return }
      if (value.type === 'done') finish(job, Atomics.load(job.flag, 0) ? stopped() : null, value.state)
      else if (value.type === 'error') finish(job, Object.assign(Error(value.message), { code: value.code }))
    })
    created.on('error', error => { if (worker === created && running) running.failure = error })
    created.on('exit', code => {
      if (worker !== created) return
      worker = null
      if (running) finish(running, running.failure || (Atomics.load(running.flag, 0) ? stopped() : Object.assign(Error('文件记录更新意外退出，原记录保持不变。'), { code: 'ESCAN_EXIT', exitCode: code })))
    })
    return created
  }
  function run(snapshot, filename, plan, { cancellation, storageRoots, excludedRoots, onProgress = () => {} }) {
    if (disposed) return Promise.reject(Error('文件记录更新服务已停止。'))
    if (running) return workerReconcile(snapshot, filename, plan, { cancellation, storageRoots, excludedRoots, onProgress })
    const flag = new Int32Array(cancellation)
    if (Atomics.load(flag, 0)) return Promise.reject(stopped())
    clearTimeout(idleTimer); idleTimer = null
    const current = start(); current.ref()
    return new Promise((resolve, reject) => {
      const job = { id: ++nextId, flag, onProgress, resolve, reject, cancelledAt: 0, failure: null, stopTimer: null }
      running = job
      job.stopTimer = setInterval(() => {
        if (!Atomics.load(flag, 0)) return
        job.cancelledAt ||= Date.now()
        if (Date.now() - job.cancelledAt >= 2000) current.terminate().catch(() => {})
      }, 100)
      job.stopTimer.unref()
      try { current.postMessage({ type: 'run', id: job.id, snapshot, filename, plan, cancellation, storageRoots, excludedRoots }) }
      catch (error) { finish(job, error) }
    })
  }
  return { run, async dispose() { disposed = true; clearTimeout(idleTimer); await retire(); await Promise.allSettled([...retiring]) } }
}
async function workerReconcile(snapshot, filename, plan, options) {
  const runner = createReconcileRunner()
  try { return await runner.run(snapshot, filename, plan, options) } finally { await runner.dispose() }
}
module.exports = { createUnifiedIndex, workerScan, workerReconcile, createReconcileRunner, setElevationPreference, elevationState, elevationAllowed }
