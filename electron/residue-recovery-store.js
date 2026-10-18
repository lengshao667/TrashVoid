const fs = require('node:fs/promises')
const path = require('node:path')
const { randomUUID } = require('node:crypto')
const ID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i
const validRecoveryRecord = record => record?.version === 1 && ID.test(record.id || '') && Boolean(record.app?.root) && Array.isArray(record.items) && record.items.length <= 100

function createRecoveryStore({ directory, encryption, filesystem = fs, validateRecord = validRecoveryRecord }) {
  let resolvedDirectory
  async function root() {
    if (!resolvedDirectory) {
      const base = typeof directory === 'function' ? directory() : directory
      await filesystem.mkdir(base, { recursive: true })
      const stat = await filesystem.lstat(base)
      if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error('恢复记录目录无效，已停止处理。')
      resolvedDirectory = await filesystem.realpath(base)
    }
    if ((await filesystem.lstat(resolvedDirectory)).isSymbolicLink()) throw new Error('恢复记录目录已变化。')
    if (path.resolve(await filesystem.realpath(resolvedDirectory)) !== path.resolve(resolvedDirectory)) throw new Error('恢复记录目录已被重定向。')
    return resolvedDirectory
  }
  async function filename(id) {
    if (!ID.test(id || '')) throw new Error('恢复记录编号无效。')
    return path.join(await root(), id + '.json')
  }
  function requireEncryption() {
    if (!encryption?.isEncryptionAvailable()) throw new Error('无法加密保存恢复记录，已停止清理。')
  }
  async function save(record) {
    requireEncryption()
    if (!validateRecord(record)) throw new Error('恢复记录内容无效。')
    const target = await filename(record.id)
    const existing = await filesystem.lstat(target).catch(error => error.code === 'ENOENT' ? null : Promise.reject(error))
    if (existing && (!existing.isFile() || existing.isSymbolicLink())) throw new Error('恢复记录文件无效。')
    const temporary = target + '.' + randomUUID() + '.tmp'
    const encrypted = encryption.encryptString(JSON.stringify(record)).toString('base64')
    const contents = JSON.stringify({ version: 1, id: record.id, encrypted })
    if (Buffer.byteLength(contents, 'utf8') > 16 * 1024 ** 2) throw new Error('文件记录过大，未写入，原有记录保持不变。')
    const handle = await filesystem.open(temporary, 'wx', 0o600)
    try { await handle.writeFile(contents, 'utf8'); await handle.sync() }
    finally { await handle.close() }
    try { await filesystem.rename(temporary, target) }
    catch (error) { await filesystem.unlink(temporary).catch(() => {}); throw error }
  }
  async function read(id) {
    requireEncryption()
    const target = await filename(id), stat = await filesystem.lstat(target)
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 16 * 1024 ** 2) throw new Error('恢复记录文件无效。')
    const envelope = JSON.parse(await filesystem.readFile(target, 'utf8'))
    if (envelope.version !== 1 || envelope.id !== id || typeof envelope.encrypted !== 'string') throw new Error('恢复记录格式不正确。')
    let record
    try { record = JSON.parse(encryption.decryptString(Buffer.from(envelope.encrypted, 'base64'))) }
    catch { throw new Error('恢复记录无法解密或已经损坏，未执行恢复。') }
    if (record.id !== id || !validateRecord(record)) throw new Error('恢复记录内容无效。')
    return record
  }
  async function list() {
    const entries = await filesystem.readdir(await root())
    const records = [], warnings = []
    for (const name of entries.filter(name => name.endsWith('.json') && ID.test(name.slice(0, -5)))) {
      try { records.push(await read(name.slice(0, -5))) }
      catch { warnings.push('有一份恢复记录无法读取，已保留原文件。') }
    }
    records.sort((a, b) => b.createdAt - a.createdAt)
    return { records, warnings }
  }
  return { save, read, list }
}
module.exports = { createRecoveryStore }
