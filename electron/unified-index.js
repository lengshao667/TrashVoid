const fs = require('node:fs/promises')
const path = require('node:path')
const { Worker } = require('node:worker_threads')
const { randomUUID, createHash } = require('node:crypto')
const { indexReader, indexWriter, openIndex, key, stamp, inside } = require('./unified-index-store')

const ownedName = /^snapshot-[a-f0-9-]{36}\.sqlite$/
const analysisName = /^analysis-[a-f0-9-]{36}\.sqlite$/
function createUnifiedIndex({ directory, storageRoots = () => [], onProgress = () => {}, scan = workerScan } = {}) {
  const jobs = new Map(), current = new Map()
  const permissionWaiters = new Map()
  const analyses = new Set(), retired = new Set(), retained = new Map()
  let retireTimer
  let clearing = false, generation = 0, readers = 0, manuallyCleared = false, disposed = false
  let preparation = Promise.resolve()
  const location = () => typeof directory === 'function' ? directory() : directory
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
      file: completeFile || filename, completeFile, currentFile: filename, scannedAt: snapshot.state.scannedAt }), { flag: 'wx', mode: 0o600 })
    await fs.rename(temporary, reference)
    const old = baseline?.currentFile || (baseline && !completeFile ? baseline.file : null)
    if (old && old !== filename && old !== completeFile) await removeOwned(path.join(base, old)).catch(() => {})
  }
  async function ensure(root, { refresh = false, automatic = false } = {}) {
    if (disposed) throw Error('扫描服务已停止。')
    root = path.resolve(root)
    if (manuallyCleared) throw Error('扫描记录已清除，请先开始完整扫描；后台不会立即重建。')
    if (clearing) throw Error('扫描记录正在清除。')
    if (jobs.has(key(root))) { const job = jobs.get(key(root)); if (refresh) job.refresh = true; return job.promise }
    const active = current.get(key(root))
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
        await journal(filename)
        journalCreated = true
        onProgress({ root, state: 'scanning', updating: Boolean(baseline), phase: baseline ? '正在更新扫描记录' : '已开始完整扫描' })
        const state = await scan(root, filename, { cancellation, storageRoots: storageRoots(), onProgress: progress => onProgress({ ...progress, root, state: 'scanning', updating: Boolean(baseline) }) })
        if (revision !== generation || Atomics.load(new Int32Array(cancellation), 0)) throw Error('扫描已停止，原记录保持不变。')
        const snapshot = { filename, state, root, generation: name }
        // A partial current result is viewable, but cannot overwrite a complete baseline.
        if (!state.partial) {
          const reference = path.join(base, manifestName(root)), temporary = reference + '.' + randomUUID() + '.new'
          await fs.writeFile(temporary, JSON.stringify({ kind: 'TV-unified-index-reference-v1', root: key(root), rootIdentity: state.rootIdentity, file: name, currentFile: name, completeFile: name, scannedAt: state.scannedAt }), { flag: 'wx', mode: 0o600 })
          await fs.rename(temporary, reference)
        }
        current.set(key(root), snapshot)
        permissionGate(snapshot)
        if (!state.permissions || state.permissionDecision) permissionWaiters.get(key(root))?.resolve(snapshot)
        if (state.partial && !state.permissions) await acceptReadable(snapshot)
        const baselineFile = baseline ? path.join(base, baseline.file) : null
        const referenced = new Set([baseline?.file, baseline?.currentFile, baseline?.completeFile].filter(Boolean).map(file => path.join(base, file)))
        const oldFiles = new Set([active?.filename && (!state.partial || !referenced.has(active.filename)) ? active.filename : null, ...(!state.partial ? referenced : [])].filter(Boolean))
        for (const old of oldFiles) if (old !== filename) await removeOwned(old).catch(() => retire(old))
        onProgress({ ...state, root, state: state.partial ? 'partial' : 'complete', generation: name })
        return snapshot
      } catch (error) {
        // Failed candidates are never promoted or used as current results.
        if (error.code !== 'EEXIST' && require('./scan-record-ownership').recordOwnership(filename) === true) await fs.unlink(filename).catch(() => {})
        if (journalCreated) await fs.unlink(filename + '.pending.json').catch(() => {})
        onProgress({ root, state: 'stopped', message: error.message })
        throw error
      } finally { if (jobs.get(key(root)) === job) jobs.delete(key(root)) }
    })()
    return job.promise
  }
  function cancel(root) { const job = jobs.get(key(root)); if (job) Atomics.store(new Int32Array(job.cancellation), 0, 1); return Boolean(job) }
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
  async function retryPermissions(root, elevatedRead, expectedGeneration) {
    root = path.resolve(root)
    if (clearing || jobs.has(key(root))) throw Error('请等待当前扫描结束。')
    const active = current.get(key(root))
    if (!active) throw Error('没有可补扫的当前记录，请先完整扫描。')
    if (expectedGeneration && active.generation !== expectedGeneration) throw Error('当前扫描已变化，请查看新的权限提示。')
    const reader = indexReader(active.filename)
    const targets = reader.issues().filter(row => ['EACCES', 'EPERM'].includes(row.code)).map(row => row.path)
    reader.close()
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
        for (const target of targets) writer.clearIssues(target)
        const signal = new AbortController()
        const timer = setInterval(() => { if (Atomics.load(new Int32Array(cancellation), 0)) signal.abort() }, 50)
        onProgress({ root, state: 'scanning', files: active.state.files, phase: '正在补扫需要权限的位置' })
        try {
          await elevatedRead({ root, rootIdentity: active.state.rootIdentity, targets, storageRoots: storageRoots() }, {
            signal: signal.signal,
            onRecord: row => {
              if (!inside(row.path, root) || !targets.some(target => inside(row.path, target))) throw Error('补扫返回的位置超出本次范围。')
              if (row.type === 'issue') { writer.issue(row.path, row.code); return }
              const parent = row.path === root ? null : writer.directory(path.dirname(row.path))
              if (row.kind === 'directory') writer.directory(row.path, row.stat, parent)
              else writer.file(row.path, row.stat, parent)
            }
          })
        } finally { clearInterval(timer) }
        if (signal.signal.aborted) throw Error('补扫已停止，原记录保持不变。')
        const counts = writer.counts()
        const state = { ...active.state, ...counts, scannedAt: new Date().toISOString(), partial: counts.unreadable > 0, permissionDecision: 'attempted' }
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
        for (const old of oldFiles) if (old !== filename && (!state.partial || old !== baselineFile)) await removeOwned(old).catch(() => retire(old))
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
    let closed = false
    const stat = async (target, options) => {
      const value = reader.stat(target)
      if (options?.bigint) return value
      return { ...value, size: Number(value.size), nlink: Number(value.nlink), dev: Number(value.dev), ino: Number(value.ino) }
    }
    return { lstat: stat, stat,
      readdir: async target => reader.children(target).map(row => ({ name: row.name, isDirectory: () => row.kind === 'directory', isFile: () => row.kind === 'file', isSymbolicLink: () => false })),
      measure: async target => reader.measure(target),
      close: () => { if (!closed) { closed = true; reader.close(); readers-- } }, snapshot }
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
  async function forgetMissing(target) {
    const root = rootFor(target), snapshot = current.get(key(root))
    if (!snapshot || key(target) === key(root)) return
    // An absent/offline/replaced volume is never evidence that its files were deleted.
    if (stamp(await fs.lstat(root, { bigint: true })) !== snapshot.state.rootIdentity) return
    const reader = indexReader(snapshot.filename), db = openIndex(snapshot.filename, { readOnly: false })
    try {
      db.exec('PRAGMA temp_store=FILE; CREATE TEMP TABLE missing_ids(id INTEGER PRIMARY KEY);')
      const missing = db.prepare('INSERT OR IGNORE INTO missing_ids VALUES(?)')
      const exact = reader.file(target)
      const candidates = exact ? [exact] : reader.files(target)
      let checked = 0
      for (const row of candidates) {
        try { await fs.lstat(row.path) } catch (error) { if (['ENOENT', 'ENOTDIR'].includes(error.code)) missing.run(Number(row.id)) }
        if (++checked % 128 === 0) await new Promise(resolve => setImmediate(resolve))
      }
      reader.close()
      if (stamp(await fs.lstat(root, { bigint: true })) !== snapshot.state.rootIdentity) return
      db.exec('BEGIN; DELETE FROM files WHERE id IN(SELECT id FROM missing_ids);')
      const files = db.prepare('SELECT count(*) AS n FROM files').get().n
      const state = { ...snapshot.state, files, localUpdateAt: new Date().toISOString() }
      db.prepare('INSERT OR REPLACE INTO meta VALUES(?,?)').run('state', JSON.stringify(state)); db.exec('COMMIT')
      snapshot.state = state
    } catch (error) {
      try { db.exec('ROLLBACK') } catch {}
      // The OS operation already succeeded. A busy database must not leave a
      // usable stale generation that can make the removed file reappear.
      current.delete(key(root))
      throw error
    }
    finally { try { reader.close() } catch {}; db.close() }
  }
  async function dispose() { disposed = true; clearTimeout(retireTimer); for (const job of jobs.values()) Atomics.store(new Int32Array(job.cancellation), 0, 1); current.clear(); for (const gate of permissionWaiters.values()) gate.resolve(null); permissionWaiters.clear(); await Promise.allSettled([...jobs.values()].map(job => job.promise)) }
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
  return { ensure, ready, read, files, filesystem, rootFor, roots, retain, analysisFile, removeAnalysis, forgetMissing, retryPermissions, skipPermissions, cancel, info, clear, invalidate, dispose,
    startManual: () => { manuallyCleared = false }, suspended: () => manuallyCleared, busy: () => jobs.size > 0 || readers > 0 }
}

function workerScan(root, filename, { cancellation, storageRoots, onProgress }) {
  return new Promise((resolve, reject) => {
    const worker = new Worker(path.join(__dirname, 'unified-index-worker.js'), { workerData: { root, filename, cancellation, storageRoots }, resourceLimits: { maxOldGenerationSizeMb: 256 } })
    let settled = false
    let cancelledAt = 0
    const stopTimer = setInterval(() => {
      if (!Atomics.load(new Int32Array(cancellation), 0)) return
      cancelledAt ||= Date.now()
      if (Date.now() - cancelledAt >= 2000) worker.terminate().catch(() => {})
    }, 100)
    stopTimer.unref()
    worker.on('message', value => {
      if (value.type === 'progress') onProgress(value.progress)
      else if (value.type === 'done') { settled = true; resolve(value.state) }
      else if (value.type === 'error') { settled = true; reject(Object.assign(Error(value.message), { code: value.code })) }
    })
    worker.on('error', error => { settled = true; reject(error) })
    worker.on('exit', () => { clearInterval(stopTimer); if (!settled) reject(Error(cancelledAt ? '扫描已停止，原记录保持不变。' : '扫描进程意外退出，原记录保持不变。')) })
  })
}
module.exports = { createUnifiedIndex }
