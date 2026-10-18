const fs = require('node:fs/promises')
const path = require('node:path')
const { indexWriter, stamp } = require('./unified-index-store')
const { inspectStoragePath, readWindowsPathStates, stateDecision } = require('./file-storage-state')

async function buildIndex(root, filename, { io = fs, probe = inspectStoragePath, signal, onProgress = () => {}, writerFactory = indexWriter } = {}) {
  root = path.resolve(root)
  const initial = await io.lstat(root, { bigint: true })
  if (!initial.isDirectory() || initial.isSymbolicLink()) throw Error('扫描范围必须是实际磁盘或目录。')
  const decision = await probe(root)
  if (!decision.allowed) throw Error(decision.message || '此位置不能扫描。')
  const writer = writerFactory(filename), queue = [root]
  const startedAt = new Date().toISOString()
  let files = 0, directories = 0, linksSkipped = 0, unreadable = 0, permissions = 0, lastProgress = 0
  const check = () => { if (signal?.aborted) throw Object.assign(Error('扫描已停止，原记录保持不变。'), { code: 'ABORT_ERR' }) }
  const progress = force => {
    if (!force && Date.now() - lastProgress < 200) return
    lastProgress = Date.now()
    try { onProgress({ files, directories, linksSkipped, unreadable, permissions, pendingDirectories: queue.length, phase: '正在完整检查磁盘文件' }) } catch {}
  }
  async function write(method, ...args) {
    try { return await writer[method](...args) }
    catch (error) { error.indexWriteFailure = true; throw error }
  }
  async function issue(target, code) {
    unreadable++; if (['EACCES', 'EPERM'].includes(code)) permissions++
    await write('issue', target, code)
  }
  try {
    await write('directory', root, initial)
    while (queue.length) {
      check()
      const directory = queue.pop()
      try {
        const storage = await probe(directory)
        if (!storage.allowed) { await issue(directory, storage.code || 'ESTORAGE'); continue }
        const stat = await io.lstat(directory, { bigint: true })
        if (!stat.isDirectory() || stat.isSymbolicLink()) { linksSkipped++; continue }
        const parent = directory === root ? null : await write('directory', path.dirname(directory))
        const folder = await write('directory', directory, stat, parent)
        directories++
        const batch = []
        async function flush() {
          check()
          let states
          if (process.platform === 'win32' && probe === inspectStoragePath && batch.length) states = await readWindowsPathStates(batch.map(entry => path.join(directory, entry.name)))
          for (let index = 0; index < batch.length; index++) {
            check()
            const entry = batch[index], target = path.join(directory, entry.name)
            if (entry.isSymbolicLink()) { linksSkipped++; continue }
            if (states) {
              const decision = stateDecision(states[index])
              if (!decision.allowed) { if (decision.code !== 'ENOENT') await issue(target, decision.code || 'ESTORAGE'); continue }
            }
            try {
              const current = await io.lstat(target, { bigint: true })
              if (current.isSymbolicLink()) { linksSkipped++; continue }
              if (current.isDirectory()) { await write('directory', target, current, folder); queue.push(target) }
              else if (current.isFile()) { await write('file', target, current, folder); files++ }
            } catch (error) { if (error.indexWriteFailure || error.code === 'ABORT_ERR') throw error; if (error.code !== 'ENOENT') await issue(target, error.code || 'EIO') }
          }
          batch.length = 0; progress()
          await new Promise(resolve => setImmediate(resolve))
        }
        const stream = await io.opendir(directory)
        for await (const entry of stream) { check(); batch.push(entry); if (batch.length === 128) await flush() }
        if (batch.length) await flush()
      } catch (error) { if (error.indexWriteFailure || error.code === 'ABORT_ERR') throw error; await issue(directory, error.code || 'EIO') }
      progress()
    }
    check()
    if (stamp(await io.lstat(root, { bigint: true })) !== stamp(initial)) throw Error('扫描期间磁盘已变化，原记录保持不变。')
    const state = { kind: 'TV-unified-snapshot-v1', root, rootIdentity: stamp(initial), startedAt, scannedAt: new Date().toISOString(), files, directories, linksSkipped, unreadable, permissions, partial: unreadable > 0, enumerationComplete: true }
    await write('finish', state); progress(true)
    return state
  } catch (error) { writer.close(); throw error }
}
module.exports = { buildIndex }
