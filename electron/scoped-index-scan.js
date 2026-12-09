const fs = require('node:fs/promises')
const path = require('node:path')
const { indexWriter, inside, key, stamp } = require('./unified-index-store')
const { buildIndex } = require('./unified-index-scan')
const { inspectStoragePath } = require('./file-storage-state')

function scanScopes(root, scopes) {
  if (typeof root !== 'string' || !path.isAbsolute(root) || root.includes('\0') || !Array.isArray(scopes)) throw Error('请明确选择扫描范围。')
  root = path.resolve(root)
  const normalized = scopes.map(target => {
    if (typeof target !== 'string' || !path.isAbsolute(target) || target.includes('\0') || !inside(target, root)) throw Error('扫描位置超出本次选择的范围。')
    return path.resolve(target)
  }).sort((a, b) => a.length - b.length || a.localeCompare(b))
  const result = []
  for (const target of normalized) if (!result.some(parent => inside(target, parent))) result.push(target)
  return result
}

async function selectedScanRoot(target, drive) {
  if (typeof target !== 'string' || !path.isAbsolute(target) || /[\0\r\n]/.test(target)) throw Error('请先选择要扫描的文件夹或磁盘范围。')
  const root = path.resolve(target)
  if (drive && key(path.parse(root).root) !== key(String(drive) + path.sep)) throw Error('所选范围不在当前磁盘，请重新选择。')
  const decision = await inspectStoragePath(root)
  if (!decision.allowed) throw Error(decision.message || '此位置暂时不能扫描。')
  const stat = await fs.lstat(root)
  if (!stat.isDirectory() || stat.isSymbolicLink()) throw Error('请选择实际文件夹，不扫描链接或单个文件。')
  return root
}

// The root is a container for SQLite queries, never an implicit enumeration scope.
// All traversal goes through the existing reader, including its native protections.
async function buildScopedIndex(root, filename, { scopes, io = fs, probe = inspectStoragePath,
  signal, onProgress = () => {}, writerFactory = indexWriter, excludedRoots = [], ...options } = {}) {
  scopes = scanScopes(root, scopes)
  root = path.resolve(root)
  excludedRoots = [...new Set(excludedRoots.map(value => path.resolve(value)))].filter(excluded => scopes.some(scope => inside(excluded, scope) || inside(scope, excluded)))
  if (scopes.some(scope => excludedRoots.some(excluded => inside(scope, excluded)))) throw Error('这是 TV 自己的扫描记录或读取临时目录，不作为扫描范围。请另选文件夹。')
  const check = () => { if (signal?.aborted) throw Object.assign(Error('扫描已停止，原结果保持不变。'), { code: 'ABORT_ERR' }) }
  check()
  const initial = await io.lstat(root, { bigint: true })
  if (!initial.isDirectory() || initial.isSymbolicLink()) throw Error('扫描范围必须位于实际目录中。')
  // Fast zero-prompt NTFS $MFT path for whole-drive scans when the one-time scheduled task
  // is installed. Any failure (other than user cancellation) cleanly falls back to walk.
  if (process.platform === 'win32' && options.elevated === true && options.native !== false && io === fs && probe === inspectStoragePath &&
      writerFactory === indexWriter && scopes.length === 1 && key(scopes[0]) === key(root) && /^[a-z]:\\$/i.test(root)) {
    const elevatedMft = require('./elevated-mft-scan')
    if (await elevatedMft.helperRegistered()) {
      const storage = await probe(root)
      if (storage.allowed) {
        try {
          const fastState = await elevatedMft.requestTaskScan({
            root, filename, excludedRoots, storageRoots: require('./cloud-storage').storageRoots(), signal,
            onProgress: value => onProgress({ ...value, root, scopes, excludedRoots, completedScopes: 0, totalScopes: 1, currentScope: root, phase: '正在快速读取磁盘文件表' })
          })
          check()
          if (stamp(await io.lstat(root, { bigint: true })) !== stamp(initial)) throw Error('扫描范围的身份已变化，原结果保持不变。')
          const scopedState = {
            ...fastState, root, rootIdentity: stamp(initial), scopes, excludedRoots, completedScopes: 1,
            partial: (fastState.unreadable || 0) > 0 || excludedRoots.length > 0,
            enumerationComplete: true, scopeComplete: (fastState.unreadable || 0) === 0 && excludedRoots.length === 0,
            scopeRootsUnreadable: false,
            scanMethod: fastState.scanMethod === 'windows-mft-fast-scan' ? 'windows-mft-fast-scan' : 'windows-elevated-walk',
            permissionDecision: 'deferred'
          }
          const db = require('./unified-index-store').openIndex(filename, { readOnly: false })
          try { db.prepare('INSERT OR REPLACE INTO meta VALUES(?,?)').run('state', JSON.stringify(scopedState)) }
          finally { db.close() }
          return scopedState
        } catch (error) {
          if (error?.code === 'ABORT_ERR' || signal?.aborted) throw error
          await fs.unlink(filename).catch(() => {})
        }
      }
    }
  }
  const writer = writerFactory(filename), parents = new Map()
  const canPrepare = options.native !== false && io === fs && probe === inspectStoragePath && scopes.length > 0
  const prepare = () => require('./native-index-scan').prepareNativeIndex({ signal }).catch(() => null)
  let preparation = canPrepare ? prepare() : null
  const startedAt = new Date().toISOString()
  let completedScopes = 0, linksSkipped = 0, linksDerived = false, wideIdentity = false, finalized = false, scopeRootsUnreadable = false
  const write = async (name, ...args) => {
    if (name === 'issue' && scopes.some(scope => inside(scope, args[0]))) scopeRootsUnreadable = true
    try { return await writer[name](...args) }
    catch (error) { error.indexWriteFailure = true; throw error }
  }
  const progress = value => onProgress({ ...value, root, scopes, excludedRoots, completedScopes, totalScopes: scopes.length, phase: '正在检查所选范围' })
  async function parentDirectory(target) {
    check()
    const normalized = key(target)
    if (parents.has(normalized)) return parents.get(normalized)
    // Ancestor metadata is needed for parent links and reparse protection, but
    // opendir/readdir must never be called for these container-only ancestors.
    const decision = await probe(target)
    if (!decision.allowed) throw Object.assign(Error(decision.message || '该位置暂不能读取。'), { code: decision.code || 'ESTORAGE' })
    const stat = await io.lstat(target, { bigint: true })
    if (!stat.isDirectory() || stat.isSymbolicLink()) throw Object.assign(Error('扫描位置包含链接。'), { code: 'ELINK' })
    const parent = key(target) === key(root) ? null : await parentDirectory(path.dirname(target))
    const id = await write('directory', target, stat, parent)
    parents.set(normalized, id)
    return id
  }
  try {
    await parentDirectory(root)
    for (let scopeIndex = 0; scopeIndex < scopes.length; scopeIndex++) {
      const target = scopes[scopeIndex]; let currentPreparation = preparation; preparation = null
      try {
        check()
        const decision = await probe(target)
        if (!decision.allowed) throw Object.assign(Error(decision.message || '该位置暂不能读取。'), { code: decision.code || 'ESTORAGE' })
        const initialScope = await io.lstat(target, { bigint: true })
        if (initialScope.isSymbolicLink()) throw Object.assign(Error('扫描位置包含链接。'), { code: 'ELINK' })
        const parent = key(target) === key(root) ? null : await parentDirectory(path.dirname(target))
        if (initialScope.isDirectory()) {
          if (!currentPreparation && canPrepare) currentPreparation = prepare()
          if (scopeIndex + 1 < scopes.length && canPrepare) preparation = prepare()
          const state = await buildIndex(target, null, { ...options, io, probe, signal, excludedRoots, preparedNative: currentPreparation ? await currentPreparation : null,
            onProgress: value => progress({ ...value, currentScope: target }),
            writerFactory: () => ({
              directory: (directory, stat, parentId) => write('directory', directory, stat, key(directory) === key(target) ? parent : parentId),
              file: (...args) => write('file', ...args), issue: (...args) => write('issue', ...args),
              finish: () => {}, close: () => {}
            }) })
          linksSkipped += state.linksSkipped
          linksDerived ||= state.linksDerived === true
          wideIdentity ||= state.wideIdentity === true
        } else if (initialScope.isFile()) {
          await write('file', target, initialScope, parent)
          if (stamp(await io.lstat(target, { bigint: true })) !== stamp(initialScope)) throw Error('扫描期间文件身份已变化，请重试。')
        } else throw Object.assign(Error('该位置不是普通文件或目录。'), { code: 'ETYPE' })
      } catch (error) {
        check()
        if (!['ENOENT', 'ENOTDIR', 'EACCES', 'EPERM', 'ESTORAGE', 'ELINK', 'ETYPE'].includes(error.code) || error.indexWriteFailure) throw error
        await write('issue', target, error.code)
      } finally { await (await currentPreparation)?.dispose() }
      completedScopes++
      progress({ currentScope: target })
      await new Promise(resolve => setImmediate(resolve))
    }
    check()
    if (stamp(await io.lstat(root, { bigint: true })) !== stamp(initial)) throw Error('扫描范围的身份已变化，原结果保持不变。')
    const counts = await writer.counts()
    const state = { kind: 'TV-unified-snapshot-v1', root, rootIdentity: stamp(initial), startedAt, scannedAt: new Date().toISOString(),
      ...counts, linksSkipped, linksDerived, scopes, excludedRoots, completedScopes, partial: counts.unreadable > 0 || excludedRoots.length > 0, enumerationComplete: true,
      scopeComplete: counts.unreadable === 0 && excludedRoots.length === 0, scopeRootsUnreadable, wideIdentity, scanMethod: 'explicit-scopes', permissionDecision: 'deferred' }
    check(); await writer.finish(state); finalized = true
    return state
  } finally { await (await preparation)?.dispose(); if (!finalized) writer.close() }
}

module.exports = { scanScopes, buildScopedIndex, selectedScanRoot }
