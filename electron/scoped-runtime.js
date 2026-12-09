const path = require('node:path')
const fs = require('node:fs/promises')
const { createHash, randomUUID } = require('node:crypto')
const { AsyncLocalStorage } = require('node:async_hooks')
const { createUnifiedIndex, workerScan } = require('./unified-index')
const { inside, key } = require('./unified-index-store')
const { scanScopes } = require('./scoped-index-scan')
const { createScanTaskQueue } = require('./scan-task-queue')

function createScopedRuntime({ directory, legacyDirectory, readerProfileDirectory, derivedCacheDirectory, storageRoots = () => [], onProgress = () => {}, onBackgroundError = () => {}, scan = workerScan,
  changeJournalFactory = () => require('./windows-change-journal').createChangeJournal() } = {}) {
  const context = new AsyncLocalStorage(), records = new Map(), analyses = new Map(), tasks = new Map(), latestTasks = new Map()
  let backgroundUpdates = Promise.resolve(), backgroundCount = 0
  const pendingUpdates = new Set()
  function emit(task, value) {
    if (!task) return
    const result = { ...task.latest, ...value, root: task.root, taskId: task.id, label: task.label, scopes: task.scopes, scopeManaged: true }
    task.latest = result
    try { task.progress(result) } catch {}
    try { onProgress(result) } catch {}
  }
  const queue = createScanTaskQueue({ onState: value => emit(tasks.get(value.id), { state: value.state, ...(value.message ? { message: value.message } : {}),
    phase: value.state === 'waiting' ? '等待当前扫描结束' : value.state === 'finished' ? '范围分析已结束' : value.state === 'stopped' ? '本次检查已停止' : value.state === 'failed' ? '本次检查未完成' : '正在检查所选范围' }) })
  const location = () => typeof directory === 'function' ? directory() : directory
  const legacyLocation = () => typeof legacyDirectory === 'function' ? legacyDirectory() : legacyDirectory
  const derivedCacheLocation = () => typeof derivedCacheDirectory === 'function' ? derivedCacheDirectory() : derivedCacheDirectory
  const excludedLocations = () => [location(), legacyLocation(), typeof readerProfileDirectory === 'function' ? readerProfileDirectory() : readerProfileDirectory, derivedCacheLocation()].filter(Boolean).map(value => path.resolve(value))
  const recordName = /^(?:(?:snapshot|analysis)-[a-f0-9-]{36}\.sqlite|volume-[a-f0-9]{24}\.json)$/
  async function plainDirectory(target) {
    if (!path.isAbsolute(target || '') || path.dirname(target) === target) throw Error('范围记录目录无效。')
    let current = target
    while (true) {
      const stat = await fs.lstat(current)
      if (!stat.isDirectory() || stat.isSymbolicLink()) throw Error('记录位置包含链接或不是普通目录，原文件已保留。')
      const parent = path.dirname(current); if (parent === current) break; current = parent
    }
  }
  async function recordDirectory(target) {
    await plainDirectory(target)
    try {
      const marker = path.join(target, 'owner.json'), stat = await fs.lstat(marker)
      if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 2048 || JSON.parse(await fs.readFile(marker, 'utf8')).kind !== 'TV-unified-index-directory-v1') throw Error('unknown owner')
    } catch { throw Error('范围记录归属无法确认，原文件已保留。') }
    return target
  }
  async function ownedDirectories() {
    const base = location()
    if (legacyLocation() && key(base) === key(legacyLocation())) throw Error('新旧记录位置不能相同，原文件已保留。')
    try { await plainDirectory(base) } catch (error) { if (error.code === 'ENOENT') return []; throw error }
    const found = []
    for (const entry of await fs.readdir(base, { withFileTypes: true })) {
      if (!/^task-[a-f0-9]{24}$/.test(entry.name)) continue
      if (!entry.isDirectory() || entry.isSymbolicLink()) throw Error('范围记录位置已变化，原文件已保留。')
      found.push(await recordDirectory(path.join(base, entry.name)))
    }
    return found
  }
  async function recordBytes(target) {
    let bytes = 0
    for (const entry of await fs.readdir(target, { withFileTypes: true })) {
      if (!recordName.test(entry.name)) continue
      const stat = await fs.lstat(path.join(target, entry.name))
      if (!stat.isFile() || stat.isSymbolicLink()) throw Error('记录文件包含链接，原文件已保留。')
      bytes += stat.size
    }
    return bytes
  }
  function current(target) {
    const task = context.getStore()
    if (!task || target && key(target) !== key(task.root) && !task.scopes.some(scope => inside(target, scope))) throw Error('请先选择明确范围并开始本次扫描，不会自动扫描全盘。')
    return task
  }
  const scopeKey = scopes => JSON.stringify(scopes.map(key).sort())
  async function overlapsUpdate(scopes, paths, signal) {
    for (let i = 0; i < paths.length; i++) {
      if (signal?.aborted) throw Object.assign(Error('扫描已停止。'), { code: 'ABORT_ERR' })
      if (scopes.some(scope => inside(paths[i], scope) || inside(scope, paths[i]))) return true
      if (i && i % 2048 === 0) await new Promise(resolve => setImmediate(resolve))
    }
    return false
  }
  async function withTask({ label, root, scopes, signal, progress = () => {}, reuse = false }, work) {
    const task = { id: randomUUID(), label, root, scopes, progress, controller: new AbortController(), closed: Promise.withResolvers() }
    const abortRequested = () => task.controller.abort()
    signal?.addEventListener('abort', abortRequested, { once: true })
    if (signal?.aborted) abortRequested()
    tasks.set(task.id, task)
    try {
      task.promise = queue.run({ id: task.id, label, scopes, signal: task.controller.signal }, taskSignal => work(task, taskSignal))
      return await task.promise
    } finally { signal?.removeEventListener('abort', abortRequested); tasks.delete(task.id); task.closed.resolve() }
  }
  async function run({ label, root, scopes, signal, owner = '', reuse = false, onProgress: progress = () => {} }, work) {
    scopes = scanScopes(root, scopes); root = path.resolve(root)
    if (scopes.some(scope => excludedLocations().some(excluded => inside(scope, excluded)))) throw Error('这是 TV 自己的扫描记录或读取临时目录，不作为扫描范围。请另选文件夹。')
    if (context.getStore()) throw Error('扫描任务不能在运行中扩大范围或启动另一项扫描。')
    return withTask({ label, root, scopes, signal, progress, reuse }, async (task, taskSignal) => {
      for (const update of pendingUpdates) {
        if (await overlapsUpdate(scopes, update.paths, taskSignal)) {
          await require('./unified-runtime').waitForTask(() => update.promise, taskSignal)
        }
      }
      if (taskSignal.aborted) throw Object.assign(Error('扫描已停止。'), { code: 'ABORT_ERR' })
      const ownerKey = String(owner), permissionKey = JSON.stringify([label, ownerKey])
      latestTasks.set(permissionKey, task.id)
      for (const existing of records.values()) {
        if (existing.permissionKey === permissionKey && existing.repaired &&
            (key(existing.repaired.root) !== key(root) || existing.repaired.scopes !== scopeKey(scopes))) existing.repaired = null
      }
      let journalScope = process.platform === 'win32' && scopes.length > 0
      if (journalScope && !(scopes.length === 1 && key(scopes[0]) === key(root))) {
        for (const scope of scopes) {
          if (taskSignal.aborted) throw Object.assign(Error('扫描已停止。'), { code: 'ABORT_ERR' })
          try { const stat = await fs.lstat(scope); if (!stat.isDirectory() || stat.isSymbolicLink()) { journalScope = false; break } }
          catch { journalScope = false; break }
        }
      }
      const recordId = parts => createHash('sha256').update(JSON.stringify(parts)).digest('hex').slice(0, 24)
      const wholeRoot = scopes.length === 1 && key(scopes[0]) === key(root)
      const journalKey = wholeRoot ? ['shared-journal-scope', key(root), storageRoots()] : ['shared-journal-scopes', key(root), scopeKey(scopes), storageRoots()]
      let id = recordId(journalScope ? journalKey : [label, ownerKey])
      const shared = records.get(id)
      if (shared?.repaired && (shared.repaired.label !== label || shared.repaired.owner !== ownerKey)) {
        id = recordId(['isolated-journal-scope', key(root), ...(wholeRoot ? [] : [scopeKey(scopes)]), storageRoots(), label, ownerKey])
      }
      let record = records.get(id)
      if (!record) {
        record = { directory: path.join(location(), 'task-' + id), label, uncertainRequests: new Set() }
        let changeJournal = null
        if (journalScope) {
          const native = changeJournalFactory(), volume = path.parse(root).root
          changeJournal = { query: () => native.query(volume), read: (_root, ...args) => native.read(volume, ...args),
            resolve: (_root, ids) => native.resolve(volume, ids), dispose: () => native.dispose() }
        }
        record.index = createUnifiedIndex({ directory: () => path.join(location(), 'task-' + id), storageRoots, excludedRoots: excludedLocations, syncInterval: 0, changeJournal,
          scan: (container, filename, options) => scan(container, filename, { ...options, scopes: record.scopes, excludedRoots: excludedLocations() }),
          onProgress: value => emit(record.operation, { ...value, recordId: id,
            ...(['complete', 'partial'].includes(value.state) ? { state: 'running', phase: '正在分析所选范围' } : {}) }) })
        records.set(id, record)
      }
      record.scopes = scopes; record.operation = task; record.label = label; record.owner = ownerKey; record.permissionKey = permissionKey
      const abort = () => record.index.cancel(root)
      taskSignal.addEventListener('abort', abort, { once: true })
      try {
        if (taskSignal.aborted) throw Object.assign(Error('扫描已停止。'), { code: 'ABORT_ERR' })
        record.index.startManual()
        const repaired = record.repaired && record.repaired.label === label && record.repaired.owner === ownerKey && key(record.repaired.root) === key(root) && record.repaired.scopes === scopeKey(scopes)
        if (repaired && record.snapshot.state.rootIdentity !== require('./unified-index-store').stamp(await fs.lstat(root, { bigint: true }))) throw Error('扫描位置身份已变化，补扫记录不再使用，请重新检查。')
        if (!repaired) record.repaired = null
        const retryUncertain = !repaired && journalScope && record.uncertainRequests.has(permissionKey)
        const rebuild = !repaired && journalScope && (record.snapshot?.state.permissionDecision === 'attempted' || retryUncertain)
        if (retryUncertain) emit(task, { phase: '正在重新检查所选范围', message: '上次有文件变化无法确认，这次重新检查所选范围。' })
        if (taskSignal.aborted) throw Object.assign(Error('扫描已停止。'), { code: 'ABORT_ERR' })
        const timed = process.env.TV_TIMING === '1'
        const startedAt = Date.now()
        // A read-only task (search) reuses the snapshot it already has instead of
        // re-walking the disk first; the record still refreshes on the next
        // cleanup or space scan, and a reused snapshot keeps its original time.
        // ready() also loads the snapshot written by an earlier app run, so reuse
        // must try it even when this process has no in-memory record yet.
        let snapshot = repaired || reuse ? await record.index.ready(root).catch(() => null)
          : await record.index.ensure(root, { refresh: true, rebuild })
        if (!snapshot) snapshot = await record.index.ensure(root, { refresh: true, rebuild })
        if (timed) console.log('[timing] ensure', label, Date.now() - startedAt, 'ms', JSON.stringify({ files: snapshot.state.files, journalUnresolved: snapshot.state.journalUnresolved, journalMissing: snapshot.state.journalMissing }))
        if (!repaired && !reuse && journalScope && snapshot.state.permissionDecision === 'attempted') snapshot = await record.index.ensure(root, { refresh: true, rebuild: true })
        if (repaired && snapshot.generation !== record.repaired.generation) throw Error('补扫记录已变化，请重新检查。')
        record.snapshot = snapshot; record.snapshotScopes = [...scopes]; record.snapshotTaskId = task.id
        if (repaired) emit(task, { ...snapshot.state, state: 'running', recordId: id, generation: snapshot.generation,
          phase: '正在分析已补扫的记录', message: '使用本次补扫的数据重新分析，没有重新遍历磁盘。' })
        else if (reuse) emit(task, { ...snapshot.state, state: 'running', recordId: id, generation: snapshot.generation,
          phase: '正在使用上次检查的记录', message: `记录完成于 ${new Date(snapshot.state.scannedAt).toLocaleString('zh-CN', { hour12: false })}，这次没有重新遍历磁盘。` })
        if (taskSignal.aborted) throw Object.assign(Error('扫描已停止。'), { code: 'ABORT_ERR' })
        const workStarted = Date.now()
        const result = await context.run({ root, scopes, index: record.index, signal: taskSignal, snapshot }, () => work(snapshot, taskSignal, value => emit(task, { ...value, state: 'running' })))
        if (timed) console.log('[timing] work', label, Date.now() - workStarted, 'ms')
        if (!taskSignal.aborted) {
          if (snapshot.state.journalUnresolved > 0) record.uncertainRequests.add(permissionKey)
          else record.uncertainRequests.clear()
        }
        if (!taskSignal.aborted && repaired) record.repaired = null
        if (!taskSignal.aborted) await require('./record-maintenance').touchRecord(path.join(record.directory, 'usage.json')).catch(onBackgroundError)
        return result
      } finally { taskSignal.removeEventListener('abort', abort) }
    })
  }
  function permissionRecord(input = {}) {
    const { recordId, taskId, generation } = input
    if (!/^[a-f0-9]{24}$/.test(recordId || '') || !/^[a-f0-9-]{36}$/.test(taskId || '') || typeof generation !== 'string') throw Error('补扫任务标记无效。')
    const record = records.get(recordId)
    if (!record?.snapshot || record.snapshot.generation !== generation || record.snapshotTaskId !== taskId || latestTasks.get(record.permissionKey) !== taskId) throw Error('当前扫描代次已变化，请重新查看本次任务。')
    const raw = record.index.permissionPlan(record.snapshot.root, generation)
    if (raw.targets.some(target => !record.snapshotScopes.some(scope => inside(target, scope)))) throw Error('需要权限的位置超出原扫描范围，已停止补扫。')
    const scopeToken = createHash('sha256').update(JSON.stringify([recordId, taskId, scopeKey(record.snapshotScopes), raw.scopeToken])).digest('hex')
    return { record, raw, publicPlan: { ...raw, recordId, taskId, label: record.label, scopes: [...record.snapshotScopes], scopeToken } }
  }
  function permissionPlan(input) { return permissionRecord(input).publicPlan }
  async function retryPermissions(input, elevatedRead, { signal } = {}) {
    const original = permissionRecord(input).publicPlan
    if (input.scopeToken !== original.scopeToken) throw Error('补扫范围已变化，请重新查看授权位置。')
    if (!original.targets.length) return { repaired: false, message: '没有需要权限补扫的位置。' }
    return withTask({ label: original.label + ' · 补扫', root: original.root, scopes: original.targets, signal }, async (task, taskSignal) => {
      const { record, raw, publicPlan: plan } = permissionRecord(input)
      if (plan.scopeToken !== input.scopeToken) throw Error('补扫范围已变化，请重新查看授权位置。')
      record.operation = task
      latestTasks.set(record.permissionKey, task.id)
      const abort = () => record.index.cancel(plan.root)
      taskSignal.addEventListener('abort', abort, { once: true })
      try {
        if (taskSignal.aborted) throw Object.assign(Error('补扫已停止。'), { code: 'ABORT_ERR' })
        const snapshot = await record.index.retryPermissions(plan.root, (request, options) => {
          if (key(request.root) !== key(plan.root) || scopeKey(request.targets) !== scopeKey(plan.targets)) throw Error('补扫请求超出已确认的位置。')
          return elevatedRead(request, options)
        }, input.generation, raw.scopeToken)
        record.snapshot = snapshot; record.snapshotTaskId = task.id
        record.repaired = { root: snapshot.root, scopes: scopeKey(record.snapshotScopes), generation: snapshot.generation, label: record.label, owner: record.owner }
        if (taskSignal.aborted) throw Object.assign(Error('补扫已停止。'), { code: 'ABORT_ERR' })
        const message = '补扫结果已保存。回到原功能并主动开始相同范围的检查，将直接分析本次补扫记录。'
        emit(task, { ...snapshot.state, state: 'running', recordId: input.recordId, generation: snapshot.generation, message })
        return { repaired: true, ...snapshot.state, generation: snapshot.generation, recordId: input.recordId, taskId: task.id, message }
      } catch (error) {
        record.snapshotTaskId = task.id
        emit(task, { ...record.snapshot.state, recordId: input.recordId, generation: record.snapshot.generation, message: error.message })
        throw error
      } finally { taskSignal.removeEventListener('abort', abort) }
    })
  }
  const service = { scopeManaged: true, run, permissionPlan, retryPermissions,
    derivedCacheDir: () => derivedCacheLocation() || '',
    rootFor: target => current(target).root,
    roots: () => { const task = context.getStore(); return task ? [...task.scopes] : [] },
    ensure: async root => current(root).snapshot,
    ready: async root => current(root).snapshot,
    read: (root, task) => { const active = current(root); return active.index.read(active.root, task) },
    files: (root, target = root, options) => { const active = current(target); return active.index.files(active.root, target, options) },
    async filesystem(root, options) {
      const active = current(root), indexed = await active.index.filesystem(active.root, options)
      const stat = async (target, config) => {
        // Link checks need ancestor attributes, never ancestor enumeration.
        if (!inside(target, active.root) && inside(active.root, target)) return fs.lstat(target, config)
        return indexed.lstat(target, config)
      }
      return { ...indexed, lstat: stat, stat }
    },
    retain: snapshot => current(snapshot.root).index.retain(snapshot),
    async analysisFile() {
      const task = current(), filename = await task.index.analysisFile()
      analyses.set(filename, task.index); return filename
    },
    async removeAnalysis(filename) {
      const index = analyses.get(filename)
      if (!index) throw Error('本次分析记录归属无法确认，已保留。')
      await index.removeAnalysis(filename); analyses.delete(filename)
    },
    async forgetMissingMany(targets) {
      let failure
      for (const record of records.values()) {
        const roots = record.index.roots()
        const scopes = record.snapshotScopes || roots
        const matching = []
        for (let i = 0; i < targets.length; i++) {
          if (roots.some(root => inside(targets[i], root)) && scopes.some(scope => inside(targets[i], scope) || inside(scope, targets[i]))) matching.push(targets[i])
          if (i && i % 2048 === 0) await new Promise(resolve => setImmediate(resolve))
        }
        if (!matching.length) continue
        try { await record.index.forgetMissingMany(matching) } catch (error) { failure ||= error }
      }
      if (failure) throw failure
    },
    scheduleMissing(targets) {
      if (!targets.length) return
      const paths = [...targets]
      for (const record of records.values()) { record.snapshot = null; record.repaired = null }
      backgroundCount++
      const update = { paths, promise: null }
      pendingUpdates.add(update)
      backgroundUpdates = backgroundUpdates.then(() => new Promise(resolve => setImmediate(resolve)))
        .then(() => service.forgetMissingMany(paths))
        .catch(error => {
          for (const record of records.values()) record.index.invalidate()
          try { onBackgroundError(error) } catch {}
        })
        .finally(() => { backgroundCount--; pendingUpdates.delete(update) })
      update.promise = backgroundUpdates
    },
    async forgetMissing(target) { return service.forgetMissingMany([target]) },
    busy: () => queue.busy() || backgroundCount > 0, startManual: () => {}, suspended: () => false,
    protectedRecords: () => [...records.values()].map(record => record.directory),
    invalidate: () => { for (const record of records.values()) { record.index.invalidate(); record.snapshot = null; record.repaired = null } },
    cancel: root => { const active = context.getStore(); return active ? active.index.cancel(root) : false },
    async cancelTask(id) {
      const task = tasks.get(id)
      if (!task) return { stopped: false }
      task.controller.abort(); await task.closed.promise
      return { stopped: true }
    },
    async info() {
      let bytes = 0
      for (const target of await ownedDirectories()) bytes += await recordBytes(target)
      let legacyBytes = null, legacyWarning = ''
      if (legacyLocation()) {
        try { legacyBytes = await recordBytes(await recordDirectory(legacyLocation())) }
        catch (error) { if (error.code === 'ENOENT') legacyBytes = 0; else legacyWarning = '旧全盘记录占用暂时无法核对，原文件已保留。' }
      }
      return { bytes, legacyBytes, legacyWarning, busy: queue.busy(), suspended: false, activeDrives: [], legacyRecordsDisabled: true }
    },
    async clear() {
      if (queue.busy() || backgroundCount) throw Error('请先等待记录更新完成。')
      const directories = await ownedDirectories()
      for (const target of directories) {
        const existing = [...records.values()].find(record => record.directory === target)
        const index = existing?.index || createUnifiedIndex({ directory: target, syncInterval: 0,
          scan: async () => { throw Error('清除记录不会启动扫描。') } })
        try { await index.clear() } finally { if (!existing) await index.dispose() }
      }
      for (const record of records.values()) { record.index.invalidate(); record.snapshot = null; record.repaired = null }
      analyses.clear(); return { cleared: true, legacyRecordsPreserved: true }
    },
    async dispose() {
      const active = [...tasks.values()]
      await queue.dispose()
      await Promise.all(active.map(task => task.closed.promise))
      await backgroundUpdates
      const results = await Promise.allSettled([...records.values()].map(record => record.index.dispose()))
      const failure = results.find(result => result.status === 'rejected')
      if (failure) throw failure.reason
    }
  }
  return service
}

module.exports = { createScopedRuntime }
