const fs = require('node:fs/promises')
const path = require('node:path')
const { indexWriter, stamp, inside } = require('./unified-index-store')
const { inspectStoragePath, readWindowsSiblingStates, stateDecision } = require('./file-storage-state')
const { storageContext } = require('./cloud-storage')

async function buildIndex(root, filename, { io = fs, probe = inspectStoragePath, signal, onProgress = () => {}, writerFactory = indexWriter, concurrency = 8, excludedRoots = [], native = true, profiling = false, preparedNative, elevated = false } = {}) {
  if (!Number.isInteger(concurrency) || concurrency < 1 || concurrency > 32) throw Error('扫描并发设置无效。')
  root = path.resolve(root)
  const protectedRoot = storageContext(root)
  if (protectedRoot) throw Error(protectedRoot.result)
  const initial = await io.lstat(root, { bigint: true })
  if (!initial.isDirectory() || initial.isSymbolicLink()) throw Error('扫描范围必须是实际磁盘或目录。')
  // The experimental raw-volume reader does not yet preserve every file property.
  // Keep it out of production scans until its coverage and permission boundaries are verified.
  if (native && probe === inspectStoragePath && (io === fs || io.nativeIndexPassthrough === true)) {
    const result = await require('./native-index-scan').scanNativeIndex(root, filename, { initial, signal, onProgress, writerFactory, excludedRoots, io, concurrency, profiling, preparedNative })
    if (result) return result
  }
  const decision = await probe(root)
  if (!decision.allowed) throw Error(decision.message || '此位置不能扫描。')
  const writer = writerFactory(filename), queue = [{ target: root, parent: null }]
  const startedAt = new Date().toISOString()
  let files = 0, directories = 0, linksSkipped = 0, unreadable = 0, permissions = 0, lastProgress = 0, fatal
  const check = () => { if (fatal) throw fatal; if (signal?.aborted) throw Object.assign(Error('扫描已停止，原记录保持不变。'), { code: 'ABORT_ERR' }) }
  let activeMetadata = 0
  const metadataWaiters = []
  async function lstat(target) {
    if (activeMetadata >= concurrency) await new Promise(resolve => metadataWaiters.push(resolve))
    else activeMetadata++
    try { check(); return await io.lstat(target, { bigint: true }) }
    finally { const next = metadataWaiters.shift(); if (next) next(); else activeMetadata-- }
  }
  const progress = force => {
    if (!force && Date.now() - lastProgress < 200) return
    lastProgress = Date.now()
    try { onProgress({ files, directories, linksSkipped, unreadable, permissions, pendingDirectories: queue.length, phase: '正在完整检查磁盘文件' }) } catch {}
  }
  async function write(method, ...args) {
    try { return await writer[method](...args) }
    catch (error) { error.indexWriteFailure = true; fatal = error; throw error }
  }
  async function issue(target, code) {
    unreadable++; if (['EACCES', 'EPERM'].includes(code)) permissions++
    await write('issue', target, code)
  }
  try {
    await write('directory', root, initial)
    async function scanDirectory({ target: directory, parent }) {
      check()
      try {
        const storage = await probe(directory)
        if (!storage.allowed) { await issue(directory, storage.code || 'ESTORAGE'); return }
        const stat = await lstat(directory)
        if (!stat.isDirectory() || stat.isSymbolicLink()) { linksSkipped++; return }
        const folder = await write('directory', directory, stat, parent)
        directories++
        const batch = []
        async function flush() {
          check()
          const targets = batch.map(entry => path.join(directory, entry.name))
          const excluded = targets.map(target => excludedRoots.some(root => inside(target, root)))
          const protectedTargets = targets.map((target, index) => !excluded[index] && Boolean(storageContext(target)))
          const eligible = batch.map((entry, index) => index).filter(index => !excluded[index] && !protectedTargets[index] && !batch[index].isSymbolicLink())
          let states
          if (process.platform === 'win32' && probe === inspectStoragePath && eligible.length) {
            const checked = await readWindowsSiblingStates(eligible.map(index => targets[index]))
            states = new Array(batch.length)
            eligible.forEach((index, position) => { states[index] = checked[position] })
          }
          // Bound metadata I/O, then write in enumeration order. No file bodies are
          // opened; native storage checks still precede every lstat.
          const metadata = new Array(batch.length)
          let cursor = 0
          const reads = await Promise.allSettled(Array.from({ length: Math.min(concurrency, batch.length) }, async () => {
            while (cursor < batch.length) {
              check()
              const index = cursor++, entry = batch[index]
              if (excluded[index] || protectedTargets[index] || entry.isSymbolicLink() || states && !stateDecision(states[index]).allowed) continue
              try { metadata[index] = { stat: await lstat(targets[index]) } }
              catch (error) { metadata[index] = { error } }
            }
          }))
          const failed = reads.find(result => result.status === 'rejected')
          if (failed) throw failed.reason
          for (let index = 0; index < batch.length; index++) {
            check()
            const entry = batch[index], target = targets[index]
            if (excluded[index]) continue
            if (protectedTargets[index]) { await issue(target, 'ESTORAGE'); continue }
            if (entry.isSymbolicLink()) { linksSkipped++; continue }
            if (states) {
              const decision = stateDecision(states[index])
              if (!decision.allowed) { if (decision.code !== 'ENOENT') await issue(target, decision.code || 'ESTORAGE'); continue }
            }
            try {
              if (metadata[index].error) throw metadata[index].error
              const current = metadata[index].stat
              if (current.isSymbolicLink()) { linksSkipped++; continue }
              if (current.isDirectory()) { await write('directory', target, current, folder); queue.push({ target, parent: folder }) }
              else if (current.isFile()) { await write('file', target, current, folder); files++ }
            } catch (error) { if (error.indexWriteFailure || error.code === 'ABORT_ERR') throw error; if (error.code !== 'ENOENT') await issue(target, error.code || 'EIO') }
          }
          batch.length = 0; progress()
          await new Promise(resolve => setImmediate(resolve))
        }
        const stream = await io.opendir(directory, { bufferSize: 256 })
        for await (const entry of stream) { check(); batch.push(entry); if (batch.length === 128) await flush() }
        if (batch.length) await flush()
      } catch (error) { if (error.indexWriteFailure || error.code === 'ABORT_ERR') throw error; await issue(directory, error.code || 'EIO') }
      progress()
    }
    // Overlap a few directories, but share one metadata budget across all of them.
    // Wait for every active directory before closing/rolling back a failed writer.
    while (queue.length) {
      check()
      const batch = queue.splice(Math.max(0, queue.length - Math.min(4, concurrency)))
      const completed = await Promise.allSettled(batch.map(scanDirectory))
      const failed = completed.find(result => result.status === 'rejected')
      if (failed) throw failed.reason
    }
    check()
    if (stamp(await io.lstat(root, { bigint: true })) !== stamp(initial)) throw Error('扫描期间磁盘已变化，原记录保持不变。')
    const state = { kind: 'TV-unified-snapshot-v1', root, rootIdentity: stamp(initial), startedAt, scannedAt: new Date().toISOString(), files, directories, linksSkipped, unreadable, permissions, partial: unreadable > 0, enumerationComplete: true }
    await write('finish', state); progress(true)
    return state
  } catch (error) { writer.close(); throw error }
}
module.exports = { buildIndex }
