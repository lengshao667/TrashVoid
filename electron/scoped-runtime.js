const path = require('node:path')
const fs = require('node:fs/promises')
const { createHash, randomUUID } = require('node:crypto')
const { AsyncLocalStorage } = require('node:async_hooks')
const { createUnifiedIndex, workerScan } = require('./unified-index')
const { inside, key } = require('./unified-index-store')
const { scanScopes } = require('./scoped-index-scan')
const { createScanTaskQueue } = require('./scan-task-queue')

function createScopedRuntime({ directory, legacyDirectory, readerProfileDirectory, storageRoots = () => [], onProgress = () => {}, scan = workerScan } = {}) {
  const context = new AsyncLocalStorage(), records = new Map(), analyses = new Map(), tasks = new Map()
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
  const excludedLocations = () => [location(), legacyLocation(), typeof readerProfileDirectory === 'function' ? readerProfileDirectory() : readerProfileDirectory].filter(Boolean).map(value => path.resolve(value))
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
  async function withTask({ label, root, scopes, signal, progress = () => {} }, work) {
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
  async function run({ label, root, scopes, signal, owner = '', onProgress: progress = () => {} }, work) {
    scopes = scanScopes(root, scopes); root = path.resolve(root)
    if (scopes.some(scope => excludedLocations().some(excluded => inside(scope, excluded)))) throw Error('这是 TV 自己的扫描记录或读取临时目录，不作为扫描范围。请另选文件夹。')
    if (context.getStore()) throw Error('扫描任务不能在运行中扩大范围或启动另一项扫描。')
    return withTask({ label, root, scopes, signal, progress }, async (task, taskSignal) => {
      const id = createHash('sha256').update(JSON.stringify([label, String(owner)])).digest('hex').slice(0, 24)
      let record = records.get(id)
      if (!record) {
        record = { directory: path.join(location(), 'task-' + id), label }
        record.index = createUnifiedIndex({ directory: () => path.join(location(), 'task-' + id), storageRoots, syncInterval: 0, changeJournal: null,
          scan: (container, filename, options) => scan(container, filename, { ...options, scopes: record.scopes, excludedRoots: [...(options.excludedRoots || []), ...excludedLocations()] }),
          onProgress: value => emit(record.operation, { ...value, recordId: id,
            ...(['complete', 'partial'].includes(value.state) ? { state: 'running', phase: '正在分析所选范围' } : {}) }) })
        records.set(id, record)
      }
      record.scopes = scopes; record.operation = task
      const abort = () => record.index.cancel(root)
      taskSignal.addEventListener('abort', abort, { once: true })
      try {
        if (taskSignal.aborted) throw Object.assign(Error('扫描已停止。'), { code: 'ABORT_ERR' })
        record.index.startManual()
        const repaired = record.repaired && key(record.repaired.root) === key(root) && record.repaired.scopes === scopeKey(scopes)
        if (repaired && record.snapshot.state.rootIdentity !== require('./unified-index-store').stamp(await fs.lstat(root, { bigint: true }))) throw Error('扫描位置身份已变化，补扫记录不再使用，请重新检查。')
        if (!repaired) record.repaired = null
        const snapshot = repaired ? await record.index.ready(root) : await record.index.ensure(root, { refresh: true })
        if (repaired && snapshot.generation !== record.repaired.generation) throw Error('补扫记录已变化，请重新检查。')
        record.snapshot = snapshot; record.snapshotScopes = [...scopes]; record.snapshotTaskId = task.id
        if (repaired) emit(task, { ...snapshot.state, state: 'running', recordId: id, generation: snapshot.generation,
          phase: '正在分析已补扫的记录', message: '使用本次补扫的数据重新分析，没有重新遍历磁盘。' })
        if (taskSignal.aborted) throw Object.assign(Error('扫描已停止。'), { code: 'ABORT_ERR' })
        const result = await context.run({ root, scopes, index: record.index, signal: taskSignal, snapshot }, () => work(snapshot, taskSignal, value => emit(task, { ...value, state: 'running' })))
        if (!taskSignal.aborted && repaired) record.repaired = null
        return result
      } finally { taskSignal.removeEventListener('abort', abort) }
    })
  }
  function permissionRecord(input = {}) {
    const { recordId, taskId, generation } = input
    if (!/^[a-f0-9]{24}$/.test(recordId || '') || !/^[a-f0-9-]{36}$/.test(taskId || '') || typeof generation !== 'string') throw Error('补扫任务标记无效。')
    const record = records.get(recordId)
    if (!record?.snapshot || record.snapshot.generation !== generation || record.snapshotTaskId !== taskId) throw Error('当前扫描代次已变化，请重新查看本次任务。')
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
      const abort = () => record.index.cancel(plan.root)
      taskSignal.addEventListener('abort', abort, { once: true })
      try {
        if (taskSignal.aborted) throw Object.assign(Error('补扫已停止。'), { code: 'ABORT_ERR' })
        const snapshot = await record.index.retryPermissions(plan.root, (request, options) => {
          if (key(request.root) !== key(plan.root) || scopeKey(request.targets) !== scopeKey(plan.targets)) throw Error('补扫请求超出已确认的位置。')
          return elevatedRead(request, options)
        }, input.generation, raw.scopeToken)
        record.snapshot = snapshot; record.snapshotTaskId = task.id
        record.repaired = { root: snapshot.root, scopes: scopeKey(record.snapshotScopes), generation: snapshot.generation }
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
    async forgetMissing(target) { for (const record of records.values()) if (record.index.roots().some(root => inside(target, root))) await record.index.forgetMissing(target) },
    busy: () => queue.busy(), startManual: () => {}, suspended: () => false,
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
      if (queue.busy()) throw Error('请先停止扫描，或等待扫描结束。')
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
      const results = await Promise.allSettled([...records.values()].map(record => record.index.dispose()))
      const failure = results.find(result => result.status === 'rejected')
      if (failure) throw failure.reason
    }
  }
  return service
}

module.exports = { createScopedRuntime }
